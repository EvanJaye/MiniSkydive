"""T6: managed desktop mode (auth / Origin / strict wire routing / drive lease / parent watchdog)."""
from __future__ import annotations

import io
import json
import os
import pathlib
import subprocess
import sys
import time

import pytest
from starlette.testclient import TestClient

from skydive_agent.actions.executor import MacOSExecutor
from skydive_agent.agent.runtime import SkyDiveRuntime
from skydive_agent.api.server import create_app
from skydive_agent.api.skydive_session import MEDIA_HEADER, DriveLease, drive_lock_path, read_drive_lock
from skydive_agent.audio.asr import MockASR
from skydive_agent.config import AppConfig, VADConfig
from skydive_agent.context.history_store import HistoryStore
from skydive_agent.llm.client import LLMCallResult
from skydive_agent.types import ActionCommand, ActionResult

TOKEN = "t6-managed-token-0123456789abcdef"
REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]


class ClickLLM:
    def __init__(self):
        self.last_usage = {}
        self.last_ttft_ms = 3.0

    async def stream_fast_action(self, messages):
        self.last_usage = {"prompt_tokens": 300}
        yield "click 500 500\n"
        yield 'done "clicked"\n'

    async def reflect_low_thinking(self, messages) -> LLMCallResult:
        return LLMCallResult(
            content=json.dumps({
                "task_completed": True,
                "should_continue": False,
                "next_action_plan": "",
                "reason": "done",
                "confidence": 0.9,
            }),
            elapsed_ms=5.0,
            usage={"prompt_tokens": 400},
        )

    async def aclose(self):
        return None


def _runtime(tmp_path: pathlib.Path) -> SkyDiveRuntime:
    cfg = AppConfig(vad=VADConfig(backend="energy"))
    cfg.context.runs_dir = str(tmp_path)
    return SkyDiveRuntime(
        cfg,
        llm=ClickLLM(),
        asr=MockASR(),
        history=HistoryStore(tmp_path, session_id="managed-t6"),
    )


def _headers(token: str = TOKEN) -> dict[str, str]:
    return {"x-skydive-token": token}


def test_managed_http_and_ws_require_token_and_reject_origin(tmp_path):
    app = create_app(runtime=_runtime(tmp_path), managed_token=TOKEN)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 401
        assert client.get("/health", headers=_headers("wrong")).status_code == 401
        # Browser Origin is never allowed, even with a correct token.
        assert client.get("/health", headers={**_headers(), "origin": "http://evil.example"}).status_code == 403
        ok = client.get("/health", headers=_headers())
        assert ok.status_code == 200

        with pytest.raises(Exception):
            with client.websocket_connect("/v1/session"):
                pass
        with pytest.raises(Exception):
            with client.websocket_connect("/v1/session", headers={**_headers(), "origin": "http://evil.example"}):
                pass

        with client.websocket_connect("/v1/session", headers=_headers()) as ws:
            ws.send_json({
                "type": "session.create", "id": "s1", "ts": 0.0,
                "data": {
                    "client": "MiniSkydiveHelper/1.0",
                    "displays": [],
                    "modes": ["dry-run", "drive"],
                    "mode": "dry-run",
                    "capabilities": ["strict_wire_routing"],
                },
            })
            created = ws.receive_json()
            assert created["type"] == "session.created"
            assert created["data"]["strict_wire_routing"] is True
            assert created["data"]["mode"] == "dry-run"


def test_strict_wire_routing_fails_without_frame_and_never_falls_back(tmp_path, monkeypatch):
    monkeypatch.setenv("SKYDIVE_DRIVE_LOCK", str(tmp_path / "drive.lock"))
    local_calls: list[ActionCommand] = []

    async def forbidden_local_execute(self, cmd, frame=None):  # noqa: ANN001
        local_calls.append(cmd)
        return ActionResult(command=cmd, ok=True, elapsed_ms=0.0)

    monkeypatch.setattr(MacOSExecutor, "execute", forbidden_local_execute)

    app = create_app(runtime=_runtime(tmp_path), managed_token=TOKEN)
    with TestClient(app) as client:
        with client.websocket_connect("/v1/session", headers=_headers()) as ws:
            ws.send_json({
                "type": "session.create", "id": "s1", "ts": 0.0,
                "data": {
                    "client": "MiniSkydiveHelper/1.0",
                    "displays": [],
                    "modes": ["dry-run", "drive"],
                    "mode": "drive",
                    "capabilities": ["strict_wire_routing"],
                },
            })
            created = ws.receive_json()
            assert created["type"] == "session.created"
            assert created["data"]["strict_wire_routing"] is True
            ws.receive_json()  # computer.label.updated

            # No media.frame.meta / binary frame is ever sent -> latest_app_frame is None.
            ws.send_json({
                "type": "input.text.append", "id": "s2", "ts": 0.1,
                "data": {"text": "click center"},
            })

            wire_commands = []
            done = False
            for _ in range(80):
                ev = ws.receive_json()
                if ev["type"] == "computer.commands":
                    wire_commands.append(ev)
                if ev["type"] == "task.updated" and ev["data"].get("state") in ("done", "stopped"):
                    done = True
                    break
            assert done is True
            assert wire_commands == [], "strict mode must not send a wire command without an App frame"
            # `done` is a terminal marker, not a desktop action; any GUI verb (click etc.) must be absent.
            assert [c.verb for c in local_calls if c.verb != "done"] == [], "strict mode must never fall back to the local Python executor"


def test_drive_lease_blocks_second_session_and_is_released(tmp_path, monkeypatch):
    lock = tmp_path / "drive.lock"
    monkeypatch.setenv("SKYDIVE_DRIVE_LOCK", str(lock))
    assert drive_lock_path() == lock

    lease = DriveLease("sess-a")
    ok, holder = lease.acquire()
    assert ok is True and holder is None
    assert lock.is_file()
    assert read_drive_lock(lock)["session"] == "sess-a"

    other = DriveLease("sess-b")
    ok2, holder2 = other.acquire()
    assert ok2 is False
    assert holder2 is not None and holder2["session"] == "sess-a"

    lease.release()
    assert not lock.exists()
    ok3, _ = other.acquire()
    assert ok3 is True
    other.release()

    # Stale pid lock is reclaimed.
    lock.write_text(json.dumps({"pid": 999999, "session": "dead"}))
    lease_c = DriveLease("sess-c")
    ok4, _ = lease_c.acquire()
    assert ok4 is True
    lease_c.release()

    # Through the real session path: second drive session falls back to dry-run.
    app = create_app(runtime=_runtime(tmp_path), managed_token=TOKEN)
    with TestClient(app) as client:
        with client.websocket_connect("/v1/session", headers=_headers()) as ws1:
            ws1.send_json({
                "type": "session.create", "id": "a", "ts": 0.0,
                "data": {"client": "Helper/1.0", "displays": [], "modes": ["drive"],
                         "mode": "drive", "capabilities": ["strict_wire_routing"]},
            })
            created1 = ws1.receive_json()
            assert created1["type"] == "session.created"
            assert created1["data"]["mode"] == "drive"
            ws1.receive_json()

            with client.websocket_connect("/v1/session", headers=_headers()) as ws2:
                ws2.send_json({
                    "type": "session.create", "id": "b", "ts": 0.0,
                    "data": {"client": "Helper/1.0", "displays": [], "modes": ["drive"],
                             "mode": "drive", "capabilities": ["strict_wire_routing"]},
                })
                first = ws2.receive_json()
                assert first["type"] == "error"
                assert first["data"]["code"] == "device_busy"
                second = ws2.receive_json()
                assert second["type"] == "session.created"
                assert second["data"]["mode"] == "dry-run"

            status = client.get("/v1/device/drive-lock", headers=_headers())
            assert status.status_code == 200
            # ws1 still holds the lease after ws2 closed.
            body = status.json()
            assert body["locked"] is True
            assert body["holder"]["session"] == created1["data"]["session"]

        # ws1 closed -> lease released.
        time.sleep(0.1)
        assert read_drive_lock(lock) is None


def _managed_cli_env() -> dict[str, str]:
    env = os.environ.copy()
    env["SKYDIVE_MANAGED_TOKEN"] = TOKEN
    env["PYTHONPATH"] = str(REPO_ROOT / "src") + os.pathsep + env.get("PYTHONPATH", "")
    return env


def _write_managed_config(tmp_path: pathlib.Path) -> pathlib.Path:
    cfg = tmp_path / "managed-config.toml"
    cfg.write_text(
        '[server]\nhost = "127.0.0.1"\nport = 8790\n'
        '[vad]\nbackend = "energy"\n'
        '[asr]\nmode = "mock"\n'
        '[agent]\ndry_run = true\n',
        encoding="utf-8",
    )
    return cfg


def test_managed_cli_reports_actual_port_and_requires_token(tmp_path):
    cfg = _write_managed_config(tmp_path)
    proc = subprocess.Popen(
        [sys.executable, "-m", "skydive_agent.cli", "serve", "--managed", "--config", str(cfg)],
        cwd=str(REPO_ROOT),
        env=_managed_cli_env(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert proc.stdout is not None
        port = None
        deadline = time.time() + 30
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            if line.startswith("SKYDIVE_MANAGED_READY "):
                payload = json.loads(line[len("SKYDIVE_MANAGED_READY "):])
                port = int(payload["port"])
                assert payload["host"] == "127.0.0.1"
                break
        assert port is not None and port > 0, f"no ready line; stderr={proc.stderr.read()[:500] if proc.stderr else ''}"

        import urllib.request

        req = urllib.request.Request(f"http://127.0.0.1:{port}/health", headers=_headers())
        with urllib.request.urlopen(req, timeout=3) as resp:
            assert resp.status == 200
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=3)
            raise AssertionError("unauthenticated /health should not succeed")
        except urllib.error.HTTPError as exc:
            assert exc.code == 401
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_managed_cli_exits_when_parent_dies(tmp_path):
    cfg = _write_managed_config(tmp_path)
    parent_script = tmp_path / "fake_parent.py"
    report = tmp_path / "child-report.json"
    parent_script.write_text(
        "import json, os, subprocess, sys\n"
        "env = os.environ.copy()\n"
        f"proc = subprocess.Popen([sys.executable, '-m', 'skydive_agent.cli', 'serve', '--managed', '--config', {str(cfg)!r}],"
        " cwd=os.environ['REPO_ROOT'], env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)\n"
        "for line in proc.stdout:\n"
        "    if line.startswith('SKYDIVE_MANAGED_READY '):\n"
        f"        open({str(report)!r}, 'w').write(json.dumps({{'child': proc.pid, 'line': line.strip()}}))\n"
        "        break\n"
        "os._exit(0)\n",
        encoding="utf-8",
    )
    env = _managed_cli_env()
    env["REPO_ROOT"] = str(REPO_ROOT)
    parent = subprocess.Popen([sys.executable, str(parent_script)], cwd=str(REPO_ROOT), env=env)
    try:
        deadline = time.time() + 30
        info = None
        while time.time() < deadline:
            if report.is_file():
                try:
                    info = json.loads(report.read_text())
                    break
                except Exception:
                    pass
            time.sleep(0.1)
        assert info is not None, "child never reported its port"
        child_pid = int(info["child"])
        parent.wait(timeout=10)

        deadline = time.time() + 15
        gone = False
        while time.time() < deadline:
            try:
                os.kill(child_pid, 0)
            except ProcessLookupError:
                gone = True
                break
            time.sleep(0.2)
        assert gone, "managed backend should exit after its parent process dies"
    finally:
        if parent.poll() is None:
            parent.kill()


def test_duplicate_command_result_for_same_cmd_id_is_idempotent(tmp_path):
    """Legacy (non-managed) mode: a repeated computer.command.results for the same
    cmd_id is ignored after the first resolution; the task still finishes."""
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (800, 500), (30, 40, 50)).save(buf, format="JPEG", quality=60)
    jpeg = buf.getvalue()

    rt = _runtime(tmp_path)
    app = create_app(runtime=rt)  # legacy non-managed app: behaviour unchanged
    with TestClient(app) as client:
        with client.websocket_connect("/v1/session") as ws:
            ws.send_json({
                "type": "session.create", "id": "e1", "ts": 0.0,
                "data": {
                    "client": "Skydive-Agent.app/0.2",
                    "displays": [{"id": 1, "width_pt": 1470, "height_pt": 956, "scale": 2.0, "origin": [0, 0]}],
                    "modes": ["dry-run", "background", "drive"],
                    "mode": "drive", "drive_consent": True, "input_backend": "quartz",
                },
            })
            created = ws.receive_json()
            assert created["type"] == "session.created"
            ws.receive_json()  # label
            ws.send_bytes(MEDIA_HEADER.pack(1, 0.1, 7) + jpeg)
            ws.send_json({"type": "input.text.append", "id": "e2", "ts": 0.2,
                          "data": {"text": "click center"}})

            seen = 0
            done = False
            for _ in range(40):
                ev = ws.receive_json()
                if ev["type"] == "computer.commands":
                    for c in ev["data"]["cmds"]:
                        seen += 1
                        ok_result = {"cmd_id": c["cmd_id"], "ok": True, "at": 0.3}
                        ws.send_json({"type": "computer.command.results", "id": "ack1_" + c["cmd_id"],
                                      "ts": 0.3, "data": {"results": [ok_result]}})
                        # Duplicate for the same cmd_id claiming failure must be ignored.
                        ws.send_json({"type": "computer.command.results", "id": "ack2_" + c["cmd_id"],
                                      "ts": 0.31,
                                      "data": {"results": [{**ok_result, "ok": False, "error": "duplicate"}]}})
                if ev["type"] == "task.updated" and ev["data"].get("state") in ("done", "stopped"):
                    done = True
                    break
            assert seen >= 1
            assert done is True


def test_strict_accessibility_denied_never_falls_back_to_local(tmp_path, monkeypatch):
    """Strict managed routing: an App accessibility_not_granted reply fails the action
    instead of silently executing it with the Python-local MacOSExecutor."""
    monkeypatch.setenv("SKYDIVE_DRIVE_LOCK", str(tmp_path / "drive.lock"))
    from PIL import Image

    local_calls = []

    async def forbidden(self, cmd, frame=None):  # noqa: ANN001
        local_calls.append(cmd)
        return ActionResult(command=cmd, ok=True, elapsed_ms=0.0)

    monkeypatch.setattr(MacOSExecutor, "execute", forbidden)

    buf = io.BytesIO()
    Image.new("RGB", (800, 500), (30, 40, 50)).save(buf, format="JPEG", quality=60)
    jpeg = buf.getvalue()

    app = create_app(runtime=_runtime(tmp_path), managed_token=TOKEN)
    with TestClient(app) as client:
        with client.websocket_connect("/v1/session", headers=_headers()) as ws:
            ws.send_json({
                "type": "session.create", "id": "s1", "ts": 0.0,
                "data": {
                    "client": "MiniSkydiveHelper/1.0",
                    "displays": [{"id": 1, "width_pt": 800, "height_pt": 500, "scale": 1.0, "origin": [0, 0]}],
                    "modes": ["dry-run", "drive"], "mode": "drive",
                    "capabilities": ["strict_wire_routing"],
                },
            })
            assert ws.receive_json()["type"] == "session.created"
            ws.receive_json()
            ws.send_bytes(MEDIA_HEADER.pack(1, 0.1, 7) + jpeg)
            ws.send_json({"type": "input.text.append", "id": "s2", "ts": 0.1, "data": {"text": "click center"}})

            denied = 0
            done = False
            for _ in range(120):
                ev = ws.receive_json()
                if ev["type"] == "computer.commands":
                    for c in ev["data"]["cmds"]:
                        denied += 1
                        ws.send_json({
                            "type": "computer.command.results", "id": "ack_" + c["cmd_id"], "ts": 0.3,
                            "data": {"results": [{"cmd_id": c["cmd_id"], "ok": False,
                                                   "error": "accessibility_not_granted", "at": 0.3}]},
                        })
                if ev["type"] == "task.updated" and ev["data"].get("state") in ("done", "stopped"):
                    done = True
                    break
            assert denied >= 1
            assert done is True
            assert [c.verb for c in local_calls if c.verb != "done"] == [], (
                "accessibility denial must not fall back to the local executor"
            )


def test_request_cmd_ack_loss_times_out_and_duplicate_result_is_idempotent():
    """A lost result waits to timeout, clears pending, and a late duplicate is ignored."""
    import asyncio
    from skydive_agent.api.skydive_session import SkydiveAppSession

    class Dummy:
        def __init__(self):
            self._pending = {}
            self.emitted = []

        async def emit(self, kind, **kwargs):
            self.emitted.append((kind, kwargs))

    dummy = Dummy()

    async def scenario():
        res = await SkydiveAppSession.request_cmd(dummy, "c-lost", {"cmd_id": "c-lost"}, timeout=0.05)
        assert res is None
        assert "c-lost" not in dummy._pending
        assert dummy.emitted and dummy.emitted[0][0] == "computer.commands"

        loop = asyncio.get_running_loop()
        fut = loop.create_future()
        dummy._pending["c-dup"] = fut
        SkydiveAppSession._resolve(dummy, "c-dup", {"ok": True})
        SkydiveAppSession._resolve(dummy, "c-dup", {"ok": False})
        assert fut.result() == {"ok": True}

    asyncio.run(scenario())



def test_strict_display_change_returns_display_changed_without_wire_or_local():
    """Display switch fault: the frame belongs to display 2 while the session targets
    display 1 -> the executor returns display_changed before any wire command/local action."""
    import asyncio
    from types import SimpleNamespace

    from skydive_agent.api.skydive_session import _SkydiveWireExecutor
    from skydive_agent.types import ScreenFrame

    frame = ScreenFrame(jpeg_bytes=b"x", width=800, height=500, seq=7, ts=123.5)

    class FakeSession:
        mode = "drive"
        strict_wire_routing = True
        latest_app_frame = frame
        display_id = 1
        _frame_displays = {123.5: 2}
        runtime = SimpleNamespace(cfg=SimpleNamespace(agent=SimpleNamespace(coord_space="pixel")))
        base_runtime = runtime

        def _resolved_target(self):
            return "macos"

    executor = _SkydiveWireExecutor(FakeSession())
    cmd = ActionCommand("click", {"x": 500, "y": 500, "button": "left"}, "click 500 500")
    result = asyncio.run(executor.execute(cmd, frame))
    assert result.ok is False
    assert result.error == "display_changed"


def test_preview_runs_are_isolated_from_repo(monkeypatch, tmp_path):
    from skydive_agent.config import load_config

    config = tmp_path / "config.toml"
    config.write_text('[context]\nruns_dir = "runs"\n')
    preview = tmp_path / "preview" / "runs"
    monkeypatch.setenv("SKYDIVE_RUNS_DIR", str(preview))
    assert load_config(config).context.runs_dir == str(preview)
