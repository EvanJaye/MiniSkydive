import asyncio
import json
from unittest.mock import AsyncMock

import numpy as np
import pytest

from skydive_agent.agent.runtime import SkyDiveRuntime
from skydive_agent.api import skydive_session, wake
from skydive_agent.audio.kws import DEFAULT_WORD, keyword_line
from skydive_agent.api.skydive_session import MEDIA_HEADER, SkydiveAppSession
from skydive_agent.audio.asr import MockASR
from skydive_agent.config import AppConfig, VADConfig


class Detector:
    def __init__(self, threshold, word):
        if not word:
            raise ValueError("empty word")
        self.word = word
        self.trigger = False

    def reset(self):
        self.trigger = False

    def feed(self, pcm):
        return self.trigger


def test_wake_session(tmp_path, monkeypatch):
    monkeypatch.setattr(wake, "WakeDetector", Detector)
    monkeypatch.setattr(skydive_session, "WakeDetector", Detector)

    async def run():
        cfg = AppConfig(vad=VADConfig(backend="energy"))
        cfg.context.runs_dir = str(tmp_path)
        asr = MockASR("帮我打开邮箱")
        base = SkyDiveRuntime(cfg, asr=asr)
        session = SkydiveAppSession(AsyncMock(), base)
        session.runtime.submit_text = AsyncMock()
        session.runtime.stop_current = AsyncMock()

        async def send(kind, **data):
            await session.handle_json(json.dumps({"type": kind, "data": data}))

        speech = (np.sin(np.arange(12000) * 0.1) * 12000).astype("<i2").tobytes()
        async def audio(pcm):
            for pos in range(0, len(pcm), 2400):
                await session.handle_binary(MEDIA_HEADER.pack(2, 0, 1) + pcm[pos:pos+2400])

        await send("wake.start")
        w = session.wake
        await w.job
        assert not session.live_on and w.state == "waiting"
        assert w.detector.word == DEFAULT_WORD
        await send("wake.update", word="你好小飞")
        assert w.word == w.detector.word == "你好小飞"
        await send("wake.update", word="")
        assert w.word == w.detector.word == "你好小飞"
        await audio(speech + bytes(60000))
        assert not session._ptt_audio and not asr.calls
        w.detector.trigger = True
        await audio(speech)
        assert w.state == "prompt" and not session.runtime._resume_event.is_set()
        await send("wake.update", word="小爱同学")
        assert w.word == "你好小飞"
        await send("wake.ready", token="stale")
        await audio(speech + bytes(60000))
        assert w.state == "prompt" and not asr.calls
        await send("wake.ready", token=w.prompt)
        await audio(speech + bytes(24000) + speech)
        assert w.state == "listening" and not asr.calls
        await audio(bytes(60000))
        await w.job
        session.runtime.submit_text.assert_awaited_once_with(asr.text, source="voice", wait=False)
        assert w.state == "waiting" and asr.calls == 1
        await audio(speech + bytes(60000))
        assert asr.calls == 1
        events = [json.loads(call.args[0]) for call in session.ws.send_text.call_args_list]
        assert [e["data"]["text"] for e in events if e["type"] == "wake.prompt"] == ["我在"]
        assert [e["data"]["text"] for e in events if e["type"] == "say"] == ["好的，我这就为你打开邮箱。"]

        w.detector.trigger = True
        await audio(speech)
        await send("wake.ready", token=w.prompt)
        w.timeout(0)
        await asyncio.sleep(0.01)
        assert w.state == "waiting" and session.runtime._resume_event.is_set()
        session.runtime.stop_current.assert_not_called()
        for text in ["嗯", "停止"]:
            w.detector.trigger = True
            await audio(speech)
            await send("wake.ready", token=w.prompt)
            asr.text = text
            await audio(speech + bytes(60000))
            await w.job
        session.runtime.stop_current.assert_awaited_once_with(reason="voice_stop")
        session.runtime.submit_text.assert_awaited_once()
        w.detector.trigger = True
        await audio(speech)
        await send("live.start")
        assert session.wake is None and session.live_on and session.runtime._resume_event.is_set()
        await send("wake.ready", token="stale")
        await send("live.stop")
        assert not session.live_on and session.wake is None
        await send("wake.start", word="你好小飞")
        await session.wake.job
        assert session.wake.detector.word == "你好小飞"
        await send("live.stop")
        await session.runtime.aclose()
        await base.aclose()

    asyncio.run(run())


def test_wake_load_fails_closed(tmp_path, monkeypatch):
    def fail(threshold, word):
        raise OSError("missing weights")

    monkeypatch.setattr(wake, "WakeDetector", fail)

    async def run():
        cfg = AppConfig(vad=VADConfig(backend="energy"))
        cfg.context.runs_dir = str(tmp_path)
        base = SkyDiveRuntime(cfg, asr=MockASR())
        session = SkydiveAppSession(AsyncMock(), base)
        await session.handle_json('{"type":"wake.start","data":{}}')
        await session.wake.job
        assert session.wake is None and not session.live_on
        events = [json.loads(c.args[0]) for c in session.ws.send_text.call_args_list]
        assert events[-2]["data"]["on"] is False
        assert events[-1]["data"]["code"] == "wake"
        assert "missing weights" in events[-1]["data"]["message"]
        await session.runtime.aclose()
        await base.aclose()

    asyncio.run(run())


def test_chinese_keyword_encoding(tmp_path):
    tokens = tmp_path / "tokens.txt"
    tokens.write_text("n\nǐ\nh\nǎo\nj\niǎ\nw\néi\ns\nī\nx\niǎo\nf\nēi\n")
    assert keyword_line(DEFAULT_WORD, tokens) == "n ǐ h ǎo j iǎ w éi s ī @你好贾维斯\n"
    assert keyword_line("你好小飞", tokens) == "n ǐ h ǎo x iǎo f ēi @你好小飞\n"
    for word in ("", "你", "你好" * 7, "你好 小飞", "小飞\n@abc", "你好Jarvis", "小爱"):
        with pytest.raises(ValueError):
            keyword_line(word, tokens)
