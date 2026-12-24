"""T7: protocol-level synthesis of a target-window click/drag/scroll/type sequence.

This is not an OS-level action test (that is the Human Gate P3 script in
desktop/scripts/synthetic-target.py); it verifies the full WS bridge translates
and dispatches the four action kinds, acknowledges them, and confirms a fresh
post-action frame from the fake App.
"""
from __future__ import annotations

import io
import json
from typing import Any

from PIL import Image
from starlette.testclient import TestClient

from skydive_agent.agent.runtime import SkyDiveRuntime
from skydive_agent.api.server import create_app
from skydive_agent.api.skydive_session import MEDIA_HEADER
from skydive_agent.audio.asr import MockASR
from skydive_agent.config import AppConfig, VADConfig
from skydive_agent.context.history_store import HistoryStore
from skydive_agent.llm.client import LLMCallResult


def _jpeg(color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (800, 500), color).save(buf, format="JPEG", quality=60)
    return buf.getvalue()


class SequenceLLM:
    def __init__(self) -> None:
        self.last_usage: dict[str, Any] = {}
        self.last_ttft_ms = 1.0
        self.fast_messages: list[list[dict[str, Any]]] = []

    async def stream_fast_action(self, messages: list[dict[str, Any]]):
        self.fast_messages.append(list(messages))
        if len(self.fast_messages) == 1:
            yield "click 500 500\n"
            yield "drag 100 100 200 200\n"
            yield "scroll 500 500 0 2\n"
            yield 'type "hello"\n'
            yield 'done "finished"\n'
        else:
            yield 'done "finished"\n'

    async def reflect_low_thinking(self, messages: list[dict[str, Any]]) -> LLMCallResult:
        return LLMCallResult(
            content=json.dumps({"task_completed": True, "should_continue": False,
                                "next_action_plan": "", "reason": "done", "confidence": 0.9}),
            elapsed_ms=2.0,
            usage={"prompt_tokens": 100},
        )

    async def aclose(self) -> None:
        return None


def test_synthetic_sequence_click_drag_scroll_type_and_fresh_frame(tmp_path):
    initial = _jpeg((10, 10, 10))
    fresh = _jpeg((240, 230, 60))
    cfg = AppConfig(vad=VADConfig(backend="energy"))
    cfg.context.runs_dir = str(tmp_path)
    cfg.agent.post_action_settle_ms = 0
    cfg.agent.post_action_fresh_timeout_ms = 600
    llm = SequenceLLM()
    rt = SkyDiveRuntime(cfg, llm=llm, asr=MockASR(), history=HistoryStore(tmp_path, session_id="t7-seq"))
    app = create_app(runtime=rt)

    with TestClient(app) as client:
        with client.websocket_connect("/v1/session") as ws:
            ws.send_json({
                "type": "session.create", "id": "c1", "ts": 0.0,
                "data": {
                    "client": "Skydive-Agent.app/0.3",
                    "displays": [{"id": 1, "width_pt": 1470, "height_pt": 956, "scale": 2.0, "origin": [0, 0]}],
                    "modes": ["drive", "dry-run"], "mode": "drive", "drive_consent": True,
                    "capabilities": ["fresh_frame"],
                },
            })
            assert ws.receive_json()["type"] == "session.created"
            assert ws.receive_json()["type"] == "computer.label.updated"
            ws.send_bytes(MEDIA_HEADER.pack(1, 0.1, 1) + initial)
            ws.send_json({"type": "input.text.append", "id": "t1", "ts": 0.2,
                          "data": {"text": "click drag scroll type"}})

            seen_lines: list[str] = []
            fresh_requests = 0
            confirmed_ok = False
            done = False
            seq = 1
            for _ in range(200):
                ev = ws.receive_json()
                etype = ev["type"]
                if etype == "computer.commands":
                    for c in ev["data"]["cmds"]:
                        seen_lines.append(c["line"])
                        ws.send_json({
                            "type": "computer.command.results", "id": "ack_" + c["cmd_id"], "ts": 0.3,
                            "data": {"results": [{"cmd_id": c["cmd_id"], "ok": True, "at": 0.3}]},
                        })
                elif etype == "media.frame.request":
                    fresh_requests += 1
                    seq += 1
                    req_id = ev["data"]["request_id"]
                    ws.send_bytes(MEDIA_HEADER.pack(1, 0.4, seq) + fresh)
                    ws.send_json({"type": "media.frame.result", "id": "fr_" + req_id, "ts": 0.41,
                                  "data": {"request_id": req_id, "ok": True, "seq": seq, "display": 1}})
                elif etype == "frame.confirmed":
                    if ev["data"].get("ok") is True:
                        confirmed_ok = True
                elif etype == "task.updated" and ev["data"].get("state") in ("done", "stopped"):
                    done = True
                    break

            assert done is True
            verbs = [line.split()[0] for line in seen_lines]
            assert verbs[:4] == ["click", "drag", "scroll", "type"]
            click_line = next(l for l in seen_lines if l.startswith("click "))
            drag_line = next(l for l in seen_lines if l.startswith("drag "))
            scroll_line = next(l for l in seen_lines if l.startswith("scroll "))
            assert len(click_line.split()) == 3
            assert drag_line == "drag 100 100 200 200"
            assert scroll_line.endswith(" 0 2")
            assert 'type "hello"' in seen_lines
            assert fresh_requests >= 1
            assert confirmed_ok is True
