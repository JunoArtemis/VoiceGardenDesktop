"""The acoustic engine behind analyze.py, with two interchangeable backends.

- "parselmouth": Praat itself (C++), via parselmouth. The reference.
- "praatfan":    praatfan-gpl, a Rust re-implementation of Praat's algorithms that
                 aims for bit-accurate output against parselmouth. The same Rust
                 code compiles to WebAssembly and to Android, so it is the road to
                 a phone version with the same numbers as the desktop.

analyze.py only talks to `Snd` below, never to either library directly, so the two
can be compared on the same recordings (scripts/engine_parity.py). praatfan-gpl is
the default since v0.12.0: on the 21 reference voices and real takes every stored
number matches parselmouth exactly, except the legacy LTAS tilt (±0.01 dB/kHz).
Set VG_ENGINE=parselmouth to use Praat itself; it is also the automatic fallback
if praatfan-gpl can't be loaded.

Pieces praatfan-gpl doesn't provide (spectrum bins, LTAS, silence detection) are
written here in numpy, following Praat's own algorithms.
"""
from __future__ import annotations

import math
import os
from dataclasses import dataclass

import numpy as np

ENGINE = os.environ.get("VG_ENGINE", "praatfan").strip().lower() or "praatfan"
if ENGINE not in ("parselmouth", "praatfan"):
    raise RuntimeError(f"VG_ENGINE must be 'parselmouth' or 'praatfan', not {ENGINE!r}")

if ENGINE == "praatfan":
    try:
        import praatfan_gpl as _pf
    except ImportError:  # e.g. no wheel for this platform: fall back to Praat itself
        ENGINE = "parselmouth"
if ENGINE == "parselmouth":
    import parselmouth
    from parselmouth.praat import call as _call


def engine_name() -> str:
    if ENGINE == "parselmouth":
        return f"parselmouth {parselmouth.__version__}"
    return f"praatfan-gpl {_pf.__version__}"


def _nan(v) -> float:
    return float("nan") if v is None else float(v)


# ------------------------------------------------------------ shared numpy parts ---
def _fft_power(x: np.ndarray, fs: float) -> tuple[np.ndarray, np.ndarray]:
    """Praat's Sound: To Spectrum (fast): zero-pad to a power of two; bins 0…N/2."""
    n = len(x)
    nfft = 1 << max(0, (n - 1).bit_length())
    spec = np.fft.rfft(x, nfft) / fs  # Praat scales by dx; only ratios matter here
    freqs = np.arange(len(spec)) * fs / nfft
    return freqs, (spec.real ** 2 + spec.imag ** 2)


def _ltas_db(x: np.ndarray, fs: float, bandwidth: float) -> tuple[np.ndarray, np.ndarray]:
    """Praat's Sound: To Ltas: one spectrum of the whole sound, power averaged into
    bands of `bandwidth` Hz, as dB. Returns (band centres, dB)."""
    freqs, power = _fft_power(x, fs)
    nyq = fs / 2
    nbands = int(math.floor(nyq / bandwidth))
    centres, vals = [], []
    for b in range(nbands):
        lo, hi = b * bandwidth, (b + 1) * bandwidth
        m = (freqs >= lo) & (freqs < hi)
        if not m.any():
            continue
        p = float(np.mean(power[m]))
        centres.append(lo + bandwidth / 2)
        vals.append(10 * math.log10(p) if p > 0 else float("nan"))
    return np.array(centres), np.array(vals)


def _parabolic_max(y: np.ndarray) -> float:
    """Praat's Vector_getMaximumAndX with parabolic interpolation."""
    i = int(np.nanargmax(y))
    if 0 < i < len(y) - 1:
        y0, y1, y2 = float(y[i - 1]), float(y[i]), float(y[i + 1])
        dy, d2y = 0.5 * (y2 - y0), 2.0 * y1 - y0 - y2
        if d2y > 0:
            return y1 + 0.5 * dy * dy / d2y
    return float(y[i])


def _silences(times: np.ndarray, db: np.ndarray, thr_db: float, min_silent: float,
              min_sounding: float, xmin: float, xmax: float) -> list[tuple[float, float]]:
    """Praat's Intensity: To TextGrid (silences), step for step: frames below
    (peak - |thr_db|) are silent, a boundary sits at the first frame of each change,
    then sounding stretches shorter than `min_sounding` are cut (absorbed by the
    interval before them), silences merged, short silences cut, sounds merged."""
    if len(db) == 0 or min_silent > xmax - xmin:
        return [(xmin, xmax)] if len(db) else []
    level = _parabolic_max(db) - abs(thr_db)
    silent = bool(db[0] < level)
    iv = [[xmin, None, None]]  # [start, end, is_sounding]
    for i in range(1, len(db)):
        below = bool(db[i] < level)
        if below != silent:
            t = float(times[i])
            iv[-1][1], iv[-1][2] = t, silent is False  # the interval that just ended
            iv.append([t, None, None])
            silent = below
    iv[-1][1], iv[-1][2] = xmax, not silent

    def cut_short(items, sounding, min_dur):
        i = 0
        while i < len(items):
            a, b, lab = items[i]
            if lab == sounding and b - a < min_dur and len(items) > 1:
                if i == 0:
                    items[1][0] = xmin
                else:  # the interval before absorbs it
                    items[i - 1][1] = b
                items.pop(i)
            else:
                i += 1

    def combine(items, sounding):
        out = []
        for it in items:
            if out and it[2] == sounding and out[-1][2] == sounding:
                out[-1][1] = it[1]
            else:
                out.append(it)
        return out

    cut_short(iv, True, min_sounding)
    iv = combine(iv, False)
    cut_short(iv, False, min_silent)
    iv = combine(iv, True)
    return [(a, b) for a, b, lab in iv if lab]


# ------------------------------------------------------------------- formants ---
@dataclass
class Formants:
    _obj: object

    def value(self, n: int, t: float) -> float:
        if ENGINE == "parselmouth":
            return float(self._obj.get_value_at_time(n, t))
        return _nan(self._obj.get_value_at_time(n, t, "hertz", "linear"))

    def bandwidth(self, n: int, t: float) -> float:
        if ENGINE == "parselmouth":
            return float(_call(self._obj, "Get bandwidth at time", n, t, "Hertz", "Linear"))
        return _nan(self._obj.get_bandwidth_at_time(n, t, "hertz", "linear"))


# ---------------------------------------------------------------------- sound ---
class Snd:
    """A mono sound, whichever engine is underneath."""

    def __init__(self, inner):
        self._s = inner

    # construction
    @classmethod
    def load(cls, path: str) -> "Snd":
        if ENGINE == "parselmouth":
            return cls(parselmouth.Sound(str(path)))
        return cls(_pf.Sound.from_file(str(path)))

    @classmethod
    def from_samples(cls, x: np.ndarray, fs: float) -> "Snd":
        x = np.asarray(x, dtype=np.float64)
        if ENGINE == "parselmouth":
            return cls(parselmouth.Sound(x, sampling_frequency=float(fs)))
        return cls(_pf.Sound(x, float(fs)))

    # basics
    @property
    def duration(self) -> float:
        if ENGINE == "parselmouth":
            return float(self._s.get_total_duration())
        return float(self._s.duration)

    @property
    def fs(self) -> float:
        if ENGINE == "parselmouth":
            return float(self._s.sampling_frequency)
        return float(self._s.sample_rate)

    @property
    def samples(self) -> np.ndarray:
        if ENGINE == "parselmouth":
            return np.asarray(self._s.values[0], dtype=np.float64)
        return np.asarray(self._s.samples(), dtype=np.float64).reshape(-1)

    @property
    def xmin(self) -> float:
        if ENGINE == "parselmouth":
            return float(self._s.xmin)
        return float(self._s.start_time)

    def resample(self, fs: float) -> "Snd":
        if ENGINE == "parselmouth":
            return Snd(self._s.convert_to_mono().resample(float(fs)))
        return Snd(self._s.resample(float(fs)))

    def part_hamming(self, t0: float, t1: float) -> "Snd":
        if ENGINE == "parselmouth":
            return Snd(self._s.extract_part(t0, t1, parselmouth.WindowShape.HAMMING, 1.0, False))
        return Snd(self._s.extract_part(t0, t1, "hamming", 1.0, False))

    # analyses
    def pitch_ac(self, step: float, floor: float, ceiling: float) -> tuple[np.ndarray, np.ndarray]:
        """(frame times, F0 in Hz with 0 for unvoiced) — Praat's default AC settings."""
        if ENGINE == "parselmouth":
            p = self._s.to_pitch_ac(time_step=step, pitch_floor=floor, pitch_ceiling=ceiling)
            return np.asarray(p.xs()), np.asarray(p.selected_array["frequency"], dtype=float)
        p = self._s.to_pitch(step, floor, ceiling)
        v = np.asarray(p.values(), dtype=float)
        return np.asarray(p.times(), dtype=float), np.where(np.isnan(v), 0.0, v)

    def intensity(self, min_pitch: float, step: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
        """(frame times, dB) with Praat's default mean subtraction."""
        if ENGINE == "parselmouth":
            it = (self._s.to_intensity(minimum_pitch=min_pitch, time_step=step) if step > 0
                  else self._s.to_intensity(minimum_pitch=min_pitch))  # 0 = Praat's automatic step
            return np.asarray(it.xs()), np.asarray(it.values[0], dtype=float)
        it = self._s.to_intensity(min_pitch, step)
        return np.asarray(it.times(), dtype=float), np.asarray(it.values(), dtype=float).reshape(-1)

    def intensity_stats(self, min_pitch: float) -> tuple[float, float, float]:
        """(mean (energy), minimum, maximum (parabolic)) in dB."""
        if ENGINE == "parselmouth":
            it = _call(self._s, "To Intensity", min_pitch, 0, "yes")
            return (_call(it, "Get mean", 0, 0, "energy"),
                    _call(it, "Get minimum", 0, 0, "Parabolic"),
                    _call(it, "Get maximum", 0, 0, "Parabolic"))
        it = self._s.to_intensity(min_pitch, 0.0)
        return (_nan(it.get_average(0.0, 0.0, "energy")),
                _nan(it.get_minimum(0.0, 0.0, "parabolic")),
                _nan(it.get_maximum(0.0, 0.0, "parabolic")))

    def formants_burg(self, step: float, n: float, ceiling: float, window: float,
                      pre_emphasis: float) -> Formants:
        if ENGINE == "parselmouth":
            return Formants(_call(self._s, "To Formant (burg)", step, n, ceiling, window, pre_emphasis))
        return Formants(self._s.to_formant_burg(step, n, ceiling, window, pre_emphasis))

    def spectrum_power(self) -> tuple[np.ndarray, np.ndarray]:
        """(bin frequencies, power) of one FFT of the whole sound (Praat's 'fast')."""
        if ENGINE == "parselmouth":
            spec = self._s.to_spectrum()
            vals = spec.values
            return np.asarray(spec.xs()), vals[0] ** 2 + vals[1] ** 2
        return _fft_power(self.samples, self.fs)

    def hnr_mean(self, floor: float) -> float:
        """Mean harmonics-to-noise ratio (dB), Praat's cc method."""
        if ENGINE == "parselmouth":
            h = _call(self._s, "To Harmonicity (cc)", 0.01, floor, 0.1, 1.0)
            return _call(h, "Get mean", 0, 0)
        return _nan(self._s.to_harmonicity_cc(0.01, floor, 0.1, 1.0).get_mean(0.0, 0.0))

    def jitter_shimmer(self, floor: float, ceiling: float) -> tuple[float, float]:
        """Local jitter and shimmer (fractions), Praat's default periods."""
        if ENGINE == "parselmouth":
            pp = _call(self._s, "To PointProcess (periodic, cc)", floor, ceiling)
            return (_call(pp, "Get jitter (local)", 0, 0, 0.0001, 0.02, 1.3),
                    _call([self._s, pp], "Get shimmer (local)", 0, 0, 0.0001, 0.02, 1.3, 1.6))
        pp = self._s.to_point_process_periodic_cc(floor, ceiling)
        return (_nan(pp.get_jitter_local(0.0, 0.0, 0.0001, 0.02, 1.3)),
                _nan(pp.get_shimmer_local(self._s, 0.0, 0.0, 0.0001, 0.02, 1.3, 1.6)))

    def ltas_db(self, bandwidth: float, freqs: list[float]) -> list[float]:
        """LTAS (dB) at the given frequencies, linear interpolation."""
        if ENGINE == "parselmouth":
            ltas = _call(self._s, "To Ltas", bandwidth)
            return [_call(ltas, "Get value at frequency", float(f), "Linear") for f in freqs]
        c, v = _ltas_db(self.samples, self.fs, bandwidth)
        return [float(np.interp(f, c, v)) if len(c) else float("nan") for f in freqs]

    def sounding_spans(self, min_pitch: float, thr_db: float = -25.0, min_silent: float = 0.1,
                       min_sounding: float = 0.05) -> list[tuple[float, float]]:
        """The sounding stretches, Praat's Intensity: To TextGrid (silences)."""
        if ENGINE == "parselmouth":
            it = self._s.to_intensity(minimum_pitch=min_pitch)
            grid = _call(it, "To TextGrid (silences)", thr_db, min_silent, min_sounding,
                         "silent", "sounding")
            spans = []
            for i in range(1, int(_call(grid, "Get number of intervals", 1)) + 1):
                if _call(grid, "Get label of interval", 1, i) == "sounding":
                    spans.append((_call(grid, "Get start time of interval", 1, i),
                                  _call(grid, "Get end time of interval", 1, i)))
            return spans
        t, db = self.intensity(min_pitch, 0.0)
        return _silences(t, db, thr_db, min_silent, min_sounding, self.xmin, self.xmin + self.duration)
