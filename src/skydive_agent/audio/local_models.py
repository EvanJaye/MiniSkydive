"""Pinned model snapshots shared by the local speech backends."""
import re
from collections.abc import Iterator
from functools import lru_cache
from pathlib import Path
from typing import Any


def snapshot(repo: str, revision: str, patterns: list[str]) -> Path:
    root = Path.home() / ".cache" / "miniskydive" / repo / revision
    ready = root / ".ready"
    if not ready.exists():
        from huggingface_hub import snapshot_download

        snapshot_download(repo, revision=revision, local_dir=root, allow_patterns=patterns, token=False)
        ready.touch()
    return root


@lru_cache(maxsize=1)
def load_tts(model: str):
    if model == "kokoro":
        import sherpa_onnx as s

        root = snapshot("csukuangfj/kokoro-multi-lang-v1_0",
                        "f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b",
                        ["model.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt",
                         "lexicon-zh.txt", "*.fst"])
        kokoro = s.OfflineTtsKokoroModelConfig(
            model=str(root / "model.onnx"), voices=str(root / "voices.bin"),
            tokens=str(root / "tokens.txt"),
            lexicon=f"{root}/lexicon-us-en.txt,{root}/lexicon-zh.txt",
        )
        config = s.OfflineTtsConfig(
            model=s.OfflineTtsModelConfig(kokoro=kokoro, num_threads=4),
            rule_fsts=",".join(str(root / f"{name}-zh.fst") for name in ("phone", "date", "number")),
        )
        if not config.validate():
            raise ValueError("Invalid Kokoro model files")
        return s.OfflineTts(config)

    from mlx_audio.tts.utils import load_model

    root = snapshot("mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-8bit",
                    "049ef77fe8816b536193c0c25f9a214d17921282",
                    ["*.json", "*.txt", "*.safetensors"])
    return load_model(root)


def speech_segments(text: str, final: bool = False) -> Iterator[str]:
    """Keep an unfinished tail, including a possible decimal, URL or filename."""
    start = 0
    for match in re.finditer(r"[。？！!?；;，、\n]+|[.,](?=\s)", text):
        end = match.end()
        if end - start < 3 and match[0] in ("，", ",", "、"):
            continue
        if text[start:end].strip():
            yield text[start:end]
            start = end
    while len(text) - start > 64:
        end = text.rfind(" ", start + 24, start + 64)
        if end < 0:
            # Avoid splitting a run of ASCII characters (e.g. a URL).
            end = start + 64
            while end < len(text) and text[end - 1].isascii() and text[end].isascii() and not text[end].isspace():
                end += 1
            if end == len(text) and not final:
                return
        yield text[start:end]
        start = end
    if final and text[start:].strip():
        yield text[start:]


QWEN_VOICES = ("Vivian", "Serena", "Uncle_Fu", "Ryan", "Aiden", "Ono_Anna", "Sohee", "Eric", "Dylan")


def speech_pcm(engine: Any, model: str, text: str, voice: str) -> Iterator[bytes]:
    """Mono PCM16 at 24 kHz. Each next() is a cancellation boundary."""
    import numpy as np

    if model == "kokoro":
        chunks = (engine.generate(text, sid=int(voice)),)
    else:
        chunks = engine.generate(text=text, voice=voice, stream=True, streaming_interval=0.16)
    for chunk in chunks:
        if chunk.sample_rate != 24000:
            raise ValueError("Expected 24 kHz speech")
        samples = np.asarray(chunk.samples if model == "kokoro" else chunk.audio)
        pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
        if pcm:
            yield pcm
