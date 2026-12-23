from types import SimpleNamespace

import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from skydive_agent.api.server import create_app
from skydive_agent.audio import local_models
from skydive_agent.config import AppConfig


@pytest.fixture
def client():
    cfg = AppConfig()
    cfg.asr.mode = "mock"
    with TestClient(create_app(cfg)) as client:
        yield client


@pytest.mark.parametrize("model", ["kokoro", "qwen3-tts"])
def test_audio_arrives_before_text_finishes(client, monkeypatch, model):
    seen = []

    def generate(text, **kwargs):
        seen.append(text)
        if model == "kokoro":
            assert kwargs == {"sid": 47}
            return SimpleNamespace(samples=[0.25, -0.25], sample_rate=24000)
        assert kwargs == {"voice": "Vivian", "stream": True, "streaming_interval": 0.16}
        return [SimpleNamespace(audio=[x], sample_rate=24000) for x in (0.25, -0.25)]

    monkeypatch.setattr(local_models, "load_tts", lambda name: SimpleNamespace(generate=generate))
    with client.websocket_connect(f"/v1/local-speech?model={model}") as ws:
        for text in ("你好。", "请打开"):
            ws.send_json({"type": "append", "text": text})
        assert len(ws.receive_bytes()) == (4 if model == "kokoro" else 2)
        if model != "kokoro":
            assert len(ws.receive_bytes()) == 2
        assert seen == ["你好。"]
        ws.send_json({"type": "finish", "text": "浏览器"})
        assert ws.receive_bytes()
        if model != "kokoro":
            assert ws.receive_bytes()
        assert ws.receive_json() == {"type": "done"}
        assert seen == ["你好。", "请打开浏览器"]


def test_cancel_discards_queued_clauses(client, monkeypatch):
    seen = []

    def generate(text, sid):
        seen.append(text)
        return SimpleNamespace(samples=[0.5], sample_rate=24000)

    monkeypatch.setattr(local_models, "load_tts", lambda name: SimpleNamespace(generate=generate))
    with client.websocket_connect("/v1/local-speech?model=kokoro") as ws:
        ws.send_json({"type": "append", "text": "你好。还没有说完"})
        assert ws.receive_bytes()
        ws.send_json({"type": "cancel"})
        assert ws.receive()["type"] == "websocket.close"
        assert seen == ["你好。"]


def test_local_only(client):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/v1/local-speech?model=kokoro", headers={"origin": "https://example.com"}):
            pass


def test_segments_keep_decimals_and_filenames():
    assert list(local_models.speech_segments("好的，打开 test.py。版本为 3.14")) == ["好的，", "打开 test.py。"]


def test_cancel_during_generation_drops_late_audio(client, monkeypatch):
    from threading import Event

    started, release, closed = Event(), Event(), Event()
    seen = []

    def stream(engine, model, text, voice):
        seen.append(text)
        try:
            yield b"\x01\x00"
            started.set()
            release.wait(2)
            yield b"\x02\x00"
        finally:
            closed.set()

    monkeypatch.setattr(local_models, "load_tts", lambda _: None)
    monkeypatch.setattr(local_models, "speech_pcm", stream)
    with client.websocket_connect("/v1/local-speech?model=qwen3-tts") as ws:
        ws.send_json({"type": "finish", "text": "第一句。第二句。"})
        assert ws.receive_bytes() == b"\x01\x00"
        assert started.wait(2)
        ws.send_json({"type": "cancel"})
        # Acknowledge the reader consuming cancel before releasing the blocked worker.
        assert not closed.wait(0.05)
        release.set()
        assert ws.receive()["type"] == "websocket.close"
        assert closed.wait(2)
        assert seen == ["第一句。"]


@pytest.mark.parametrize(("model", "voice", "expected"), [
    ("kokoro", "50", {"sid": 50}),
    ("qwen3-tts", "Serena", {"voice": "Serena", "stream": True, "streaming_interval": 0.16}),
])
def test_selected_voice(client, monkeypatch, model, voice, expected):
    calls = []

    def generate(text, **kwargs):
        calls.append(kwargs)
        part = SimpleNamespace(samples=[0.5], audio=[0.5], sample_rate=24000)
        return part if model == "kokoro" else [part]

    monkeypatch.setattr(local_models, "load_tts", lambda _: SimpleNamespace(generate=generate))
    with client.websocket_connect(f"/v1/local-speech?model={model}&voice={voice}") as ws:
        ws.send_json({"type": "finish", "text": "你好。再见。"})
        assert ws.receive_bytes() and ws.receive_bytes()
        assert ws.receive_json() == {"type": "done"}
    assert calls == [expected, expected]


@pytest.mark.parametrize("model", ["kokoro", "qwen3-tts"])
def test_invalid_voice(client, model):
    with client.websocket_connect(f"/v1/local-speech?model={model}&voice=99") as ws:
        ws.send_json({"type": "finish", "text": "你好"})
        assert ws.receive().get("code") == 1008
