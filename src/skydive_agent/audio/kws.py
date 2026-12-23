"""Local Zipformer keyword spotting for the desktop wake mode."""
import hashlib
from io import BytesIO
from pathlib import Path
import re
import tarfile
import tempfile
import time
import urllib.request

import numpy as np

from ..config import VADConfig

MODEL = "sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20"
ARCHIVE_SHA256 = "68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6"
SUFFIX = "epoch-13-avg-2-chunk-8-left-64"
FILES = {
    "tokens": "tokens.txt",
    "encoder": f"encoder-{SUFFIX}.int8.onnx",
    "decoder": f"decoder-{SUFFIX}.onnx",
    "joiner": f"joiner-{SUFFIX}.int8.onnx",
}


def model_files(model: str):
    if model == "int8":
        return FILES
    if model == "fp32":
        return {key: name.replace(".int8.", ".") for key, name in FILES.items()}
    raise ValueError("不支持的唤醒模型")


def model_dir(model: str = "int8") -> Path:
    files = model_files(model)
    cache = Path.home() / ".cache" / "miniskydive" / MODEL
    for root in (Path.cwd() / "models", *(p / "models" for p in Path(__file__).resolve().parents), cache.parent):
        if all((root / MODEL / name).is_file() for name in files.values()):
            return root / MODEL

    cache.mkdir(parents=True, exist_ok=True)
    url = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/{MODEL}.tar.bz2"
    with urllib.request.urlopen(url, timeout=30) as response:
        archive = response.read()
    if hashlib.sha256(archive).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Zipformer KWS archive checksum mismatch")
    with tarfile.open(fileobj=BytesIO(archive), mode="r:bz2") as tar:
        for name in files.values():
            with tar.extractfile(f"{MODEL}/{name}") as src, tempfile.NamedTemporaryFile(dir=cache, delete=False) as tmp:
                tmp.write(src.read())
            Path(tmp.name).replace(cache / name)
    return cache


DEFAULT_WORD = "你好贾维斯"


def keyword_line(word: str, tokens: Path) -> str:
    from pypinyin import Style, lazy_pinyin
    from pypinyin.contrib.tone_convert import to_finals_tone, to_initials

    if not isinstance(word, str) or not re.fullmatch(r"[\u4e00-\u9fff]{2,12}", word):
        raise ValueError("请输入 2～12 个汉字，不含空格或标点。")
    vocabulary = {line.split()[0] for line in tokens.read_text().splitlines() if line.strip()}
    phones = []
    for syllable in lazy_pinyin(word, style=Style.TONE):
        initial = to_initials(syllable, strict=False)
        final = to_finals_tone(syllable, strict=False)
        if not final or final not in vocabulary or (initial and initial not in vocabulary):
            raise ValueError("模型不支持此读音，请换用常见汉字。")
        if initial:
            phones.append(initial)
        phones.append(final)
    return " ".join(phones) + f" @{word}\n"


class WakeDetector:
    def __init__(self, cfg: VADConfig, word: str, model: str):
        import sherpa_onnx

        started = time.monotonic()
        files = model_files(model)
        root = model_dir(model)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8") as keywords:
            keywords.write(keyword_line(word, root / files["tokens"]))
            keywords.flush()
            self.spotter = sherpa_onnx.KeywordSpotter(
                **{key: str(root / name) for key, name in files.items()},
                keywords_file=keywords.name, keywords_threshold=cfg.kws_threshold, num_threads=1,
                keywords_score=cfg.kws_score, max_active_paths=cfg.kws_max_active_paths,
                num_trailing_blanks=cfg.kws_num_trailing_blanks,
            )
        self.reset()
        print(f"[KWS] loaded model={model} load_ms={(time.monotonic() - started) * 1000:.0f} "
              f"threshold={cfg.kws_threshold} score={cfg.kws_score} paths={cfg.kws_max_active_paths} "
              f"blanks={cfg.kws_num_trailing_blanks}", flush=True)

    def reset(self):
        self.stream = self.spotter.create_stream()

    def feed(self, pcm: bytes) -> bool:
        self.stream.accept_waveform(16000, np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768)
        while self.spotter.is_ready(self.stream):
            self.spotter.decode_stream(self.stream)
            if self.spotter.get_result(self.stream):
                return True
        return False
