"""T11: Linux helper capability detection and control-v1 basics."""
from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("linux_helper_t11", REPO_ROOT / "linux" / "helper.py")
linux_helper = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(linux_helper)


def _parse(text: str) -> list[dict]:
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def test_capability_detection_for_x11_wayland_and_headless():
    x11 = linux_helper.capabilities_for({"DISPLAY": ":0", "XDG_SESSION_TYPE": "x11"})
    assert x11["displayServer"] == "x11"
    assert "input_injection" in x11["capabilities"]
    assert "overlay" in x11["capabilities"]
    assert x11["unsupported"] == []

    wayland = linux_helper.capabilities_for({"WAYLAND_DISPLAY": "wayland-0", "XDG_SESSION_TYPE": "wayland"})
    assert wayland["displayServer"] == "wayland"
    assert "input_injection" not in wayland["capabilities"]
    assert "overlay" not in wayland["capabilities"]
    assert "input_injection" in wayland["unsupported"]
    assert "overlay" in wayland["unsupported"]
    assert "screen_capture_portal" in wayland["capabilities"]

    none = linux_helper.capabilities_for({})
    assert none["displayServer"] == "none"
    assert none["capabilities"] == []


def test_linux_helper_ready_reports_display_capabilities():
    out = io.StringIO()
    helper = linux_helper.LinuxHelper(
        linux_helper.ControlWriter(out), env={"DISPLAY": ":0", "XDG_SESSION_TYPE": "x11"}
    )
    helper.run(io.StringIO(""))
    ready = _parse(out.getvalue())[0]
    assert ready["name"] == "ready" and ready["seq"] == 1
    assert ready["data"]["platform"] == "linux"
    assert ready["data"]["displayServer"] == "x11"
    assert "overlay" in ready["data"]["capabilities"]
    assert ready["data"]["unsupported"] == []


def test_linux_helper_wayland_marks_controls_unsupported_and_blocks_session():
    out = io.StringIO()
    lines = [
        json.dumps({"v": 1, "kind": "request", "id": "a", "name": "permissions.get",
                    "data": {"kind": "screen"}}),
        json.dumps({"v": 1, "kind": "request", "id": "b", "name": "session.open",
                    "data": {"endpoint": "ws://127.0.0.1:9/v1/session", "mode": "dry-run",
                             "live": False, "excludedPids": [], "companionHost": "electron"}}),
        json.dumps({"v": 1, "kind": "request", "id": "c", "name": "state.get", "data": {}}),
        json.dumps({"v": 1, "kind": "request", "id": "d", "name": "shutdown", "data": {}}),
    ]
    def no_client(endpoint):
        raise RuntimeError("no Linux client on this host")

    helper = linux_helper.LinuxHelper(
        linux_helper.ControlWriter(out), env={"WAYLAND_DISPLAY": "wayland-0"},
        session_factory=no_client,
    )
    helper.run(io.StringIO("\n".join(lines) + "\n"))
    msgs = _parse(out.getvalue())
    responses = {m["id"]: m for m in msgs if m["kind"] == "response"}
    assert responses["a"]["ok"] is True
    assert "input_injection" in responses["a"]["data"]["unsupported"]
    assert responses["b"]["ok"] is False and responses["b"]["error"]["code"] == "not_ready"
    assert responses["c"]["data"]["displayServer"] == "wayland"
    assert responses["d"]["ok"] is True


def test_linux_helper_cli_ready_on_stdin_stdout():
    env = {"PATH": "/usr/bin:/bin", "PYTHONPATH": str(REPO_ROOT / "src")}
    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "linux" / "helper.py")],
        input="", capture_output=True, text=True, timeout=30, env=env,
    )
    assert proc.returncode == 0, proc.stderr
    msgs = _parse(proc.stdout)
    assert msgs[0]["name"] == "ready"
    assert msgs[0]["data"]["platform"] == "linux"


def test_linux_helper_session_adapter_with_fake_headless_client():
    import asyncio

    class FakeClient:
        def __init__(self):
            self.session_id = ""
            self.live_on = False
            self.posted = []
            self.stopped = False

        async def _network_main(self):
            await asyncio.sleep(0.02)
            self.session_id = "s_linux_fake"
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
        {"v": 1, "kind": "request", "id": "o2", "name": "session.open",
         "data": {"endpoint": "ws://127.0.0.1:9/v1/session", "mode": "dry-run",
                  "live": False, "excludedPids": [], "companionHost": "electron"}},
    ]
    helpers = linux_helper
    h = helpers.LinuxHelper(
        helpers.ControlWriter(out), env={"DISPLAY": ":0", "XDG_SESSION_TYPE": "x11"},
        session_factory=factory,
    )
    h.run(io.StringIO("\n".join(json.dumps(x) for x in lines) + "\n"))
    msgs = _parse(out.getvalue())
    resp = {m["id"]: m for m in msgs if m["kind"] == "response"}
    assert resp["o"]["ok"] is True and resp["o"]["data"]["session"] == "s_linux_fake"
    assert resp["t"]["ok"] is True and resp["t"]["data"]["accepted"] is True
    assert resp["l"]["ok"] is True
    assert resp["s"]["data"]["connection"] == "connected"
    assert resp["s"]["data"]["live"] is True
    assert resp["s"]["data"]["stopped"] is False
    assert resp["x"]["ok"] is True
    assert resp["t2"]["error"]["code"] == "session_not_open"
    assert resp["o2"]["ok"] is True
    assert ("json", {"type": "input.text.append", "data": {"text": "hi"}}) in clients[0].posted
    assert clients[0].stopped is True
    assert clients[1].stopped is True
