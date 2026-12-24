"""T10: protocol tests for the Windows control-v1 helper (no Win32 needed)."""
from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("windows_helper_t10", REPO_ROOT / "windows" / "helper.py")
win_helper = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(win_helper)


def _parse(text: str) -> list[dict]:
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def test_windows_helper_ready_and_protocol_basics():
    out = io.StringIO()
    lines = [
        json.dumps({"v": 1, "kind": "request", "id": "m-1", "name": "permissions.get", "data": {}}),
        json.dumps({"v": 1, "kind": "request", "id": "m-2", "name": "bogus.name", "data": {}}),
        json.dumps({"v": 2, "kind": "request", "id": "m-3", "name": "state.get", "data": {}}),
        json.dumps({"v": 1, "kind": "request", "id": "m-4", "name": "state.get", "data": {}}),
        json.dumps({"v": 1, "kind": "request", "id": "m-5", "name": "shutdown", "data": {}}),
    ]
    helper = win_helper.WindowsHelper(win_helper.ControlWriter(out))
    assert helper.run(io.StringIO("\n".join(lines) + "\n")) == 0
    msgs = _parse(out.getvalue())
    ready = msgs[0]
    assert ready["kind"] == "event" and ready["name"] == "ready" and ready["seq"] == 1
    assert ready["data"]["platform"] == "windows"
    assert ready["data"]["helperPid"] > 0
    assert isinstance(ready["data"]["capabilities"], list)
    responses = {m["id"]: m for m in msgs if m["kind"] == "response"}
    assert responses["m-1"]["ok"] is True
    assert set(responses["m-1"]["data"]["permissions"]) == {"screen", "mic", "accessibility"}
    assert responses["m-2"]["ok"] is False and responses["m-2"]["error"]["code"] == "protocol_error"
    assert responses["m-3"]["ok"] is False and responses["m-3"]["error"]["code"] == "unsupported_version"
    assert responses["m-4"]["ok"] is True and responses["m-4"]["data"]["connection"] == "offline"
    assert responses["m-5"]["ok"] is True
    # seq strictly increasing for events
    seqs = [m["seq"] for m in msgs if m["kind"] == "event"]
    assert seqs == sorted(set(seqs))


def test_windows_helper_session_adapter_with_fake_headless_client():
    import asyncio

    class FakeClient:
        def __init__(self):
            self.session_id = ""
            self.live_on = False
            self.posted = []
            self.stopped = False

        async def _network_main(self):
            await asyncio.sleep(0.02)
            self.session_id = "s_fake0001"
            await asyncio.sleep(5)

        def _post_net(self, kind, payload):
            self.posted.append((kind, payload))

        def _wake_live_event(self):
            pass

        def _on_stop_clicked(self):
            self.stopped = True

    out = io.StringIO()
    clients = []

    def factory(endpoint):
        client = FakeClient()
        clients.append(client)
        return client

    lines = [
        {"v": 1, "kind": "request", "id": "o", "name": "session.open",
         "data": {"endpoint": "ws://127.0.0.1:9/v1/session", "mode": "dry-run",
                  "live": False, "excludedPids": [], "companionHost": "electron"}},
        {"v": 1, "kind": "request", "id": "t", "name": "text.submit", "data": {"text": "hi"}},
        {"v": 1, "kind": "request", "id": "l", "name": "live.set", "data": {"on": True}},
        {"v": 1, "kind": "request", "id": "s", "name": "state.get", "data": {}},
        {"v": 1, "kind": "request", "id": "x", "name": "session.stop", "data": {}},
        {"v": 1, "kind": "request", "id": "t2", "name": "text.submit", "data": {"text": "later"}},
    ]
    helper = win_helper.WindowsHelper(
        win_helper.ControlWriter(out),
        session_factory=factory,
    )
    helper.run(io.StringIO("\n".join(json.dumps(x) for x in lines) + "\n"))
    resp = {m["id"]: m for m in _parse(out.getvalue()) if m["kind"] == "response"}
    assert resp["o"]["ok"] is True and resp["o"]["data"]["session"] == "s_fake0001"
    assert resp["t"]["ok"] is True and resp["t"]["data"]["accepted"] is True
    assert resp["l"]["ok"] is True
    assert resp["s"]["data"]["live"] is True
    assert resp["x"]["ok"] is True
    assert resp["t2"]["error"]["code"] == "session_not_open"
    client = clients[0]
    assert ("json", {"type": "input.text.append", "data": {"text": "hi"}}) in client.posted
    assert client.stopped is True
    events = [m for m in _parse(out.getvalue()) if m["kind"] == "event"]
    assert any(m["name"] == "connection.changed" and m["data"]["status"] == "connected" for m in events)
    assert any(m["name"] == "connection.changed" and m["data"]["status"] == "offline" for m in events)


def test_windows_helper_reopen_after_stop_and_eof_cleanup():
    import asyncio

    class FakeClient:
        def __init__(self, sid):
            self._sid = sid
            self.session_id = ""
            self.live_on = False
            self.stopped = False

        async def _network_main(self):
            await asyncio.sleep(0.01)
            self.session_id = self._sid
            await asyncio.sleep(5)

        def _on_stop_clicked(self):
            self.stopped = True

    out = io.StringIO()
    clients = []

    def factory(_endpoint):
        c = FakeClient(f"s_win_{len(clients)}")
        clients.append(c)
        return c

    lines = [
        {"v": 1, "kind": "request", "id": "o1", "name": "session.open",
         "data": {"endpoint": "ws://127.0.0.1:9/v1/session", "mode": "dry-run",
                  "live": False, "excludedPids": [], "companionHost": "electron"}},
        {"v": 1, "kind": "request", "id": "x1", "name": "session.stop", "data": {}},
        {"v": 1, "kind": "request", "id": "o2", "name": "session.open",
         "data": {"endpoint": "ws://127.0.0.1:9/v1/session", "mode": "dry-run",
                  "live": False, "excludedPids": [], "companionHost": "electron"}},
    ]
    win_helper.WindowsHelper(win_helper.ControlWriter(out), session_factory=factory).run(
        io.StringIO("\n".join(json.dumps(x) for x in lines) + "\n")
    )
    resp = {m["id"]: m for m in _parse(out.getvalue()) if m["kind"] == "response"}
    assert resp["o1"]["ok"] is True and resp["o1"]["data"]["session"] == "s_win_0"
    assert resp["x1"]["ok"] is True
    assert resp["o2"]["ok"] is True and resp["o2"]["data"]["session"] == "s_win_1"
    assert clients[0].stopped is True
    assert clients[1].stopped is True


def test_windows_helper_runs_as_stdin_stdout_process():
    request = json.dumps({"v": 1, "kind": "request", "id": "p-1", "name": "permissions.get", "data": {}})
    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "windows" / "helper.py")],
        input=request + "\n",
        capture_output=True, text=True, timeout=30,
    )
    assert proc.returncode == 0, proc.stderr
    msgs = _parse(proc.stdout)
    assert msgs[0]["type" if False else "name"] == "ready"
    assert any(m.get("id") == "p-1" and m.get("ok") is True for m in msgs)


def test_windows_helper_state_requests_and_validation():
    out = io.StringIO()
    prefs = {
        "language": "zh-Hans", "driveMode": False, "includeOwnWindows": False,
        "routeRepliesToCaptions": True, "virtualCursorEnabled": True, "wakeWord": "你好贾维斯",
        "wakeModel": "int8", "readVoiceReplies": True, "readTextReplies": False,
        "speechEngine": "system",
    }
    lines = [
        {"v": 1, "kind": "request", "id": "a", "name": "excludedPids.set", "data": {"pids": [1, 2]}},
        {"v": 1, "kind": "request", "id": "b", "name": "excludedPids.set", "data": {"pids": ["x"]}},
        {"v": 1, "kind": "request", "id": "c", "name": "preferences.updated", "data": prefs},
        {"v": 1, "kind": "request", "id": "d", "name": "preferences.updated", "data": {"language": "en"}},
        {"v": 1, "kind": "request", "id": "e", "name": "shortcuts.set",
         "data": {"bindings": {"toggleLive": "Command+Shift+M"}}},
        {"v": 1, "kind": "request", "id": "f", "name": "shortcuts.set",
         "data": {"bindings": {"toggleLive": 1}}},
        {"v": 1, "kind": "request", "id": "g", "name": "live.set", "data": {"on": True}},
        {"v": 1, "kind": "request", "id": "h", "name": "state.get", "data": {}},
        {"v": 1, "kind": "request", "id": "i", "name": "session.stop", "data": {}},
        {"v": 1, "kind": "request", "id": "j", "name": "text.submit", "data": {"text": "hi"}},
        {"v": 1, "kind": "request", "id": "k", "name": "task.activate", "data": {"taskId": "t1"}},
    ]
    win_helper.WindowsHelper(win_helper.ControlWriter(out)).run(
        io.StringIO("\n".join(json.dumps(x) for x in lines) + "\n")
    )
    responses = {m["id"]: m for m in _parse(out.getvalue()) if m["kind"] == "response"}
    assert responses["a"]["ok"] is True
    assert responses["b"]["error"]["code"] == "invalid_params"
    assert responses["c"]["ok"] is True
    assert responses["d"]["error"]["code"] == "invalid_params"
    assert responses["e"]["ok"] is True
    assert responses["f"]["error"]["code"] == "invalid_params"
    assert responses["g"]["error"]["code"] == "session_not_open"
    assert responses["h"]["data"]["excludedPids"] == [1, 2]
    assert responses["h"]["data"]["preferences"]["wakeWord"] == "你好贾维斯"
    assert responses["i"]["ok"] is True
    assert responses["j"]["error"]["code"] == "session_not_open"
    assert responses["k"]["error"]["code"] == "invalid_params"
