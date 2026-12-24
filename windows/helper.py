#!/usr/bin/env python3
"""control-v1 JSONL helper for Windows (T10 — first extraction pass).

The Electron Main can spawn this process instead of the Swift Helper on
Windows. It speaks the same control-v1 envelope as `MiniSkydiveHelper`.
The Windows-only capture/input/overlay modules are imported lazily so the
protocol layer can be unit-tested on any platform; the legacy Tk entry
(`windows/miniskydive_win.py`) is kept unchanged.

Status: protocol host + capability negotiation are implemented. Session
handlers that need Win32 capture/execution are stubs until the headless
extraction of the Tk client lands.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import threading
import time
from typing import Any, Callable, IO

PLATFORM = "windows"
MAX_LINE = 256 * 1024
ALLOWED_REQUESTS = {
    "permissions.get",
    "permissions.request",
    "state.get",
    "shutdown",
}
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


class ProtocolError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class ControlWriter:
    """Serialized JSONL stdout writer. Logging must never touch stdout."""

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
    name = obj.get("name")
    if not isinstance(req_id, str) or not req_id:
        raise ProtocolError("protocol_error", "request requires non-empty id")
    if not isinstance(name, str) or not name:
        raise ProtocolError("protocol_error", "request requires name")
    data = obj.get("data", {})
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise ProtocolError("protocol_error", "data must be an object")
    return req_id, name, data


class WindowsHelper:
    """Minimal control-v1 host.

    `backend` is an optional object with methods like `permissions()`,
    `request_permission(kind)` and `state()`; tests inject a fake one.
    """

    def __init__(self, writer: ControlWriter, backend: Any = None, session_factory: Any = None) -> None:
        self.writer = writer
        self.backend = backend
        self.stopped = False
        self.preferences: dict[str, Any] = {}
        self.excluded_pids: list[int] = []
        self.shortcut_bindings: dict[str, str] = {}
        self.live_on = False
        self.session_open = False
        self.session: Any = None
        self._session_thread: threading.Thread | None = None
        # Optional injected factory for tests: (endpoint) -> client object.
        self._session_factory = session_factory or default_session_factory

    # --- capabilities -----------------------------------------------------
    def capabilities(self) -> list[str]:
        caps = ["permissions"]
        if self.backend is not None:
            caps.extend(getattr(self.backend, "capabilities", lambda: [])())
        return caps

    def _permission_statuses(self) -> dict[str, str]:
        if self.backend is not None and hasattr(self.backend, "permissions"):
            return dict(self.backend.permissions())
        # Windows has no TCC: report the conservative defaults; the real
        # capture/input probe arrives with the headless extraction.
        return {"screen": "unknown", "mic": "unknown", "accessibility": "unknown"}

    def _permission_status(self, kind: str) -> str:
        return self._permission_statuses().get(kind, "unknown")

    # --- requests ---------------------------------------------------------
    def handle(self, req_id: str, name: str, data: dict[str, Any]) -> None:
        try:
            self._dispatch(req_id, name, data)
        except ProtocolError as exc:
            self.writer.response(req_id, False, error={
                "code": exc.code if exc.code in ERROR_CODES else "protocol_error",
                "message": exc.message or "protocol error",
                "retryable": False,
            })
        except Exception as exc:  # pragma: no cover - protective boundary
            self.writer.response(req_id, False, error={
                "code": "internal_error", "message": str(exc) or "internal error",
                "retryable": False,
            })

    def _dispatch(self, req_id: str, name: str, data: dict[str, Any]) -> None:
        if name == "permissions.get":
            kind = data.get("kind")
            if kind is not None:
                if kind not in ("screen", "mic", "accessibility"):
                    raise ProtocolError("invalid_params", "unknown permission kind")
                self.writer.response(req_id, True, data={
                    "permissions": self._permission_statuses(),
                    "kind": kind,
                    "status": self._permission_status(kind),
                })
            else:
                self.writer.response(req_id, True, data={"permissions": self._permission_statuses()})
            return

        if name == "permissions.request":
            kind = data.get("kind")
            if kind not in ("screen", "mic", "accessibility"):
                raise ProtocolError("invalid_params", "permissions.request requires kind")
            self.writer.response(req_id, True, data={"status": "pending"})
            self.writer.event("permissions.changed", {"kind": kind, "status": self._permission_status(kind)})
            return

        if name == "state.get":
            self.writer.response(req_id, True, data=self._state())
            return

        if name == "shutdown":
            self._stop_session()
            self.writer.response(req_id, True, data={})
            self.stopped = True
            return

        if name.startswith("spike."):
            raise ProtocolError("invalid_params", f"unsupported request: {name}")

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

        if name == "shortcuts.set":
            bindings = data.get("bindings")
            if not isinstance(bindings, dict) or not all(
                isinstance(k, str) and isinstance(v, str) for k, v in bindings.items()
            ):
                raise ProtocolError("invalid_params", "shortcuts.set.bindings must be Record<string,string>")
            self.shortcut_bindings = dict(bindings)
            self.writer.response(req_id, True, data={"accepted": [], "conflicts": []})
            return

        if name == "session.stop":
            self._stop_session(reason=data.get("reason") if isinstance(data.get("reason"), str) else None)
            self.writer.response(req_id, True, data={})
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

        if name in ("task.activate", "task.dismiss"):
            raise ProtocolError("invalid_params", "task is not part of the current session")

        if name == "session.open":
            self._open_session(req_id, data)
            return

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

    # --- headless Windows client adapter --------------------------------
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
            raise ProtocolError("not_ready", f"could not launch headless Windows client: {exc}")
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
                    print(f"[MiniSkydiveWindowsHelper] network loop ended: {exc}", file=sys.stderr)

            self._session_thread = threading.Thread(target=run_network, daemon=True)
            self._session_thread.start()
        # Wait for the client's session.created handler to fill session_id.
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
            raise ProtocolError("internal_error", "Windows client has no network queue")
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

    def _state(self) -> dict[str, Any]:
        if self.backend is not None and hasattr(self.backend, "state"):
            return dict(self.backend.state())
        return {
            "connection": "connected" if self.session_open else "offline",
            "phase": "idle" if self.session_open else "paused",
            "live": self.live_on,
            "stopped": not self.session_open,
            "tasks": [],
            "excludedPids": list(self.excluded_pids),
            "preferences": dict(self.preferences),
            "shortcutBindings": dict(self.shortcut_bindings),
        }

    # --- run loop ---------------------------------------------------------
    def run(self, stream: IO[str]) -> int:
        self.writer.event("ready", {
            "platform": PLATFORM,
            "helperPid": os.getpid(),
            "capabilities": self.capabilities(),
            "companionHost": "electron",
        })
        for raw in stream:
            line = raw.strip()
            if not line:
                continue
            if len(raw.encode("utf-8")) > MAX_LINE:
                # No id is parsed from an oversized line by contract.
                print("[MiniSkydiveWindowsHelper] oversized control line dropped", file=sys.stderr)
                continue
            try:
                obj = json.loads(line)
            except Exception:
                print("[MiniSkydiveWindowsHelper] non-JSON control line dropped", file=sys.stderr)
                continue
            try:
                req_id, name, data = validate_request(obj)
            except ProtocolError as exc:
                # Best effort: answer when the envelope carries a usable id.
                if isinstance(obj, dict) and isinstance(obj.get("id"), str) and obj.get("id"):
                    self.writer.response(obj["id"], False, error={
                        "code": exc.code if exc.code in ERROR_CODES else "protocol_error",
                        "message": exc.message or "protocol error",
                        "retryable": False,
                    })
                continue
            self.handle(req_id, name, data)
            if self.stopped:
                break
        if not self.stopped:
            self._stop_session(reason="parent_eof")
        return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MiniSkydive Windows control-v1 helper")
    parser.parse_args(argv)
    return WindowsHelper(ControlWriter(sys.stdout)).run(sys.stdin)



def default_session_factory(endpoint: str) -> Any:
    """Run the existing Windows Tk client without showing its widgets.

    The client already supports a `tk_module` injection (its own
    `_HeadlessTkStub`), so the protocol helper reuses the whole session /
    capture / Win32 input / overlay logic without duplicating it.
    """
    here = os.path.dirname(os.path.abspath(__file__))
    if here not in sys.path:
        sys.path.insert(0, here)
    import miniskydive_win  # type: ignore

    client = miniskydive_win.MiniSkydiveWindowsClient(
        endpoint, tk_module=miniskydive_win._HeadlessTkStub
    )
    try:
        client.live_on = False
    except Exception:
        pass
    return client


if __name__ == "__main__":
    raise SystemExit(main())
