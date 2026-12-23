"""One explicit wake authorizes one final utterance, never partial actions."""
from __future__ import annotations

import asyncio
from dataclasses import replace
from typing import TYPE_CHECKING
import time
import uuid

from ..audio.kws import WakeDetector
from ..audio.vad import make_vad

if TYPE_CHECKING:
    from .skydive_session import SkydiveAppSession


class WakeSession:
    def __init__(self, session: SkydiveAppSession, word: str, model: str = "int8"):
        self.model = model
        self.word = word
        self.session = session
        self.detector = None
        self.vad = None
        self.state = "loading"
        self.prompt = None
        self.replied = False
        self.job = None
        self.timer = None
        self.feedback = None

    def start_feedback(self):
        async def show_thinking():
            await asyncio.sleep(1.5)
            if self.session.wake is self and self.state == "waiting":
                await self.session.set_label("Working", detail="Thinking")

        self.stop_feedback()
        self.feedback = asyncio.create_task(show_thinking())

    def stop_feedback(self):
        if self.feedback:
            self.feedback.cancel()
            self.feedback = None

    async def load(self):
        try:
            cfg = self.session.runtime.cfg.vad
            self.detector = await asyncio.to_thread(WakeDetector, cfg, self.word, self.model)
            self.vad = make_vad(replace(cfg, sample_rate=16000, hangover_ms=max(1000, cfg.hangover_ms),
                                        streaming_partial=False))
            await self.standby()
            await self.session.emit("live.state", on=True, provider="zipformer")
        except Exception as exc:
            self.session.wake = None
            await self.session.emit("live.state", on=False)
            await self.session.emit("error", code="wake", message=f"唤醒模型加载失败：{exc}")

    def cancel(self):
        if self.timer:
            self.timer.cancel()
        if self.job and self.job is not asyncio.current_task():
            self.job.cancel()
        self.session.runtime.set_soft_pause(False)
        self.prompt = None

    async def standby(self):
        self.cancel()
        self.detector.reset()
        self.vad.reset()
        self.state = "waiting"
        await self.session.emit("live.activity", who="user", active=False)
        await self.session.set_label("Working" if not self.session.runtime.is_idle else "Wake")

    def timeout(self, seconds):
        if self.timer:
            self.timer.cancel()

        def expire():
            if self.session.wake is self:
                self.state = "expired"
                self.job = asyncio.create_task(self.standby())

        self.timer = asyncio.get_running_loop().call_later(seconds, expire)

    async def heard_prompt(self, token):
        if self.state != "prompt" or token != self.prompt:
            return
        print(f"[KWS] ready hit_to_ready_ms={(time.monotonic() - self.hit_at) * 1000:.0f}", flush=True)
        self.state = "listening"
        self.timeout(6)
        await self.session.set_label("Listening")

    async def feed(self, pcm):
        if self.state == "waiting" and self.detector.feed(pcm):
            self.stop_feedback()
            self.hit_at = time.monotonic()
            print(f"[KWS] hit model={self.model} timestamp={time.time():.3f}", flush=True)
            self.state = "prompt"
            self.session.runtime.set_soft_pause(True, timeout=None)
            self.prompt = uuid.uuid4().hex
            self.timeout(8)
            await self.session.emit("wake.prompt", text="我在", token=self.prompt)
        elif self.state == "listening":
            for ev in self.vad.feed(pcm):
                if ev.kind == "speech_start":
                    self.timeout(60)
                    await self.session.emit("live.activity", who="user", active=True)
                elif ev.kind == "speech_end":
                    self.timer.cancel()
                    self.state = "processing"
                    self.job = asyncio.create_task(self.transcribe(ev.pcm))
                    break

    async def transcribe(self, pcm):
        try:
            await self.session.emit("live.activity", who="user", active=False)
            async with asyncio.timeout(30):
                result = await self.session.runtime.asr.transcribe(pcm, 16000)
            await self.session.accept_wake_command(result.text.strip())
        except Exception as exc:
            await self.session.emit("error", code="wake", message=f"语音指令处理失败：{exc}")
        finally:
            if self.session.wake is self and self.job is asyncio.current_task():
                await self.standby()
