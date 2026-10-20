"""Optional on-device speech-to-text for the Conversation tab.

Engine: sherpa-onnx (ONNX Runtime; small wheels for macOS and Windows, no
PyTorch). Model: NVIDIA Parakeet TDT 0.6B v2, int8 (English), the sherpa-onnx
export of NVIDIA's model (CC-BY-4.0). It's downloaded on first use (~480 MB) into
the models folder beside the data folder — never into the data folder itself, so
exports and backups stay small. Audio never leaves the computer.

Transcribing a 60 s answer takes ~10 s on a 2-core VM and a few seconds on a
recent laptop. Turn-based conversation doesn't need streaming: each answer is
transcribed when you finish it.
"""

from __future__ import annotations

import os
import shutil
import ssl
import tarfile
import threading
import time
import urllib.request
from pathlib import Path

import numpy as np

MODEL = {
    "id": "parakeet-tdt-0.6b-v2-int8",
    "name": "NVIDIA Parakeet TDT 0.6B v2 (English)",
    "dir": "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
    "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2",
    "bytes": 482468385,
    "files": ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"),
    "license": "CC-BY-4.0 (NVIDIA)",
}
SAMPLE_RATE = 16000
MAX_CHUNK_S = 45.0  # long answers are split at quiet points into pieces this long


def engine_error() -> str | None:
    """Why the speech engine can't load (None when it can)."""
    try:
        import sherpa_onnx  # noqa: F401

        return None
    except Exception as exc:  # noqa: BLE001 - ImportError or a native-library load failure
        return f"{type(exc).__name__}: {exc}"


def engine_available() -> bool:
    return engine_error() is None


def _ssl_context() -> ssl.SSLContext:
    """Trust the bundled CA list (the packaged app's Python can't always find the
    operating system's, notably on macOS) plus the system's and any configured
    SSL_CERT_FILE / REQUESTS_CA_BUNDLE (e.g. a company proxy's certificate)."""
    ctx = ssl.create_default_context()
    try:
        import certifi

        ctx.load_verify_locations(cafile=certifi.where())
    except (ImportError, OSError):
        pass
    for env in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"):
        path = os.environ.get(env)
        if path and os.path.isfile(path):
            try:
                ctx.load_verify_locations(cafile=path)
            except (OSError, ssl.SSLError):
                pass
    return ctx


class SpeechToText:
    def __init__(self, models_dir: Path):
        self.root = models_dir
        self.model_dir = models_dir / MODEL["dir"]
        self._rec = None
        self._rec_lock = threading.Lock()
        self.state = {"downloading": False, "done": 0, "total": MODEL["bytes"], "error": None, "phase": None}

    # --------------------------------------------------------------- status ---
    def installed(self) -> bool:
        return all((self.model_dir / f).is_file() for f in MODEL["files"])

    def status(self) -> dict:
        return {
            "engine": engine_available(),
            "engine_error": engine_error(),
            "installed": self.installed(),
            "model": MODEL["name"],
            "license": MODEL["license"],
            "download_mb": round(MODEL["bytes"] / 1e6),
            "folder": str(self.root),
            **self.state,
        }

    # ------------------------------------------------------------- install ---
    def install_async(self) -> None:
        if self.state["downloading"] or self.installed():
            return
        self.state.update(downloading=True, done=0, error=None, phase="downloading")
        threading.Thread(target=self._install, name="stt-download", daemon=True).start()

    def _install(self) -> None:
        part = self.root / (MODEL["dir"] + ".tar.bz2.part")
        try:
            self.root.mkdir(parents=True, exist_ok=True)
            self._download(part)
            self.state["phase"] = "unpacking"
            tmp = self.root / (MODEL["dir"] + ".unpacking")
            shutil.rmtree(tmp, ignore_errors=True)
            tmp.mkdir()
            with tarfile.open(part, "r:bz2") as tf:
                tf.extractall(tmp, filter="data")  # refuses absolute paths / links outside
            inner = tmp / MODEL["dir"]
            if not all((inner / f).is_file() for f in MODEL["files"]):
                raise RuntimeError("the download didn't contain the expected model files")
            shutil.rmtree(self.model_dir, ignore_errors=True)
            inner.replace(self.model_dir)
            shutil.rmtree(tmp, ignore_errors=True)
            shutil.rmtree(self.model_dir / "test_wavs", ignore_errors=True)
            part.unlink(missing_ok=True)
            self.state.update(phase="ready")
        except Exception as exc:  # noqa: BLE001 - surfaced in the UI; the .part file allows resuming
            self.state.update(error=f"Couldn't install the speech model: {exc}", phase=None)
        finally:
            self.state["downloading"] = False

    def _download(self, part: Path) -> None:
        total = MODEL["bytes"]
        last: Exception | None = None
        for attempt in range(8):  # resume after dropped connections
            have = part.stat().st_size if part.exists() else 0
            self.state["done"] = have
            if have >= total:
                break
            req = urllib.request.Request(MODEL["url"], headers={"Range": f"bytes={have}-",
                                                                "User-Agent": "VoiceGarden"})
            try:
                with urllib.request.urlopen(req, timeout=60, context=_ssl_context()) as r:
                    mode = "ab" if r.status == 206 else "wb"
                    if mode == "wb":
                        self.state["done"] = 0
                    with part.open(mode) as fh:
                        while chunk := r.read(1 << 20):
                            fh.write(chunk)
                            self.state["done"] += len(chunk)
            except OSError as exc:
                last = exc
                time.sleep(min(2 ** attempt, 20))
        if not part.exists() or part.stat().st_size != total:
            why = f" ({last})" if last else ""
            raise RuntimeError(f"the download was incomplete{why} — check your connection and try again")

    def remove(self) -> None:
        with self._rec_lock:
            self._rec = None
        shutil.rmtree(self.model_dir, ignore_errors=True)
        (self.root / (MODEL["dir"] + ".tar.bz2.part")).unlink(missing_ok=True)
        self.state.update(phase=None, error=None, done=0)

    # ---------------------------------------------------------- transcribe ---
    def _recognizer(self):
        with self._rec_lock:
            if self._rec is None:
                import sherpa_onnx

                d = self.model_dir
                self._rec = sherpa_onnx.OfflineRecognizer.from_transducer(
                    encoder=str(d / "encoder.int8.onnx"), decoder=str(d / "decoder.int8.onnx"),
                    joiner=str(d / "joiner.int8.onnx"), tokens=str(d / "tokens.txt"),
                    model_type="nemo_transducer", num_threads=max(1, min(8, (os.cpu_count() or 2) - 1)),
                )
            return self._rec

    @staticmethod
    def _chunks(x: np.ndarray) -> list[np.ndarray]:
        """Split long audio at the quietest 0.2 s near each MAX_CHUNK_S boundary."""
        n = len(x)
        step = int(MAX_CHUNK_S * SAMPLE_RATE)
        if n <= step:
            return [x]
        out, start = [], 0
        win = int(0.2 * SAMPLE_RATE)
        while n - start > step:
            lo, hi = start + int(step * 0.7), start + step
            seg = x[lo:hi]
            energy = np.convolve(seg ** 2, np.ones(win) / win, mode="valid")
            cut = lo + int(np.argmin(energy)) + win // 2
            out.append(x[start:cut])
            start = cut
        out.append(x[start:])
        return out

    def transcribe(self, sound) -> str:
        """`sound`: a parselmouth.Sound. Returns the text (empty if nothing was said)."""
        if not self.installed():
            raise RuntimeError("The speech model isn't installed yet")
        x = sound.convert_to_mono().resample(SAMPLE_RATE).values[0].astype(np.float32)
        rec = self._recognizer()
        texts = []
        for piece in self._chunks(x):
            st = rec.create_stream()
            st.accept_waveform(SAMPLE_RATE, piece)
            rec.decode_stream(st)
            if st.result.text.strip():
                texts.append(st.result.text.strip())
        return " ".join(texts)
