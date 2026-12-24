#!/usr/bin/env python3
"""control-v1 JSONL helper for Linux (T11 — first extraction pass).

Reports the real display-server capabilities in the `ready` event so the React
UI can disable unsupported controls:
  - X11     : screen capture, Win32-style input injection, overlay, virtual cursor
  - Wayland : screen capture via portal + virtual cursor only; global input
              injection and always-on-top overlay are NOT supported.
  - none    : headless, no capture/input capabilities.

The legacy Tk entry (`linux/miniskydive_linux.py`) is unchanged.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import threading
import time
from typing import Any, IO

PLATFORM = "linux"
MAX_LINE = 256 * 1024
ERROR_CODES = {
    "protocol_error",
    "unsupported_version",
    "not_ready",
    "session_not_open",
    "permission_denied",
    "invalid_params",
    "timeout",
    "conflict",
    "internal_error",
}


def capabilities_for(env: dict[str, str] | None = None) -> dict[str, Any]:
    """Map the session type to the capability list advertised in `ready`.

    `ready.capabilities` is a flat string array by contract; the extra
    `displayServer` / `unsupported` keys live in the same `ready.data` object.
    """
    env = dict(os.environ if env is None else env)
    session_type = (env.get("XDG_SESSION_TYPE") or "").strip().lower()
    wayland = session_type == "wayland" or bool(env.get("WAYLAND_DISPLAY"))
    x11 = bool(env.get("DISPLAY")) and not wayland

    if wayland:
        return {
            "displayServer": "wayland",
            "capabilities": ["screen_capture_portal", "virtual_cursor"],
            "unsupported": ["input_injection", "overlay", "global_hotkey"],
        }
    if x11:
        return {
            "displayServer": "x11",
            "capabilities": [
                "screen_capture", "input_injection", "overlay", "virtual_cursor", "global_hotkey",
            ],
            "unsupported": [],
        }
    return {
        "displayServer": "none",
        "capabilities": [],
        "unsupported": ["screen_capture", "input_injection", "overlay", "virtual_cursor"],
    }


class ProtocolError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class ControlWriter:
    def __init__(self, stream: IO[str]) -> None:
        self._stream = stream
        self._lock = threading.Lock()
        self.seq = 0

    def event(self, name: str, data: dict[str, Any]) -> None:
        self.seq += 1
        self._write({"v": 1, "kind": "event", "seq": self.seq, "name": name, "data": data})

    def response(self, id: str, ok: bool, data: dict[str, Any] | None = None,
                 error: dict[str, Any] | None = None) -> None:
        msg: dict[str, Any] = {"v": 1, "kind": "response", "id": id, "ok": ok}
        if data is not None:
            msg["data"] = data
        if error is not None:
            msg["error"] = error
        self._write(msg)

    def _write(self, obj: dict[str, Any]) -> None:
        line = json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._lock:
            self._stream.write(line)
            self._stream.flush()


def validate_request(obj: Any) -> tuple[str, str, dict[str, Any]]:
    if not isinstance(obj, dict):
        raise ProtocolError("protocol_error", "envelope must be a JSON object")
    if obj.get("v") != 1 or isinstance(obj.get("v"), bool):
        raise ProtocolError("unsupported_version", "unsupported protocol version")
    if obj.get("kind") != "request":
        raise ProtocolError("protocol_error", "only request envelopes are accepted")
    req_id = obj.get("id")
    if not isinstance(req_id, str) or not req_id:
        raise ProtocolError("protocol_error", "request requires non-empty id")
    name = obj.get("name")
    if not isinstance(name, str) or not name:
        raise ProtocolError("protocol_error", "request requires name")
    data = obj.get("data", {})
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise ProtocolError("protocol_error", "data must be an object")
    return req_id, name, data


class LinuxHelper:
    def __init__(self, writer: ControlWriter, env: dict[str, str] | None = None,
                 session_factory: Any = None) -> None:
        self.writer = writer
        self.caps = capabilities_for(env)
        self.stopped = False
        self.preferences: dict[str, Any] = {}
        self.excluded_pids: list[int] = []
        self.live_on = False
        self.session_open = False
        self.session: Any = None
        self._session_thread: threading.Thread | None = None
        self._session_factory = session_factory or default_session_factory

    def _state(self) -> dict[str, Any]:
        return {
            "connection": "connected" if self.session_open else "offline",
            "phase": "idle" if self.session_open else "paused",
            "live": self.live_on,
            "stopped": not self.session_open,
            "tasks": [],
            "excludedPids": list(self.excluded_pids),
            "preferences": dict(self.preferences),
            "displayServer": self.caps["displayServer"],
            "capabilities": list(self.caps["capabilities"]),
        }

    def handle(self, req_id: str, name: str, data: dict[str, Any]) -> None:
        try:
            self._dispatch(req_id, name, data)
        except ProtocolError as exc:
            self.writer.response(req_id, False, error={
                "code": exc.code if exc.code in ERROR_CODES else "protocol_error",
                "message": exc.message or "protocol error", "retryable": False,
            })
        except Exception as exc:  # pragma: no cover - protective boundary
            self.writer.response(req_id, False, error={
                "code": "internal_error", "message": str(exc) or "internal error", "retryable": False,
            })

    def _dispatch(self, req_id: str, name: str, data: dict[str, Any]) -> None:
        if name == "permissions.get":
            # Linux permission probes belong to the platform extraction; expose
            # display-server-derived capability instead of guessing.
            statuses = {"screen": "unknown", "mic": "unknown", "accessibility": "unknown"}
            kind = data.get("kind")
            payload: dict[str, Any] = {"permissions": statuses}
            if isinstance(kind, str):
                if kind not in statuses:
                    raise ProtocolError("invalid_params", "unknown permission kind")
                payload["kind"] = kind
                payload["status"] = statuses[kind]
            payload["capabilities"] = list(self.caps["capabilities"])
            payload["unsupported"] = list(self.caps["unsupported"])
            self.writer.response(req_id, True, data=payload)
            return
        if name == "state.get":
            self.writer.response(req_id, True, data=self._state())
            return
        if name == "shutdown":
            self._stop_session()
            self.writer.response(req_id, True, data={})
            self.stopped = True
            return
        if name == "excludedPids.set":
            pids = data.get("pids")
            if not isinstance(pids, list) or not all(
                isinstance(v, int) and not isinstance(v, bool) for v in pids
            ):
                raise ProtocolError("invalid_params", "excludedPids.set.pids must be number[]")
            self.excluded_pids = list(pids)
            self.writer.response(req_id, True, data={})
            return
        if name == "preferences.updated":
            required = {
                "language", "driveMode", "includeOwnWindows", "routeRepliesToCaptions",
                "virtualCursorEnabled", "wakeWord", "wakeModel", "readVoiceReplies",
                "readTextReplies", "speechEngine",
            }
            if not required.issubset(data.keys()):
                raise ProtocolError("invalid_params", "preferences.updated is missing locked fields")
            self.preferences = dict(data)
            self.writer.response(req_id, True, data={})
            return
        if name == "session.open":
            # Unsupported capabilities must not claim readiness.
            if not self.caps["capabilities"]:
                raise ProtocolError("not_ready", "no display server capabilities")
            self._open_session(req_id, data)
            return
        if name == "live.set":
            if not isinstance(data.get("on"), bool):
                raise ProtocolError("invalid_params", "live.set.on must be a boolean")
            self._set_live(req_id, bool(data["on"]))
            return
        if name == "text.submit":
            if not isinstance(data.get("text"), str) or not data["text"].strip():
                raise ProtocolError("invalid_params", "text.submit requires non-empty data.text")
            self._submit_text(req_id, data["text"].strip())
            return
        if name == "session.stop":
            self._stop_session(reason=data.get("reason") if isinstance(data.get("reason"), str) else None)
            self.writer.response(req_id, True, data={})
            return
        if name == "shortcuts.set":
            self.writer.response(req_id, True, data={})
            return
        if name in ("task.activate", "task.dismiss"):
            raise ProtocolError("invalid_params", "task is not part of the current session")
        raise ProtocolError("protocol_error", f"unknown request name: {name}")

    def _stop_session(self, reason: str | None = None) -> None:
        client = self.session
        had_session = self.session_open or client is not None
        if client is not None:
            try:
                stop_fn = getattr(client, "_on_stop_clicked", None)
                if callable(stop_fn):
                    stop_fn()
            except Exception:
                pass
        self.session = None
        self.session_open = False
        self.live_on = False
        self._session_thread = None
        if had_session:
            phase_data: dict[str, Any] = {"phase": "paused", "label": "Stopped"}
            if reason:
                phase_data["reason"] = reason
            self.writer.event("connection.changed", {"status": "offline"})
            self.writer.event("phase.changed", phase_data)

    # --- headless Linux client adapter -----------------------------------
    def _open_session(self, req_id: str, data: dict[str, Any]) -> None:
        if self.session_open or self.session is not None:
            raise ProtocolError("conflict", "a session is already open")
        endpoint = data.get("endpoint")
        if not isinstance(endpoint, str) or not (
            endpoint.startswith("ws://") or endpoint.startswith("wss://")
        ):
            raise ProtocolError("invalid_params", "session.open.endpoint must be ws:// or wss://")
        auth_token = data.get("authToken")
        if auth_token is not None and not isinstance(auth_token, str):
            raise ProtocolError("invalid_params", "session.open.authToken must be a string")
        try:
            client = self._session_factory(endpoint)
        except Exception as exc:
            raise ProtocolError("not_ready", f"could not launch headless Linux client: {exc}")
        if auth_token and hasattr(client, "auth_token"):
            try:
                client.auth_token = auth_token
            except Exception:
                pass
        self.session = client
        worker = getattr(client, "_network_main", None)
        if callable(worker):
            def run_network() -> None:
                try:
                    asyncio.run(worker())
                except Exception as exc:  # pragma: no cover - background loop logging
                    print(f"[MiniSkydiveLinuxHelper] network loop ended: {exc}", file=sys.stderr)

            self._session_thread = threading.Thread(target=run_network, daemon=True)
            self._session_thread.start()
        deadline = time.monotonic() + 15.0
        sid = ""
        while time.monotonic() < deadline:
            sid = str(getattr(client, "session_id", "") or "")
            if sid:
                break
            if self._session_thread is not None and not self._session_thread.is_alive():
                break
            time.sleep(0.02)
        if not sid:
            self.session = None
            self._session_thread = None
            raise ProtocolError("timeout", "session.created timeout")
        self.session_open = True
        self.writer.event("connection.changed", {"status": "connected"})
        self.writer.event("phase.changed", {"phase": "idle", "label": "Ready"})
        self.writer.response(req_id, True, data={"session": sid})

    def _submit_text(self, req_id: str, text: str) -> None:
        if not self.session_open or self.session is None:
            raise ProtocolError("session_not_open", "no handshaken session")
        post = getattr(self.session, "_post_net", None)
        if not callable(post):
            raise ProtocolError("internal_error", "Linux client has no network queue")
        post("json", {"type": "input.text.append", "data": {"text": text}})
        self.writer.response(req_id, True, data={"accepted": True})

    def _set_live(self, req_id: str, on: bool) -> None:
        if not self.session_open or self.session is None:
            raise ProtocolError("session_not_open", "no handshaken session")
        client = self.session
        try:
            client.live_on = on
            wake = getattr(client, "_wake_live_event", None)
            if callable(wake):
                wake()
            post = getattr(client, "_post_net", None)
            if callable(post):
                post("json", {"type": "live.start" if on else "live.stop", "data": {}})
        except Exception as exc:
            raise ProtocolError("internal_error", str(exc))
        self.live_on = on
        self.writer.response(req_id, True, data={})

    def run(self, stream: IO[str]) -> int:
        ready_data: dict[str, Any] = {
            "platform": PLATFORM,
            "helperPid": os.getpid(),
            "capabilities": list(self.caps["capabilities"]),
            "companionHost": "electron",
            "displayServer": self.caps["displayServer"],
            "unsupported": list(self.caps["unsupported"]),
        }
        self.writer.event("ready", ready_data)
        for raw in stream:
            line = raw.strip()
            if not line:
                continue
            if len(raw.encode("utf-8")) > MAX_LINE:
                print("[MiniSkydiveLinuxHelper] oversized control line dropped", file=sys.stderr)
                continue
            try:
                obj = json.loads(line)
            except Exception:
                print("[MiniSkydiveLinuxHelper] non-JSON control line dropped", file=sys.stderr)
                continue
            try:
                req_id, name, data = validate_request(obj)
            except ProtocolError as exc:
                if isinstance(obj, dict) and isinstance(obj.get("id"), str) and obj.get("id"):
                    self.writer.response(obj["id"], False, error={
                        "code": exc.code if exc.code in ERROR_CODES else "protocol_error",
                        "message": exc.message or "protocol error", "retryable": False,
                    })
                continue
            self.handle(req_id, name, data)
            if self.stopped:
                break
        if not self.stopped:
            self._stop_session(reason="parent_eof")
        return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MiniSkydive Linux control-v1 helper")
    parser.parse_args(argv)
    return LinuxHelper(ControlWriter(sys.stdout)).run(sys.stdin)


def default_session_factory(endpoint: str) -> Any:
    """Run the existing Linux Tk client without showing its widgets."""
    here = os.path.dirname(os.path.abspath(__file__))
    if here not in sys.path:
        sys.path.insert(0, here)
    import miniskydive_linux  # type: ignore

    client = miniskydive_linux.MiniSkydiveLinuxClient(
        endpoint, tk_module=miniskydive_linux._HeadlessLinuxTkStub
    )
    try:
        client.live_on = False
    except Exception:
        pass
    return client


if __name__ == "__main__":
    raise SystemExit(main())
