#!/usr/bin/env python3
"""T0: generate and check the synthetic desktop protocol fixtures.

Usage (from the repository root):

    .venv/bin/python protocol/desktop/generate_fixtures.py --write
    .venv/bin/python protocol/desktop/generate_fixtures.py --check

Every value in these fixtures is synthetic: there are no real API keys, real
screen captures, real audio, or real session identifiers.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "fixtures"

MAX_LINE_BYTES = 256 * 1024
MEDIA_HEADER = struct.Struct(">BdI")
MEDIA_CHANNEL_JPEG = 1
MEDIA_TIMESTAMP = 1.25
MEDIA_SEQUENCE = 1
MEDIA_WIDTH = 16
MEDIA_HEIGHT = 16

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

REQUEST_NAMES = {
    "session.open",
    "session.stop",
    "text.submit",
    "live.set",
    "task.activate",
    "task.dismiss",
    "state.get",
    "permissions.get",
    "permissions.request",
    "excludedPids.set",
    "preferences.updated",
    "shortcuts.set",
    "shutdown",
}

EVENT_NAMES = {
    "ready",
    "phase.changed",
    "connection.changed",
    "task.updated",
    "reply.received",
    "transcript.updated",
    "mic.level",
    "permissions.changed",
    "window.openRequested",
    "preferences.changeRequested",
}

COMPANION_HOSTS = {"swift", "electron", "none"}
PERMISSION_KINDS = {"screen", "mic", "accessibility"}
WINDOW_TARGETS = {"workspace", "settings", "history"}


def _dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _is_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _is_nonempty_str(value) -> bool:
    return isinstance(value, str) and value != ""


# ---------------------------------------------------------------------------
# control-v1 valid transcript
# ---------------------------------------------------------------------------


def _valid_messages() -> list[dict]:
    messages: list[dict] = []

    def add(message: dict) -> None:
        messages.append(message)

    def event(seq: int, name: str, data: dict, *, session: str | None = "s_synthetic0001") -> None:
        message = {"v": 1, "kind": "event", "seq": seq, "name": name, "data": data}
        if session is not None:
            message["session"] = session
        add(message)

    def request(request_id: str, name: str, data: dict) -> None:
        add({"v": 1, "kind": "request", "id": request_id, "name": name, "data": data})

    def response(request_id: str, data: dict | None = None) -> None:
        message = {"v": 1, "kind": "response", "id": request_id, "ok": True}
        if data is not None:
            message["data"] = data
        add(message)

    # Happy path: ready -> session.open -> text.submit -> events.
    event(
        1,
        "ready",
        {
            "platform": "macos",
            "helperPid": 4242,
            "capabilities": ["fresh_frame", "virtual_cursor"],
            "companionHost": "swift",
        },
        session=None,
    )
    request(
        "m-1",
        "session.open",
        {
            "endpoint": "ws://127.0.0.1:8790/v1/session",
            "mode": "dry-run",
            "live": False,
            "excludedPids": [4243],
            "companionHost": "swift",
        },
    )
    response("m-1", {"session": "s_synthetic0001"})
    request("m-2", "text.submit", {"text": "合成文本：请描述测试窗口"})
    response("m-2", {"accepted": True})
    event(2, "phase.changed", {"phase": "working"})
    event(
        3,
        "task.updated",
        {"taskId": "task-1", "title": "合成任务", "state": "active", "notes": []},
    )
    event(4, "reply.received", {"taskId": "task-1", "text": "合成回复"})
    event(5, "transcript.updated", {"text": "合成转录", "final": True})
    event(6, "mic.level", {"level": 0.25})
    event(7, "connection.changed", {"status": "connected"})
    event(8, "permissions.changed", {"kind": "screen", "status": "granted"})
    event(9, "window.openRequested", {"target": "settings"})
    event(10, "preferences.changeRequested", {"patch": {"language": "zh-Hans"}})

    request("m-3", "session.stop", {"reason": "user_stop"})
    response("m-3", {})
    request("m-4", "live.set", {"on": True, "wakeMode": False})
    response("m-4", {})
    request("m-5", "task.activate", {"taskId": "task-1"})
    response("m-5", {})
    request("m-6", "task.dismiss", {"taskId": "task-1"})
    response("m-6", {})
    request("m-7", "state.get", {})
    response(
        "m-7",
        {
            "session": "s_synthetic0001",
            "phase": "idle",
            "live": False,
            "tasks": [],
            "lastEventSeq": 10,
        },
    )
    request("m-8", "permissions.get", {"kind": "screen"})
    response("m-8", {"kind": "screen", "status": "granted"})
    request("m-9", "permissions.request", {"kind": "mic"})
    response("m-9", {"status": "pending"})
    request("m-10", "excludedPids.set", {"pids": [4243, 4244]})
    response("m-10", {})
    request(
        "m-11",
        "preferences.updated",
        {
            "language": "zh-Hans",
            "driveMode": False,
            "includeOwnWindows": False,
            "routeRepliesToCaptions": True,
            "virtualCursorEnabled": True,
            "wakeWord": "你好贾维斯",
            "wakeModel": "int8",
            "readVoiceReplies": True,
            "readTextReplies": False,
            "speechEngine": "system",
        },
    )
    response("m-11", {})
    request(
        "m-12",
        "shortcuts.set",
        {
            "bindings": {
                "toggleLive": "Command+Shift+M",
                "emergencyStop": "Command+Escape",
            }
        },
    )
    response("m-12", {"conflicts": []})
    request(
        "m-13",
        "session.open",
        {
            "endpoint": "ws://127.0.0.1:8790/v1/session",
            "mode": "dry-run",
            "live": False,
            "authToken": "synthetic-not-a-secret",
            "excludedPids": [],
            "companionHost": "electron",
        },
    )
    response("m-13", {"session": "s_synthetic0002"})
    request("m-14", "shutdown", {})
    response("m-14", {})

    # One request/response pair per fixed error code.
    error_cases = [
        ("protocol_error", "state.get", {}, False),
        (
            "unsupported_version",
            "session.open",
            {
                "endpoint": "ws://127.0.0.1:8790/v1/session",
                "mode": "dry-run",
                "live": False,
                "excludedPids": [],
                "companionHost": "swift",
            },
            False,
        ),
        ("not_ready", "text.submit", {"text": "合成文本"}, False),
        ("session_not_open", "text.submit", {"text": "合成文本"}, False),
        ("permission_denied", "permissions.request", {"kind": "screen"}, False),
        ("invalid_params", "text.submit", {"text": "合成文本"}, False),
        ("timeout", "state.get", {}, True),
        ("conflict", "task.activate", {"taskId": "task-1"}, False),
        ("internal_error", "state.get", {}, False),
    ]
    for index, (code, name, data, retryable) in enumerate(error_cases, start=1):
        request_id = f"e-{index}"
        request(request_id, name, data)
        add(
            {
                "v": 1,
                "kind": "response",
                "id": request_id,
                "ok": False,
                "error": {
                    "code": code,
                    "message": f"合成错误：{code}",
                    "retryable": retryable,
                },
            }
        )

    return messages


# ---------------------------------------------------------------------------
# control-v1 invalid lines
# ---------------------------------------------------------------------------


def _invalid_lines() -> list[tuple[str, str, str]]:
    """Return (raw_line, reason, expected_code) triples."""

    cases: list[tuple[str, str, str]] = []

    def add(message, reason: str, code: str = "protocol_error") -> None:
        cases.append((_dumps(message), reason, code))

    add(
        {"v": 2, "kind": "event", "seq": 1, "name": "ready", "data": {}},
        "v 必须为整数 1",
        "unsupported_version",
    )
    add(
        {"v": 1, "kind": "notification", "name": "ready", "data": {}},
        "kind 只能是 request/response/event",
    )
    add(
        {"v": 1, "kind": "request", "name": "state.get", "data": {}},
        "request 缺少非空 id",
    )
    add(
        {"v": 1, "kind": "request", "id": "bad-1", "data": {}},
        "request 缺少 name",
    )
    add(
        {
            "v": 1,
            "kind": "request",
            "id": "bad-2",
            "name": "text.submit",
            "data": ["合成文本"],
        },
        "data 必须是对象",
    )
    add(
        {"v": 1, "kind": "response", "id": "bad-3", "data": {}},
        "response 缺少布尔 ok",
    )
    add(
        {"v": 1, "kind": "response", "id": "bad-4", "ok": False},
        "ok=false 时必须带 error",
    )
    add(
        {
            "v": 1,
            "kind": "response",
            "id": "bad-5",
            "ok": False,
            "error": {
                "code": "unknown_error",
                "message": "合成错误",
                "retryable": False,
            },
        },
        "error.code 必须在固定错误码枚举内",
    )
    add(
        {
            "v": 1,
            "kind": "response",
            "id": "bad-6",
            "ok": False,
            "error": {"code": "internal_error", "message": "合成错误"},
        },
        "error.retryable 必须为布尔",
    )
    add(
        {
            "v": 1,
            "kind": "response",
            "id": "bad-7",
            "ok": False,
            "error": {"code": "internal_error", "retryable": False},
        },
        "error.message 必须为非空字符串",
    )
    add(
        {
            "v": 1,
            "kind": "event",
            "seq": 0,
            "name": "phase.changed",
            "data": {"phase": "working"},
        },
        "event.seq 必须为正整数",
    )
    add(
        {
            "v": 1,
            "kind": "event",
            "seq": 1.5,
            "name": "phase.changed",
            "data": {"phase": "working"},
        },
        "event.seq 必须为正整数（不是小数）",
    )
    add(
        {
            "v": 1,
            "kind": "event",
            "seq": "2",
            "name": "phase.changed",
            "data": {"phase": "working"},
        },
        "event.seq 必须为数字",
    )
    add(
        {
            "v": 1,
            "kind": "event",
            "name": "phase.changed",
            "data": {"phase": "working"},
        },
        "event 缺少 seq",
    )
    add(
        {"v": 1, "kind": "event", "seq": 3, "data": {"phase": "working"}},
        "event 缺少 name",
    )
    add(
        {"v": 1, "kind": "event", "seq": 4, "name": "phase.changed"},
        "event 缺少 data",
    )
    add(
        {
            "v": 1,
            "kind": "event",
            "seq": 5,
            "name": "phase.changed",
            "data": "working",
        },
        "event.data 必须是对象",
    )
    add(
        {"v": 1, "kind": "request", "id": "", "name": "state.get", "data": {}},
        "request.id 不能为空字符串",
    )
    add(
        {"v": 1, "kind": "request", "id": "bad-8", "name": "text.submit", "data": {}},
        "text.submit 缺少 data.text",
        "invalid_params",
    )
    add(
        {"v": 1, "kind": "request", "id": "bad-9", "name": "text.submit"},
        "text.submit 缺少 data.text",
        "invalid_params",
    )
    add(
        {
            "v": 1,
            "kind": "request",
            "id": "bad-10",
            "name": "session.open",
            "data": {
                "endpoint": "ws://127.0.0.1:8790/v1/session",
                "mode": "dry-run",
                "live": False,
                "excludedPids": [],
                "companionHost": "bogus",
            },
        },
        "session.open.companionHost 必须为 swift|electron|none",
        "invalid_params",
    )
    add(
        {
            "v": 1,
            "kind": "request",
            "id": "bad-11",
            "name": "permissions.request",
            "data": {"kind": "camera"},
        },
        "permissions.request.kind 必须为 screen|mic|accessibility",
        "invalid_params",
    )
    add(
        {
            "v": 1,
            "kind": "request",
            "id": "bad-12",
            "name": "shortcuts.set",
            "data": {"bindings": ["Command+Shift+M"]},
        },
        "shortcuts.set.bindings 必须是 Record<string, string>",
        "invalid_params",
    )
    add(
        {
            "v": 1,
            "kind": "event",
            "seq": 6,
            "name": "ready",
            "data": {
                "platform": "macos",
                "helperPid": "4242",
                "capabilities": [],
                "companionHost": "swift",
            },
        },
        "ready.helperPid 必须是 number",
    )
    add(
        {
            "v": "1",
            "kind": "event",
            "seq": 7,
            "name": "phase.changed",
            "data": {"phase": "working"},
        },
        "v 必须是数字 1（不是字符串）",
    )
    add(
        {"v": 1, "kind": "response", "id": "bad-13", "ok": "true"},
        "response.ok 必须是布尔值",
    )
    cases.append(("[]", "信封必须是 JSON 对象", "protocol_error"))
    cases.append(("not-json", "不是合法 JSON", "protocol_error"))
    add(
        {
            "v": 1,
            "kind": "event",
            "seq": 11,
            "session": 123,
            "name": "phase.changed",
            "data": {"phase": "working"},
        },
        "event.session 必须为字符串",
    )
    add(
        {"v": 1, "kind": "request", "id": "bad-14", "name": "text.unknown", "data": {}},
        "request.name 不在锁定消息清单内",
    )
    add(
        {"v": 1, "kind": "event", "seq": 12, "name": "task.deleted", "data": {}},
        "event.name 不在锁定消息清单内",
    )
    add(
        {
            "v": 1,
            "kind": "request",
            "id": "bad-15",
            "name": "preferences.updated",
            "data": {"language": "zh-Hans"},
        },
        "preferences.updated 缺少锁定的偏好字段",
        "invalid_params",
    )
    add(
        {
            "v": 1,
            "kind": "request",
            "id": "bad-16",
            "name": "excludedPids.set",
            "data": {"pids": [4243, "4244"]},
        },
        "excludedPids.set.pids 必须是 number[]",
        "invalid_params",
    )

    # Last line: a structurally valid envelope whose UTF-8 byte length exceeds 256 KiB.
    oversized = {
        "v": 1,
        "kind": "request",
        "id": "bad-oversized",
        "name": "text.submit",
        "data": {"text": "a" * (MAX_LINE_BYTES + 16)},
    }
    cases.append(
        (
            _dumps(oversized),
            f"单行超过 256 KiB（{len(_dumps(oversized).encode('utf-8'))} 字节）",
            "protocol_error",
        )
    )
    return cases


# ---------------------------------------------------------------------------
# control-v1 validation (used by --check and for documenting invalid lines)
# ---------------------------------------------------------------------------


def _check_session_open(data: dict, errors: list[str]) -> None:
    if not _is_nonempty_str(data.get("endpoint")):
        errors.append("session.open.endpoint must be a non-empty string")
    if not _is_nonempty_str(data.get("mode")):
        errors.append("session.open.mode must be a non-empty string")
    if not isinstance(data.get("live"), bool):
        errors.append("session.open.live must be boolean")
    pids = data.get("excludedPids")
    if not (isinstance(pids, list) and all(_is_int(pid) for pid in pids)):
        errors.append("session.open.excludedPids must be number[]")
    if data.get("companionHost") not in COMPANION_HOSTS:
        errors.append("session.open.companionHost must be swift|electron|none")
    if "authToken" in data and not isinstance(data["authToken"], str):
        errors.append("session.open.authToken must be a string")


def _check_session_stop(data: dict, errors: list[str]) -> None:
    if "reason" in data and not isinstance(data["reason"], str):
        errors.append("session.stop.reason must be a string")


def _check_text_submit(data: dict, errors: list[str]) -> None:
    if not _is_nonempty_str(data.get("text")):
        errors.append("text.submit.text must be a non-empty string")


def _check_live_set(data: dict, errors: list[str]) -> None:
    if not isinstance(data.get("on"), bool):
        errors.append("live.set.on must be boolean")
    if "wakeMode" in data and not isinstance(data["wakeMode"], bool):
        errors.append("live.set.wakeMode must be boolean")


def _check_task_id(data: dict, errors: list[str]) -> None:
    if not _is_nonempty_str(data.get("taskId")):
        errors.append("taskId must be a non-empty string")


def _check_permissions(data: dict, errors: list[str]) -> None:
    if "kind" in data and data["kind"] not in PERMISSION_KINDS:
        errors.append("kind must be screen|mic|accessibility")


def _check_excluded_pids(data: dict, errors: list[str]) -> None:
    pids = data.get("pids")
    if not (isinstance(pids, list) and all(_is_int(pid) for pid in pids)):
        errors.append("excludedPids.set.pids must be number[]")


PREFERENCE_STR_FIELDS = ("language", "wakeWord", "wakeModel", "speechEngine")
PREFERENCE_BOOL_FIELDS = (
    "driveMode",
    "includeOwnWindows",
    "routeRepliesToCaptions",
    "virtualCursorEnabled",
    "readVoiceReplies",
    "readTextReplies",
)


def _check_preferences(data: dict, errors: list[str]) -> None:
    for field in PREFERENCE_STR_FIELDS:
        if not isinstance(data.get(field), str):
            errors.append(f"preferences.updated.{field} must be a string")
    for field in PREFERENCE_BOOL_FIELDS:
        if not isinstance(data.get(field), bool):
            errors.append(f"preferences.updated.{field} must be boolean")


def _check_shortcuts(data: dict, errors: list[str]) -> None:
    bindings = data.get("bindings")
    if not (
        isinstance(bindings, dict)
        and all(isinstance(key, str) and isinstance(value, str) for key, value in bindings.items())
    ):
        errors.append("shortcuts.set.bindings must be Record<string, string>")


def _check_ready(data: dict, errors: list[str]) -> None:
    if not isinstance(data.get("platform"), str):
        errors.append("ready.platform must be a string")
    if not _is_int(data.get("helperPid")):
        errors.append("ready.helperPid must be a number")
    capabilities = data.get("capabilities")
    if not (isinstance(capabilities, list) and all(isinstance(item, str) for item in capabilities)):
        errors.append("ready.capabilities must be string[]")
    if data.get("companionHost") not in COMPANION_HOSTS:
        errors.append("ready.companionHost must be swift|electron|none")


def _check_phase_changed(data: dict, errors: list[str]) -> None:
    if not isinstance(data.get("phase"), str):
        errors.append("phase.changed.phase must be a string")


def _check_connection_changed(data: dict, errors: list[str]) -> None:
    if not isinstance(data.get("status"), str):
        errors.append("connection.changed.status must be a string")


def _check_task_updated(data: dict, errors: list[str]) -> None:
    if not _is_nonempty_str(data.get("taskId")):
        errors.append("task.updated.taskId must be a non-empty string")


def _check_reply_received(data: dict, errors: list[str]) -> None:
    if not isinstance(data.get("text"), str):
        errors.append("reply.received.text must be a string")


def _check_transcript_updated(data: dict, errors: list[str]) -> None:
    if not isinstance(data.get("text"), str):
        errors.append("transcript.updated.text must be a string")


def _check_mic_level(data: dict, errors: list[str]) -> None:
    if not _is_number(data.get("level")):
        errors.append("mic.level.level must be a finite number")


def _check_permissions_changed(data: dict, errors: list[str]) -> None:
    if data.get("kind") not in PERMISSION_KINDS:
        errors.append("permissions.changed.kind must be screen|mic|accessibility")
    if not isinstance(data.get("status"), str):
        errors.append("permissions.changed.status must be a string")


def _check_window_open_requested(data: dict, errors: list[str]) -> None:
    if data.get("target") not in WINDOW_TARGETS:
        errors.append("window.openRequested.target must be workspace|settings|history")


def _check_preferences_change_requested(data: dict, errors: list[str]) -> None:
    if not isinstance(data.get("patch"), dict):
        errors.append("preferences.changeRequested.patch must be an object")


REQUEST_DATA_CHECKS = {
    "session.open": _check_session_open,
    "session.stop": _check_session_stop,
    "text.submit": _check_text_submit,
    "live.set": _check_live_set,
    "task.activate": _check_task_id,
    "task.dismiss": _check_task_id,
    "state.get": lambda data, errors: None,
    "permissions.get": _check_permissions,
    "permissions.request": _check_permissions,
    "excludedPids.set": _check_excluded_pids,
    "preferences.updated": _check_preferences,
    "shortcuts.set": _check_shortcuts,
    "shutdown": lambda data, errors: None,
}

REQUEST_DATA_REQUIRED = {
    "session.open",
    "text.submit",
    "live.set",
    "task.activate",
    "task.dismiss",
    "excludedPids.set",
    "preferences.updated",
    "shortcuts.set",
}

EVENT_DATA_CHECKS = {
    "ready": _check_ready,
    "phase.changed": _check_phase_changed,
    "connection.changed": _check_connection_changed,
    "task.updated": _check_task_updated,
    "reply.received": _check_reply_received,
    "transcript.updated": _check_transcript_updated,
    "mic.level": _check_mic_level,
    "permissions.changed": _check_permissions_changed,
    "window.openRequested": _check_window_open_requested,
    "preferences.changeRequested": _check_preferences_change_requested,
}


def validate_message(message) -> list[str]:
    """Validate one decoded control-v1 envelope. Returns human-readable errors."""

    errors: list[str] = []
    if not isinstance(message, dict):
        return ["envelope must be a JSON object"]

    version = message.get("v")
    if not _is_int(version) or version != 1:
        errors.append("v must be integer 1")

    kind = message.get("kind")
    if kind not in ("request", "response", "event"):
        errors.append("kind must be request|response|event")
        return errors

    if kind == "request":
        if not _is_nonempty_str(message.get("id")):
            errors.append("request.id must be a non-empty string")
        name = message.get("name")
        if name not in REQUEST_NAMES:
            errors.append("request.name is not in the locked message list")
        if "data" in message and not isinstance(message["data"], dict):
            errors.append("request.data must be an object")
        data = message.get("data")
        if name in REQUEST_DATA_REQUIRED and not isinstance(data, dict):
            errors.append(f"{name} requires a data object")
        elif isinstance(data, dict) and name in REQUEST_DATA_CHECKS:
            REQUEST_DATA_CHECKS[name](data, errors)
        return errors

    if kind == "response":
        if not _is_nonempty_str(message.get("id")):
            errors.append("response.id must be a non-empty string")
        ok = message.get("ok")
        if not isinstance(ok, bool):
            errors.append("response.ok must be boolean")
        if "data" in message and not isinstance(message["data"], dict):
            errors.append("response.data must be an object")
        if ok is False:
            error = message.get("error")
            if not isinstance(error, dict):
                errors.append("ok=false requires an error object")
            else:
                if error.get("code") not in ERROR_CODES:
                    errors.append("error.code must be in the fixed error-code enum")
                if not _is_nonempty_str(error.get("message")):
                    errors.append("error.message must be a non-empty string")
                if not isinstance(error.get("retryable"), bool):
                    errors.append("error.retryable must be boolean")
        elif ok is True and "error" in message:
            errors.append("ok=true must not carry error")
        return errors

    # event
    seq = message.get("seq")
    if not _is_int(seq) or seq <= 0:
        errors.append("event.seq must be a positive integer")
    if "session" in message and not isinstance(message["session"], str):
        errors.append("event.session must be a string")
    name = message.get("name")
    if name not in EVENT_NAMES:
        errors.append("event.name is not in the locked message list")
    data = message.get("data")
    if not isinstance(data, dict):
        errors.append("event.data must be an object")
    elif name in EVENT_DATA_CHECKS:
        EVENT_DATA_CHECKS[name](data, errors)
    return errors


# ---------------------------------------------------------------------------
# ws_v1 handshake fixture
# ---------------------------------------------------------------------------


def _handshake_fixture() -> dict:
    return {
        "schema": "miniskydive.ws-v1.handshake.fixture",
        "synthetic": True,
        "note": (
            "Synthetic v1 /v1/session handshake. No real screen, audio, credentials, "
            "or session identifiers."
        ),
        "transport": "WebSocket text frames (JSON); example endpoint ws://127.0.0.1:8790/v1/session",
        "messages": [
            {
                "direction": "client_to_server",
                "envelope": {
                    "type": "session.create",
                    "id": "cli_synthetic001",
                    "session": "",
                    "ts": 0.0,
                    "data": {
                        "client": "MiniSkydive.app/1.0",
                        "live": False,
                        "mode": "dry-run",
                        "modes": ["drive", "dry-run"],
                        "displays": [
                            {"id": 1001, "width": 1440, "height": 900, "scale": 2.0}
                        ],
                        "capabilities": ["fresh_frame", "virtual_cursor"],
                    },
                },
            },
            {
                "direction": "server_to_client",
                "envelope": {
                    "type": "session.created",
                    "id": "evt_synthetic00000000000001",
                    "session": "s_synthetic0001",
                    "ts": 0.125,
                    "data": {
                        "session": "s_synthetic0001",
                        "brain": "skydive-agent/0.1",
                        "wake_supported": True,
                        "editable_wake_word": True,
                        "selectable_wake_model": True,
                        "provider": "deepseek:deepseek-chat",
                        "decider": "low-think-json(medium)",
                    },
                },
            },
            {
                "direction": "server_to_client",
                "envelope": {
                    "type": "computer.label.updated",
                    "id": "evt_synthetic00000000000002",
                    "session": "s_synthetic0001",
                    "ts": 0.126,
                    "data": {"label": "Paused"},
                },
            },
        ],
    }


# ---------------------------------------------------------------------------
# ws_v1 media packet fixture
# ---------------------------------------------------------------------------


def _media_payload() -> bytes:
    from PIL import Image

    image = Image.new("RGB", (MEDIA_WIDTH, MEDIA_HEIGHT), (32, 96, 160))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=75)
    return buffer.getvalue()


def _media_artifacts() -> tuple[bytes, dict]:
    payload = _media_payload()
    packet = MEDIA_HEADER.pack(MEDIA_CHANNEL_JPEG, MEDIA_TIMESTAMP, MEDIA_SEQUENCE) + payload
    metadata = {
        "schema": "miniskydive.ws-v1.media-packet.fixture",
        "synthetic": True,
        "file": "ws_v1_media_packet.bin",
        "note": "Synthetic 16x16 JPEG; not a real screenshot.",
        "header": {
            "struct": ">BdI",
            "bytes": MEDIA_HEADER.size,
            "channel": MEDIA_CHANNEL_JPEG,
            "channelName": "jpegFrame",
            "timestamp": MEDIA_TIMESTAMP,
            "sequence": MEDIA_SEQUENCE,
        },
        "payload": {
            "bytes": len(payload),
            "sha256": hashlib.sha256(payload).hexdigest(),
            "mediaType": "image/jpeg",
            "width": MEDIA_WIDTH,
            "height": MEDIA_HEIGHT,
        },
        "totalBytes": len(packet),
    }
    return packet, metadata


# ---------------------------------------------------------------------------
# build / write / check
# ---------------------------------------------------------------------------


def build_artifacts() -> dict[str, bytes]:
    valid = _valid_messages()
    valid_text = "".join(_dumps(message) + "\n" for message in valid)

    invalid_cases = _invalid_lines()
    invalid_text = "".join(case[0] + "\n" for case in invalid_cases)
    manifest = {
        "fixture": "control_v1_invalid.jsonl",
        "lineNumberBase": 1,
        "note": "Every line violates exactly one documented rule; see control-v1.md appendix.",
        "cases": [
            {"line": index, "reason": reason, "expectedCode": code}
            for index, (_, reason, code) in enumerate(invalid_cases, start=1)
        ],
    }

    packet, media_meta = _media_artifacts()
    handshake = _handshake_fixture()

    artifacts = {
        "control_v1_valid.jsonl": valid_text.encode("utf-8"),
        "control_v1_invalid.jsonl": invalid_text.encode("utf-8"),
        "control_v1_invalid_manifest.json": (
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8"),
        "ws_v1_handshake.json": (
            json.dumps(handshake, ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8"),
        "ws_v1_media_packet.bin": packet,
        "ws_v1_media_packet.json": (
            json.dumps(media_meta, ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8"),
    }
    return artifacts


def write_artifacts(artifacts: dict[str, bytes]) -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, data in artifacts.items():
        (FIXTURES / name).write_bytes(data)
        print(f"wrote {FIXTURES / name} ({len(data)} bytes)")


def check_artifacts(artifacts: dict[str, bytes]) -> list[str]:
    errors: list[str] = []

    for name, expected in artifacts.items():
        path = FIXTURES / name
        if not path.is_file():
            errors.append(f"missing fixture: {path}")
        elif path.read_bytes() != expected:
            errors.append(f"fixture out of date: {path} (re-run --write)")

    # ---- valid JSONL -------------------------------------------------------
    valid_path = FIXTURES / "control_v1_valid.jsonl"
    if valid_path.is_file():
        lines = valid_path.read_text(encoding="utf-8").splitlines()
        request_ids: set[str] = set()
        seqs: list[int] = []
        request_names: set[str] = set()
        event_names: set[str] = set()
        error_codes_seen: set[str] = set()
        for number, line in enumerate(lines, start=1):
            if len(line.encode("utf-8")) > MAX_LINE_BYTES:
                errors.append(f"valid line {number} exceeds 256 KiB")
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError as exc:
                errors.append(f"valid line {number} is not JSON: {exc}")
                continue
            problems = validate_message(message)
            if problems:
                errors.append(f"valid line {number} rejected: {problems}")
                continue
            if message["kind"] == "request":
                if message["id"] in request_ids:
                    errors.append(f"valid line {number} repeats request id {message['id']}")
                request_ids.add(message["id"])
                request_names.add(message["name"])
            elif message["kind"] == "event":
                seqs.append(message["seq"])
                event_names.add(message["name"])
            elif message["kind"] == "response":
                if message["id"] not in request_ids:
                    errors.append(f"valid line {number} answers unknown request id {message['id']}")
                if not message["ok"]:
                    error_codes_seen.add(message["error"]["code"])

        if seqs != sorted(seqs) or len(seqs) != len(set(seqs)):
            errors.append("valid event seq values must be strictly increasing")
        missing_requests = REQUEST_NAMES - request_names
        if missing_requests:
            errors.append(f"valid fixture misses request names: {sorted(missing_requests)}")
        missing_events = EVENT_NAMES - event_names
        if missing_events:
            errors.append(f"valid fixture misses event names: {sorted(missing_events)}")
        missing_codes = ERROR_CODES - error_codes_seen
        if missing_codes:
            errors.append(f"valid fixture misses error codes: {sorted(missing_codes)}")
        print(
            f"valid JSONL: {len(lines)} lines, {len(request_names)} request names, "
            f"{len(event_names)} event names, {len(error_codes_seen)} error codes"
        )

    # ---- invalid JSONL -----------------------------------------------------
    invalid_path = FIXTURES / "control_v1_invalid.jsonl"
    manifest_path = FIXTURES / "control_v1_invalid_manifest.json"
    if invalid_path.is_file():
        lines = invalid_path.read_text(encoding="utf-8").splitlines()
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if len(manifest["cases"]) != len(lines):
            errors.append("invalid manifest line count does not match invalid JSONL")
        for number, line in enumerate(lines, start=1):
            encoded = line.encode("utf-8")
            if len(encoded) > MAX_LINE_BYTES:
                continue  # rejected by size rule
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                continue  # rejected as malformed JSON
            if not validate_message(message):
                errors.append(f"invalid line {number} was accepted by the validator")
        print(f"invalid JSONL: {len(lines)} lines, all rejected as expected")

    # ---- ws_v1 handshake ---------------------------------------------------
    handshake_path = FIXTURES / "ws_v1_handshake.json"
    if handshake_path.is_file():
        handshake = json.loads(handshake_path.read_text(encoding="utf-8"))
        messages = handshake.get("messages", [])
        if len(messages) < 2:
            errors.append("handshake fixture must contain session.create and session.created")
        else:
            create = messages[0]["envelope"]
            created = messages[1]["envelope"]
            if create.get("type") != "session.create":
                errors.append("handshake first message must be session.create")
            if created.get("type") != "session.created":
                errors.append("handshake second message must be session.created")
            create_data = create.get("data", {})
            for key in ("client", "live", "mode", "modes", "displays", "capabilities"):
                if key not in create_data:
                    errors.append(f"session.create fixture misses data.{key}")
            if create_data.get("mode") != "dry-run" or create_data.get("live") is not False:
                errors.append("handshake fixture must stay dry-run and live=false")
            session_id = created.get("data", {}).get("session")
            if not session_id or created.get("session") != session_id:
                errors.append("session.created fixture must carry the same session id")
            print(f"ws_v1 handshake: {len(messages)} messages")

    # ---- ws_v1 media packet ------------------------------------------------
    packet_path = FIXTURES / "ws_v1_media_packet.bin"
    media_meta_path = FIXTURES / "ws_v1_media_packet.json"
    if packet_path.is_file() and media_meta_path.is_file():
        packet = packet_path.read_bytes()
        metadata = json.loads(media_meta_path.read_text(encoding="utf-8"))
        if len(packet) < MEDIA_HEADER.size:
            errors.append("media packet shorter than the 13-byte header")
        else:
            channel, timestamp, sequence = MEDIA_HEADER.unpack_from(packet)
            header = metadata["header"]
            if channel != header["channel"] or timestamp != header["timestamp"]:
                errors.append("media header mismatch (channel/timestamp)")
            if sequence != header["sequence"]:
                errors.append("media header mismatch (sequence)")
            if header["struct"] != ">BdI" or header["bytes"] != MEDIA_HEADER.size:
                errors.append("media metadata header description mismatch")
            payload = packet[MEDIA_HEADER.size :]
            if len(payload) != metadata["payload"]["bytes"]:
                errors.append("media payload length mismatch")
            if hashlib.sha256(payload).hexdigest() != metadata["payload"]["sha256"]:
                errors.append("media payload sha256 mismatch")
            try:
                from PIL import Image

                with Image.open(io.BytesIO(payload)) as image:
                    if image.size != (
                        metadata["payload"]["width"],
                        metadata["payload"]["height"],
                    ):
                        errors.append("media payload image size mismatch")
            except Exception as exc:  # noqa: BLE001 - report as check failure
                errors.append(f"media payload is not a decodable JPEG: {exc}")
            try:
                sys.path.insert(0, str(HERE.parents[1] / "src"))
                from skydive_agent.api.skydive_session import MEDIA_HEADER as PY_MEDIA_HEADER

                if PY_MEDIA_HEADER.size != MEDIA_HEADER.size or PY_MEDIA_HEADER.format != ">BdI":
                    errors.append("python MEDIA_HEADER does not match >BdI / 13 bytes")
                else:
                    py_channel, py_ts, py_seq = PY_MEDIA_HEADER.unpack_from(packet)
                    if (py_channel, py_ts, py_seq) != (channel, timestamp, sequence):
                        errors.append("python MEDIA_HEADER decode differs from fixture metadata")
            except Exception as exc:  # noqa: BLE001 - report as check failure
                errors.append(f"could not import python MEDIA_HEADER: {exc}")
            print(
                f"ws_v1 media packet: {len(packet)} bytes = 13-byte >BdI header + "
                f"{len(payload)}-byte JPEG payload"
            )

    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="write the fixture files")
    parser.add_argument("--check", action="store_true", help="validate the fixture files")
    args = parser.parse_args()
    if not args.write and not args.check:
        parser.print_help()
        return 2

    artifacts = build_artifacts()
    if args.write:
        write_artifacts(artifacts)
    if args.check:
        errors = check_artifacts(artifacts)
        if errors:
            print("\nFIXTURE CHECK FAILED:")
            for error in errors:
                print(f"  - {error}")
            return 1
        print("\nFIXTURE CHECK OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
