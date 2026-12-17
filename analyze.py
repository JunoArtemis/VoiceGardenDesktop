"""Voice training analyzer 🌸

Analyzes a recording with Praat (via parselmouth) and adds it to the dashboard.

Two layers of analysis run on every recording:
  1. Standard summary metrics (pitch, formants, voice quality, intensity) →
     appended to recordings.json for the permanent dashboard cards.
  2. Detailed register & phrasing analysis (frame-level F0 contour, register
     stability, silence-based phrase segmentation, per-phrase boundary
     behavior) → written to dashboard-react/public/analysis/<id>.json for the
     permanent "Register & phrasing" visualizer, plus a few headline numbers
     folded into the recording entry.

Usage:
    uv run analyze.py "/path/to/recording.mp3" --label "trying to be louder"
    uv run analyze.py "clip.wav" --label "pitch + bright resonance" --note "felt strained"
    uv run analyze.py "clip.wav" --label "..." --register-floor 130

recordings.json (repo root) is the source of truth. The React app in
dashboard-react/ reads everything from its public/ dir at runtime.
"""

from __future__ import annotations

import argparse
import itertools
import json
import math
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

import numpy as np
import parselmouth
from parselmouth.praat import call


def utf8_stdio() -> None:
    """Make print() safe for emoji everywhere. On Windows, output going to a
    pipe (the desktop app, CI, PowerShell redirects) defaults to cp1252, which
    can't encode 🌸 and would crash the program."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):  # None / not a text stream
            pass


ROOT = Path(__file__).resolve().parent

# Where data lives.
#   * Default (repo / CLI / `npm run dev`): recordings.json at the repo root is
#     the source of truth, mirrored into dashboard-react/public/ where Vite serves
#     it alongside public/audio + public/analysis.
#   * VOICE_GARDEN_DATA=<dir> (the desktop app / server): everything lives in that
#     one writable folder (recordings.json, audio/, analysis/, targets…) and the
#     server serves it at the same URLs the dashboard already fetches.
_DATA_ENV = os.environ.get("VOICE_GARDEN_DATA")
if _DATA_ENV:
    APP_PUBLIC = Path(_DATA_ENV).expanduser()
    RECORDINGS_JSON = APP_PUBLIC / "recordings.json"
else:
    APP_PUBLIC = ROOT / "dashboard-react" / "public"
    RECORDINGS_JSON = ROOT / "recordings.json"  # source of truth
PUBLIC_RECORDINGS_JSON = APP_PUBLIC / "recordings.json"
AUDIO_DIR = APP_PUBLIC / "audio"
ANALYSIS_DIR = APP_PUBLIC / "analysis"

# Formats the dashboard can play back as-is. Anything else (aiff, caf, wma, amr,
# video containers…) is still analyzable via ffmpeg, but gets an .mp3 playback copy.
PLAYABLE_EXTS = {".mp3", ".wav", ".m4a", ".mp4", ".aac", ".ogg", ".oga", ".opus", ".webm", ".flac"}

# Pitch search range (Hz). Wide enough for a feminizing voice without octave errors.
PITCH_FLOOR = 75.0
PITCH_CEILING = 500.0
# Formant ceiling: 5500 Hz is the standard reference for a feminine vocal tract.
FORMANT_CEILING = 5500.0
# Default register floor (Hz): below this, the voice has "crashed" out of the
# trained register back toward chest/male pitch. 165 Hz is roughly where voices
# start to read feminine; the app lets you move it (it used to be 130, which a
# trained voice stays above almost all the time, so it stopped telling you much).
DEFAULT_REGISTER_FLOOR = 165.0
# Semitone reference (Hz). Only matters for absolute st values; variation (SD)
# is reference-independent. 100 Hz matches Praat's "semitones re 100 Hz".
SEMITONE_REF = 100.0


def clean(value: float | None) -> float | None:
    """Round and convert NaN/inf to None so it serializes cleanly to JSON."""
    if value is None:
        return None
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    return round(float(value), 2)


def hz_to_st(hz: float, ref: float = SEMITONE_REF) -> float:
    """Convert a frequency to semitones — the perceptual scale for pitch."""
    return 12.0 * math.log2(hz / ref)


def sd(values: list[float]) -> float | None:
    """Sample standard deviation, or None if too few values."""
    return statistics.stdev(values) if len(values) >= 2 else None


def ffmpeg_exe() -> str:
    """Locate ffmpeg: $VOICE_GARDEN_FFMPEG, then the system one, then the copy
    bundled with the `imageio-ffmpeg` package (so the desktop app needs no
    separate install)."""
    env = os.environ.get("VOICE_GARDEN_FFMPEG")
    if env:
        return env
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:  # pragma: no cover - depends on the machine
        raise RuntimeError(
            "ffmpeg not found — install it (brew install ffmpeg) or `uv sync`"
        ) from exc


def to_wav_mono(src: Path) -> Path:
    """Convert any audio file to a temp mono WAV for analysis via ffmpeg."""
    tmp = Path(tempfile.mkdtemp()) / "analysis.wav"
    proc = subprocess.run(
        [ffmpeg_exe(), "-y", "-i", str(src), "-vn", "-ac", "1", "-ar", "44100", str(tmp)],
        capture_output=True,
        check=False,  # inspected below so we can return a friendly message
    )
    if proc.returncode != 0 or not tmp.exists():
        tail = proc.stderr.decode(errors="replace").strip().splitlines()[-1:] or ["?"]
        raise ValueError(f"Couldn't decode {src.name} as audio ({tail[0]})")
    return tmp


def make_playback_copy(src: Path, dest_stem: Path) -> Path:
    """Copy `src` next to `dest_stem` for in-app playback, transcoding to mp3
    when the browser can't play the original container. Returns the new path."""
    ext = src.suffix.lower()
    if ext in PLAYABLE_EXTS:
        dest = dest_stem.with_suffix(ext)
        shutil.copy2(src, dest)
        return dest
    dest = dest_stem.with_suffix(".mp3")
    subprocess.run(
        [ffmpeg_exe(), "-y", "-i", str(src), "-vn", "-ac", "1", "-b:a", "128k", str(dest)],
        check=True,
        capture_output=True,
    )
    return dest


def prepare_wav(src: Path, out: Path, *, start: float | None = None, end: float | None = None,
                exact_duration: float | None = None) -> Path:
    """Decode `src` to a mono 44.1 kHz WAV at `out`.

    start/end trim a window (seconds); exact_duration cuts or pads with silence so
    the result is exactly that long (used so a game attempt matches its clip)."""
    args = [ffmpeg_exe(), "-y"]
    if start:
        args += ["-ss", f"{max(0.0, start):.3f}"]
    args += ["-i", str(src), "-vn", "-ac", "1", "-ar", "44100"]
    if end is not None:
        args += ["-t", f"{max(0.05, end - (start or 0.0)):.3f}"]
    if exact_duration is not None:
        args += ["-af", "apad", "-t", f"{exact_duration:.3f}"]
    out.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run([*args, str(out)], capture_output=True, check=False)
    if proc.returncode != 0 or not out.exists():
        tail = proc.stderr.decode(errors="replace").strip().splitlines()[-1:] or ["?"]
        raise ValueError(f"Couldn't decode {src.name} as audio ({tail[0]})")
    return out


def load_sound(src: Path) -> parselmouth.Sound:
    """Decode any supported audio file into a mono parselmouth Sound."""
    wav = to_wav_mono(src)
    try:
        sound = parselmouth.Sound(str(wav))
    finally:
        shutil.rmtree(wav.parent, ignore_errors=True)
    if sound.get_total_duration() < 1.0:
        raise ValueError("That clip is shorter than a second — record a sentence or two.")
    return sound


# ----------------------------------------------------------------------------
# Pitch cleaning — one F0 track, cleaned once, used by EVERY pitch-based metric.
#
# A raw pitch tracker happily reports clicks, chair squeaks, breaths and mouth
# noise as a few frames of very high (or octave-jumped) "voice". Those frames
# are inaudible as pitch but wreck max/range, inflate the mean and the melody
# score, and feed bogus frames into the resonance + weight measures. Steps:
#   1. Speaker-adaptive ceiling (two-pass, after De Looze & Hirst): a wide
#      first pass finds the speaker's median; the real pass caps the search an
#      octave above it (300–700 Hz). The floor is NOT raised (≤75 Hz) and the
#      voicing settings stay Praat's defaults, so real register drops and
#      creak stay visible.
#   2. Loudness gate: frames more than 30 dB below the take's peak are
#      background, not voice.
#   3. Sudden upward leaps (> 4 st between 10 ms frames) split a stretch;
#      short pieces sitting > 4 st above the speaker's usual top (75th
#      percentile) are dropped
#      (a squeak glued onto a syllable, an octave-up tracking error).
#   4. Upward spikes: frames more than 5 st ABOVE the running median of their
#      own voiced stretch AND 3 st above the speaker's usual top are dropped. Steps 3–4 never remove downward dips —
#      creak and drops into chest voice are real and must stay visible.
#   5. Tiny islands (< 30 ms, clicks), short blips far above the speaker's
#      usual top, and short perfectly flat tones (squeaks, beeps, hum — a real
#      voice always wobbles) are dropped.
# Bump ANALYSIS_VERSION whenever this changes so stored takes get re-analyzed.
# ----------------------------------------------------------------------------
ANALYSIS_VERSION = 2
PITCH_TIME_STEP = 0.01
MIN_VOICED_RUN_S = 0.03
SPIKE_SEMITONES = 5.0
JUMP_SEMITONES = 4.0
SPIKE_ABOVE_TOP = 3.0
FLAT_TONE_SEMITONES = 0.08
FLAT_TONE_MAX_S = 0.25
LOUDNESS_GATE_DB = 30.0


class CleanPitch:
    """Cleaned F0 track (Hz, 0 = unvoiced/rejected) on a fixed 10 ms grid."""

    def __init__(self, times: np.ndarray, f0: np.ndarray, raw_f0: np.ndarray,
                 floor: float, ceiling: float):
        self.times = times
        self.f0 = f0
        self.raw_f0 = raw_f0
        self.floor = floor
        self.ceiling = ceiling

    @property
    def voiced(self) -> np.ndarray:
        return self.f0[self.f0 > 0]

    @property
    def rejected_pct(self) -> float:
        raw = int(np.count_nonzero(self.raw_f0 > 0))
        kept = int(np.count_nonzero(self.f0 > 0))
        return round(100.0 * (raw - kept) / raw, 1) if raw else 0.0


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """[start, end) index pairs of consecutive True stretches."""
    out, start = [], None
    for i, m in enumerate(mask):
        if m and start is None:
            start = i
        elif not m and start is not None:
            out.append((start, i))
            start = None
    if start is not None:
        out.append((start, len(mask)))
    return out


def _drop_short_runs(f0: np.ndarray, min_frames: int) -> None:
    for a, b in _runs(f0 > 0):
        if b - a < min_frames:
            f0[a:b] = 0.0


def clean_pitch(sound: parselmouth.Sound) -> CleanPitch:
    # 1) speaker-adaptive range
    first = sound.to_pitch_ac(time_step=PITCH_TIME_STEP, pitch_floor=60.0, pitch_ceiling=700.0)
    v = first.selected_array["frequency"]
    v = v[v > 0]
    if len(v) >= 30:
        q1, med = np.percentile(v, [25, 50])
        # The FLOOR stays low on purpose: drops into chest voice / creak are
        # exactly what the register analysis must see, so only very deep
        # voices lower it a little. Only the CEILING adapts to the speaker:
        # an octave above their median (robust to pass-1 octave errors).
        floor = float(np.clip(0.75 * q1, 50.0, PITCH_FLOOR))
        ceiling = float(np.clip(2.0 * med, 300.0, 700.0))
    else:
        floor, ceiling = PITCH_FLOOR, PITCH_CEILING
    # Praat's standard voicing settings (stricter ones also discard real creak,
    # which counts as a register drop) — the filters below do the cleaning.
    pitch = sound.to_pitch_ac(time_step=PITCH_TIME_STEP, pitch_floor=floor, pitch_ceiling=ceiling)
    times = np.asarray(pitch.xs())
    raw = np.asarray(pitch.selected_array["frequency"], dtype=float)
    f0 = raw.copy()

    # 2) loudness gate
    intensity = sound.to_intensity(minimum_pitch=max(floor, 50.0), time_step=PITCH_TIME_STEP)
    ivals = intensity.values[0]
    if ivals.size:
        peak = float(np.nanmax(ivals))
        inten = np.interp(times, intensity.xs(), ivals)
        f0[inten < peak - LOUDNESS_GATE_DB] = 0.0

    # Everything below removes UPWARD outliers only. Downward dips (creak,
    # crashes into chest voice) are real and are what the register analysis
    # measures, so they are never touched here.
    min_frames = max(2, round(MIN_VOICED_RUN_S / PITCH_TIME_STEP))
    _drop_short_runs(f0, min_frames)
    voiced = f0[f0 > 0]
    if voiced.size:
        # the speaker's typical UPPER pitch (75th percentile): robust to creaky
        # stretches that drag the median down
        top_st = 12.0 * np.log2(np.percentile(voiced, 75) / 100.0)

        # 3) sudden upward leaps: split stretches at > JUMP_SEMITONES frame-to-
        #    frame jumps; drop short pieces sitting well above the speaker's
        #    typical pitch (a squeak glued onto a syllable, octave-up errors).
        for a, b in _runs(f0 > 0):
            st = 12.0 * np.log2(f0[a:b] / 100.0)
            cuts = [0, *(np.nonzero(np.abs(np.diff(st)) > JUMP_SEMITONES)[0] + 1), b - a]
            for c0, c1 in itertools.pairwise(cuts):
                if c1 - c0 < 2 * min_frames and np.median(st[c0:c1]) - top_st > JUMP_SEMITONES:
                    f0[a + c0:a + c1] = 0.0

        # 4) upward spikes vs the running median of their own stretch
        for a, b in _runs(f0 > 0):
            st = 12.0 * np.log2(f0[a:b] / 100.0)
            med = np.array([np.median(st[max(0, i - 4): i + 5]) for i in range(len(st))])
            # must stick out above its neighbours AND above the speaker's usual
            # top — so a normal syllable right after a creaky dip is kept
            f0[a:b][((st - med) > SPIKE_SEMITONES) & (st - top_st > SPIKE_ABOVE_TOP)] = 0.0

    # 5) clicks / leftovers, short blips far above the speaker's usual top,
    #    and short perfectly-flat tones (squeaks, beeps, electrical hum): a
    #    human voice always wobbles a little (the flattest real syllable across
    #    21 reference voices still varied ~0.14 st).
    _drop_short_runs(f0, min_frames)
    for a, b in _runs(f0 > 0):
        if (b - a) * PITCH_TIME_STEP <= FLAT_TONE_MAX_S:
            st = 12.0 * np.log2(f0[a:b] / 100.0)
            short_high = (b - a) * PITCH_TIME_STEP < 0.08 and voiced.size and np.median(st) - top_st > JUMP_SEMITONES
            if np.std(st) < FLAT_TONE_SEMITONES or short_high:
                f0[a:b] = 0.0
    return CleanPitch(times, f0, raw, floor, ceiling)


def _iseli_correction(f_harmonic: float, f_formant: float, bw_formant: float,
                      fs: float) -> float:
    """Iseli–Alwan (2007) vocal-tract correction for one formant, in dB.

    Models a formant as a single pole pair at frequency `f_formant` with
    bandwidth `bw_formant`. Returns the dB boost that pole adds to the spectrum
    at frequency `f_harmonic` (sampling rate `fs`). Subtracting this from a
    measured harmonic amplitude recovers the *source* amplitude — removing the
    resonance (filter) contribution. Eq. (5)–(6) of Iseli, Shue & Alwan,
    "Age, sex, and vowel dependencies of the relationship between source and
    vocal-tract characteristics" (JASA 2007), as implemented in VoiceSauce.
    """
    # Pole location on the unit circle (z = r·e^{jθ}).
    r = math.exp(-math.pi * bw_formant / fs)
    omega = 2 * math.pi * f_formant / fs
    omega_h = 2 * math.pi * f_harmonic / fs
    # |H(e^{jw})|^2 contribution of this conjugate pole pair, normalised at DC.
    # Correction = 10·log10( numerator / denominator ).
    num = (r**2 - 2 * r * math.cos(omega) + 1) ** 2
    den = (
        (r**2 - 2 * r * math.cos(omega + omega_h) + 1)
        * (r**2 - 2 * r * math.cos(omega - omega_h) + 1)
    )
    if den <= 0 or num <= 0:
        return 0.0
    return 10.0 * math.log10(num / den)


def _harmonic_db(spec_freqs: np.ndarray, spec_db: np.ndarray, target_hz: float,
                 f0: float) -> float | None:
    """Peak-pick the harmonic amplitude (dB) nearest `target_hz` by searching a
    ±F0/2 window of a narrowband magnitude spectrum and taking the local max."""
    if target_hz <= 0 or f0 <= 0:
        return None
    half = max(f0 * 0.5, 20.0)
    mask = (spec_freqs >= target_hz - half) & (spec_freqs <= target_hz + half)
    if not mask.any():
        return None
    vals = spec_db[mask]
    peak = float(np.max(vals))
    if math.isnan(peak) or math.isinf(peak):
        return None
    return peak


def _h1a3_frame(sound: parselmouth.Sound, formant, t: float, f0: float, dur: float,
                fs: float) -> tuple[float, float] | None:
    """Corrected and raw H1–A3 (dB) at one voiced frame, or None if it can't be
    measured there. Shared by the stored analysis and the Live tab."""
    # Narrowband windowed spectrum around this frame (>=3 pitch periods for
    # frequency resolution to separate harmonics).
    win = max(0.025, 3.0 / f0)
    t0 = t - win / 2
    t1 = t + win / 2
    if t0 < 0 or t1 > dur:
        return None
    try:
        seg = sound.extract_part(t0, t1, parselmouth.WindowShape.HAMMING, 1.0, False)
        spec = seg.to_spectrum()  # parselmouth obj; read bins as numpy below
    except Exception:
        return None
    vals = spec.values  # shape (2, n_bins): row 0 real, row 1 imag — one shot
    power = vals[0] ** 2 + vals[1] ** 2
    freqs = np.asarray(spec.xs())
    with np.errstate(divide="ignore"):
        spec_db = 10.0 * np.log10(np.where(power > 0, power, np.nan))

    # Formants + bandwidths at this frame.
    fb: dict[int, tuple[float, float]] = {}
    ok = True
    for n in (1, 2, 3):
        fn = call(formant, "Get value at time", n, t, "Hertz", "Linear")
        bn = call(formant, "Get bandwidth at time", n, t, "Hertz", "Linear")
        if math.isnan(fn) or math.isnan(bn) or fn <= 0 or bn <= 0:
            ok = False
            break
        fb[n] = (fn, bn)
    if not ok:
        return None

    h1 = _harmonic_db(freqs, spec_db, f0, f0)
    # A3 = harmonic nearest F3.
    f3 = fb[3][0]
    k3 = max(1, round(f3 / f0))
    a3 = _harmonic_db(freqs, spec_db, k3 * f0, f0)
    if h1 is None or a3 is None:
        return None

    # Iseli–Alwan correction: subtract each formant's boost at the harmonic
    # frequency to recover the source amplitude. H1 is near F0 → correct it
    # against all three poles; A3 sits at F3 → correct against all three too.
    h1_corr = h1
    a3_corr = a3
    for n in (1, 2, 3):
        fn, bn = fb[n]
        h1_corr -= _iseli_correction(f0, fn, bn, fs)
        a3_corr -= _iseli_correction(k3 * f0, fn, bn, fs)

    return h1_corr - a3_corr, h1 - a3


def spectral_weight(sound: parselmouth.Sound, cp: CleanPitch | None = None) -> dict:
    """Vocal *weight* via **corrected H1*–A3*** — the Iseli–Alwan (2007) source
    spectral-tilt measure (as used in VoiceSauce).

    Operates ONLY on voiced frames (gated by the pitch track — no consonants or
    silence). Per voiced frame we measure, from a windowed narrowband FFT:
      - H1 = amplitude (dB) of the harmonic nearest F0,
      - A3 = amplitude (dB) of the harmonic nearest F3,
    then **formant-correct** both with the Iseli–Alwan vocal-tract model (each of
    F1–F3 treated as a pole with its bandwidth; we subtract the formant boost so
    we recover the *source* amplitude). This is the crucial difference from a raw
    alpha ratio, which just re-measures resonance (the filter). Praat's
    `To Formant (burg)` supplies F1–F3 + bandwidths per frame.

    The headline value is mean **corrected H1*–A3*** over voiced frames (dB).
    Larger H1*–A3* = steeper source roll-off = LIGHTER (more feminine); smaller
    (flatter) = HEAVIER. (Opposite direction from the old alpha ratio.)

    Returns:
      - h1a3c_db: mean corrected H1*–A3* over voiced frames (the headline).
      - h1a3_db:  mean UNcorrected H1–A3 over voiced frames (cheap secondary).
      - tilt_db_khz: LTAS regression slope (dB/kHz), kept as a legacy secondary.
    """
    fs = sound.sampling_frequency
    dur = sound.get_total_duration()
    cp = cp or clean_pitch(sound)
    formant = call(sound, "To Formant (burg)", 0.0, 5, FORMANT_CEILING, 0.025, 50)

    # Voiced frames from the CLEANED track (noise/squeak frames excluded), then
    # subsample so cost is bounded on long recordings — an averaged source-tilt
    # measure is stable over a few hundred frames.
    f0s = cp.f0
    ts = cp.times
    voiced = [(float(t), float(f)) for t, f in zip(ts, f0s) if f > 0]
    max_frames = 250
    if len(voiced) > max_frames:
        step = len(voiced) / max_frames
        voiced = [voiced[int(i * step)] for i in range(max_frames)]

    h1a3c_vals: list[float] = []
    h1a3_vals: list[float] = []

    for t, f0 in voiced:
        r = _h1a3_frame(sound, formant, t, f0, dur, fs)
        if r is None:
            continue
        h1a3c, h1a3 = r
        if not (math.isnan(h1a3c) or math.isinf(h1a3c)):
            h1a3c_vals.append(h1a3c)
        if not (math.isnan(h1a3) or math.isinf(h1a3)):
            h1a3_vals.append(h1a3)

    h1a3c = float(np.mean(h1a3c_vals)) if h1a3c_vals else None
    h1a3 = float(np.mean(h1a3_vals)) if h1a3_vals else None

    # Legacy LTAS tilt, kept as a cheap secondary.
    tilt = None
    try:
        ltas = call(sound, "To Ltas", 100.0)
        freqs_l: list[float] = []
        vals_l: list[float] = []
        for f in range(100, 5001, 100):
            v = call(ltas, "Get value at frequency", float(f), "Linear")
            if not (math.isnan(v) or math.isinf(v)):
                freqs_l.append(float(f))
                vals_l.append(v)
        if len(freqs_l) >= 4:
            tilt = float(np.polyfit(np.array(freqs_l), np.array(vals_l), 1)[0] * 1000.0)
    except Exception:
        tilt = None

    return {
        "h1a3c_db": clean(h1a3c),
        "h1a3_db": clean(h1a3),
        "tilt_db_khz": clean(tilt),
    }


def vowel_formants(sound: parselmouth.Sound, cp: CleanPitch) -> dict:
    """Vowel-nucleus-targeted F1/F2/F3 (median over vowel cores), in Hz.

    The old method averaged each formant over EVERY voiced frame, which folds in
    consonant transitions, glides, schwas and tracker mistracks — that compresses
    the signal so it barely separates the sexes (on VCTK: women's F2 mean 1639 vs
    men's 1566, only ~73 Hz apart). Resonance should separate them much better.

    Instead we gate to frames that are voiced AND vowel-like, then take the
    MEDIAN (robust to the outliers a mean drags in):
      1. **Voiced** — F0 present at the frame (pulled from the pitch track in one
         numpy shot, then subsampled to <=300 frames so cost is bounded on long
         clips; no per-bin Praat round-trips).
      2. **Loud** — within 10 dB of the clip's peak intensity. Vowel nuclei are
         the loud cores of syllables; consonants and glides are quieter.
      3. **Plausible vowel F1** — F1 in ~250–1000 Hz (real vowel-space range);
         rejects nasals/approximants and obvious mistracks.
      4. **Stable** — small frame-to-frame change in F2 (<= ~150 Hz vs its
         neighbour), so we keep the steady vowel core and drop transitions/glides
         where the tracker is sliding.

    From the surviving vowel frames we take the median F1, F2, F3. F1 uses the
    same gated set for consistency; F2/F3 are the focus (the real brightness cue).

    Ceiling note: `To Formant (burg)` uses a single max-formant ceiling
    (FORMANT_CEILING = 5500 Hz), tuned for a feminine/shorter vocal tract. On the
    reference MEN this can mistrack (their formants are lower; a 5500 ceiling can
    pack an extra spurious formant in). We measure twice — once at 5500 and once
    at a lower 5000 ceiling typical for longer (masculine) tracts — and pick the
    ceiling whose vowel-gated frames give the **tighter** (lower-spread) F2
    distribution, i.e. the cleaner track. This is applied uniformly to takes AND
    refs, so M/F stay comparable; it costs one extra Formant pass and no per-bin
    loops, so runtime stays bounded.
    """
    f0s = cp.f0
    ts = cp.times
    voiced_idx = [i for i, f in enumerate(f0s) if f > 0]
    if not voiced_idx:
        return {1: None, 2: None, 3: None}

    # Loud gate: intensity track in one shot; threshold = peak - 10 dB.
    intensity = call(sound, "To Intensity", PITCH_FLOOR, 0, "yes")
    int_vals = intensity.values[0]
    int_ts = intensity.xs()
    int_max = float(np.nanmax(int_vals))
    loud_floor = int_max - 10.0

    def int_at(t: float) -> float:
        j = int(np.searchsorted(int_ts, t))
        j = min(max(j, 0), len(int_vals) - 1)
        return float(int_vals[j])

    # Candidate vowel-core times: voiced + loud. Subsample to bound cost.
    cand_ts = [float(ts[i]) for i in voiced_idx if int_at(float(ts[i])) >= loud_floor]
    max_frames = 300
    if len(cand_ts) > max_frames:
        step = len(cand_ts) / max_frames
        cand_ts = [cand_ts[int(k * step)] for k in range(max_frames)]

    def measure(ceiling: float) -> dict[int, list[float]]:
        formant = call(sound, "To Formant (burg)", 0.0, 5, ceiling, 0.025, 50)
        rows: list[tuple[float, float, float, float]] = []  # (t, f1, f2, f3)
        for t in cand_ts:
            vals = []
            ok = True
            for n in (1, 2, 3):
                v = formant.get_value_at_time(n, t)
                if math.isnan(v) or v <= 0:
                    ok = False
                    break
                vals.append(v)
            if not ok:
                continue
            f1, f2, f3 = vals
            if not (250.0 <= f1 <= 1000.0):  # plausible vowel F1
                continue
            rows.append((t, f1, f2, f3))
        # Stability gate: drop frames where F2 jumps vs the previous kept frame
        # (transitions/glides). Keep the steady vowel cores.
        out: dict[int, list[float]] = {1: [], 2: [], 3: []}
        prev_f2 = None
        for _t, f1, f2, f3 in rows:
            if prev_f2 is not None and abs(f2 - prev_f2) > 150.0:
                prev_f2 = f2
                continue
            out[1].append(f1)
            out[2].append(f2)
            out[3].append(f3)
            prev_f2 = f2
        return out

    # Measure at both ceilings; pick the one with the tighter F2 spread (cleaner
    # track), as long as it yields enough vowel frames.
    best = None
    best_ceiling = FORMANT_CEILING
    best_spread = float("inf")
    by_ceiling: dict[str, dict[str, float | None]] = {}
    for ceiling in (FORMANT_CEILING, 5000.0):
        fv = measure(ceiling)
        by_ceiling[str(int(ceiling))] = {
            f"f{n}_hz": clean(statistics.median(fv[n])) if fv[n] else None for n in (1, 2, 3)
        }
        if len(fv[2]) < 5:
            continue
        spread = statistics.pstdev(fv[2])
        if spread < best_spread:
            best_spread = spread
            best = fv
            best_ceiling = ceiling
    if best is None:
        best = measure(FORMANT_CEILING)

    out = {n: (statistics.median(best[n]) if best[n] else None) for n in (1, 2, 3)}
    # Both ceilings' results are kept so two clips can be compared like-for-like
    # (the Mimic game measures an attempt with the ceiling its sample used).
    out["ceiling"] = int(best_ceiling)
    out["by_ceiling"] = by_ceiling
    return out


def pitch_stats(cp: CleanPitch) -> dict:
    """Summary pitch numbers from the cleaned track. min/max are the 5th/95th
    percentiles (the range you actually hear), not single stray frames."""
    v = cp.voiced
    if len(v) < 2:
        return {k: None for k in ("mean_hz", "median_hz", "min_hz", "max_hz", "range_hz", "sd_hz")}
    p5, p95 = np.percentile(v, [5, 95])
    return {
        "mean_hz": clean(float(np.mean(v))),
        "median_hz": clean(float(np.median(v))),
        "min_hz": clean(float(p5)),
        "max_hz": clean(float(p95)),
        "range_hz": clean(float(p95 - p5)),
        "sd_hz": clean(float(np.std(v, ddof=1))),
        "abs_min_hz": clean(float(v.min())),
        "abs_max_hz": clean(float(v.max())),
        "ignored_pct": cp.rejected_pct,
        "range_method": "p5-p95, cleaned",
    }


def analyze(sound: parselmouth.Sound, cp: CleanPitch | None = None) -> dict:
    """Standard summary metrics for the permanent dashboard cards."""
    duration = sound.get_total_duration()

    # ---- Pitch (F0), cleaned of noise / squeaks / octave jumps -------------
    cp = cp or clean_pitch(sound)

    # ---- Formants (resonance): vowel-nucleus-targeted median (F2/F3 focus) -
    mean_formant = vowel_formants(sound, cp)

    # ---- Voice quality: HNR, jitter, shimmer -----------------------------
    harmonicity = call(sound, "To Harmonicity (cc)", 0.01, PITCH_FLOOR, 0.1, 1.0)
    hnr = call(harmonicity, "Get mean", 0, 0)

    point_process = call(sound, "To PointProcess (periodic, cc)", cp.floor, cp.ceiling)
    jitter = call(point_process, "Get jitter (local)", 0, 0, 0.0001, 0.02, 1.3)
    shimmer = call(
        [sound, point_process], "Get shimmer (local)", 0, 0, 0.0001, 0.02, 1.3, 1.6
    )

    # ---- Intensity (loudness) — directly relevant to "be louder" ---------
    intensity = call(sound, "To Intensity", PITCH_FLOOR, 0, "yes")
    mean_int = call(intensity, "Get mean", 0, 0, "energy")
    min_int = call(intensity, "Get minimum", 0, 0, "Parabolic")
    max_int = call(intensity, "Get maximum", 0, 0, "Parabolic")

    return {
        "duration_s": clean(duration),
        "pitch": pitch_stats(cp),
        "formants": {
            "f1_hz": clean(mean_formant[1]),
            "f2_hz": clean(mean_formant[2]),
            "f3_hz": clean(mean_formant[3]),
            "ceiling_hz": mean_formant.get("ceiling"),
            "by_ceiling": mean_formant.get("by_ceiling"),
        },
        "voice_quality": {
            "hnr_db": clean(hnr),
            "jitter_pct": clean(jitter * 100 if not math.isnan(jitter) else None),
            "shimmer_pct": clean(shimmer * 100 if not math.isnan(shimmer) else None),
        },
        "intensity": {
            "mean_db": clean(mean_int),
            "min_db": clean(min_int),
            "max_db": clean(max_int),
        },
        "weight": spectral_weight(sound, cp),
        "analysis_version": ANALYSIS_VERSION,
    }


# --------------------------------------------------------------- live (Live tab) ---
LIVE_RECENT_S = 0.25  # resonance / weight are read from the newest quarter second


def live_frame(samples: np.ndarray, sr: int, ceiling: float = FORMANT_CEILING,
               step_s: float = 0.12, ref_db: float | None = None) -> dict:
    """Numbers for the newest moment of a short rolling window (~0.6 s) of mic audio.

    Same building blocks as a stored take, run on a sliding window: Praat pitch,
    Burg formants gated to loud voiced frames with a plausible vowel F1, and the
    corrected H1*–A3* weight. `frames` covers the newest `step_s` (for the pitch
    trace); the other values describe the newest LIVE_RECENT_S. Pitch goes through
    the same cleaning as a take; `ref_db` (the loudest the person has been lately)
    lets the loudness gate work even when the window itself is quiet.
    """
    out: dict = {"dur": 0.0, "frames": [], "f0": None, "f1": None, "f2": None, "f3": None,
                 "h1a3c": None, "db": None, "voiced": False}
    x = np.asarray(samples, dtype=np.float64)
    if len(x) < int(0.12 * sr):
        return out
    snd = parselmouth.Sound(x, sampling_frequency=float(sr))
    dur = snd.get_total_duration()
    out["dur"] = round(dur, 3)
    cp = clean_pitch(snd)
    times = np.asarray(cp.times)
    f0 = np.asarray(cp.f0, dtype=float).copy()
    intensity = snd.to_intensity(minimum_pitch=75.0, time_step=PITCH_TIME_STEP)
    its = np.asarray(intensity.xs())
    ivs = np.asarray(intensity.values[0])
    if len(ivs) == 0:
        return out
    peak = float(np.nanmax(ivs))
    if ref_db is not None and math.isfinite(ref_db):
        gate = max(peak, float(ref_db)) - LOUDNESS_GATE_DB
        f0[np.interp(times, its, ivs) < gate] = 0.0
        peak = max(peak, float(ref_db))

    def db_at(t: float) -> float:
        j = int(np.clip(np.searchsorted(its, t), 0, len(ivs) - 1))
        return float(ivs[j])

    for t, f in zip(times, f0):
        if t >= dur - step_s - 1e-9:
            out["frames"].append({"dt": round(float(t - dur), 3),
                                  "f0": round(float(f), 1) if f > 0 else None,
                                  "db": round(db_at(float(t)), 1)})
    out["db"] = round(db_at(dur - 0.03), 1)
    recent = [(float(t), float(f)) for t, f in zip(times, f0) if f > 0 and t >= dur - LIVE_RECENT_S]
    if not recent:
        return out
    out["voiced"] = True
    out["f0"] = round(float(np.median([f for _, f in recent])), 1)

    formant = call(snd, "To Formant (burg)", 0.0, 5, ceiling, 0.025, 50)
    # the same vowel-core gates as a take: loud, plausible vowel F1, steady F2
    fv: dict[int, list[float]] = {1: [], 2: [], 3: []}
    prev_f2 = None
    for t, _f in recent:
        if db_at(t) < peak - 10.0:
            continue
        vals = [formant.get_value_at_time(n, t) for n in (1, 2, 3)]
        if any(math.isnan(v) or v <= 0 for v in vals) or not 250.0 <= vals[0] <= 1000.0:
            continue
        steady = prev_f2 is None or abs(vals[1] - prev_f2) <= 150.0
        prev_f2 = vals[1]
        if not steady:
            continue
        for n, v in zip((1, 2, 3), vals):
            fv[n].append(v)
    for n in (1, 2, 3):
        if fv[n]:
            out[f"f{n}"] = round(float(np.median(fv[n])), 1)

    picks = recent[:: max(1, len(recent) // 4)][:4]
    ws = []
    for t, f in picks:
        r = _h1a3_frame(snd, formant, t, f, dur, float(sr))
        if r and not (math.isnan(r[0]) or math.isinf(r[0])):
            ws.append(r[0])
    if ws:
        out["h1a3c"] = round(float(np.mean(ws)), 2)
    return out


def segment_phrases(sound: parselmouth.Sound) -> list[tuple[float, float]]:
    """Split the recording into phrases using silence detection.

    Returns a list of (start, end) times for the "sounding" stretches.
    """
    intensity = sound.to_intensity(minimum_pitch=PITCH_FLOOR)
    grid = call(
        intensity, "To TextGrid (silences)", -25.0, 0.1, 0.05, "silent", "sounding"
    )
    spans: list[tuple[float, float]] = []
    n_int = int(call(grid, "Get number of intervals", 1))
    for i in range(1, n_int + 1):
        if call(grid, "Get label of interval", 1, i) == "sounding":
            t0 = call(grid, "Get start time of interval", 1, i)
            t1 = call(grid, "Get end time of interval", 1, i)
            spans.append((t0, t1))
    return spans


# Register & phrasing. The floor is a user setting (Settings → register floor);
# these numbers are recomputed from the stored pitch frames whenever it changes,
# so no audio is needed. REGISTER_VERSION marks the headline format.
REGISTER_VERSION = 3
# A phrase ending whose pitch suddenly collapses below this fraction of the
# phrase's own median is a brief creaky trail-off (vocal fry), common in women's
# speech too — counted separately, not as falling out of register.
CREAK_RATIO = 0.62
CREAK_WINDOW_S = 0.25  # only within this much of the phrase's last voiced frame
ENDING_WINDOW_S = 0.15  # "ending pitch" = median of the last 150 ms
MIN_ARC_FRAMES = 8
# How a phrase ends, judged against its OWN middle (semitones), not a fixed floor.
# A small fall is normal for statements. Only a big drop counts against "held up":
# in the reference voices, creaky trail-offs ended ~1 in 4 of the WOMEN's phrases
# (none of the men's), so creak is reported but not held against anyone.
ENDING_RISE_ST = 1.5
ENDING_LEVEL_ST = -1.5
ENDING_SOFT_ST = -4.5


def ending_kind(drop_st: float | None, creaky: bool) -> str | None:
    """rise / level / soft (a normal statement fall) / drop / creak."""
    if creaky:
        return "creak"
    if drop_st is None:
        return None
    if drop_st >= ENDING_RISE_ST:
        return "rise"
    if drop_st > ENDING_LEVEL_ST:
        return "level"
    return "soft" if drop_st >= ENDING_SOFT_ST else "drop"  # phrases shorter than this (voiced frames) don't shape the arc


def register_from_frames(
    times: list[float], hz: list[float | None], spans: list[tuple[float, float]], floor: float
) -> tuple[list[dict], dict]:
    """Per-phrase + headline register numbers from a pitch track (Hz, None or 0
    = unvoiced) and phrase spans. Returns (phrases, headline)."""
    voiced = [(float(t), float(h)) for t, h in zip(times, hz) if h and h > 0]
    phrases: list[dict] = []
    bins = {"onset": [0, 0], "mid": [0, 0], "offset": [0, 0]}  # [sub, total]
    arc: dict[str, list[float]] = {"onset": [], "mid": [], "offset": []}
    creaky: set[float] = set()  # times of collapsed frames
    endings: list[float] = []
    drops: list[float] = []
    n_creaky = 0
    kinds = {"rise": 0, "level": 0, "soft": 0, "drop": 0, "creak": 0}
    for t0, t1 in spans:
        pv = [(t, h) for (t, h) in voiced if t0 <= t <= t1]
        if not pv:
            continue
        pm = statistics.median(h for _, h in pv)
        last_t = pv[-1][0]
        crash = [(t, h) for (t, h) in pv if last_t - t <= CREAK_WINDOW_S and h < CREAK_RATIO * pm]
        creaky.update(t for t, _ in crash)
        eff = [x for x in pv if x not in crash] or pv
        dur = (t1 - t0) or 1e-9
        onset_win = [h for (t, h) in eff if t - eff[0][0] <= 0.08] or [eff[0][1]]
        offset_win = [h for (t, h) in eff if eff[-1][0] - t <= 0.12] or [eff[-1][1]]
        onset_hz = statistics.fmean(onset_win)
        offset_hz = statistics.fmean(offset_win)
        ending_hz = statistics.median([h for (t, h) in eff if eff[-1][0] - t <= ENDING_WINDOW_S])
        hzs = [h for (_, h) in eff]
        middle = [h for (t, h) in eff if 1 / 3 <= (t - t0) / dur <= 2 / 3] or hzs
        drop_st = hz_to_st(ending_hz) - hz_to_st(statistics.median(middle))
        kind = ending_kind(drop_st, bool(crash))
        phrases.append({
            "start": round(t0, 3),
            "end": round(t1, 3),
            "onset_hz": round(onset_hz, 1),
            "offset_hz": round(offset_hz, 1),
            "ending_hz": round(ending_hz, 1),
            "min_hz": round(min(h for _, h in pv), 1),
            "started_in_register": onset_hz >= floor,
            "ended_in_register": offset_hz >= floor,
            "creaky_end": bool(crash),
            "ending_drop_st": round(drop_st, 1),
            "ending_kind": kind,
            "ended_ok": kind != "drop",
            "sub_register_pct": round(100 * sum(h < floor for h in hzs) / len(hzs), 1),
        })
        n_creaky += bool(crash)
        for t, h in eff:
            rel = (t - t0) / dur
            b = "onset" if rel < 1 / 3 else "mid" if rel < 2 / 3 else "offset"
            bins[b][1] += 1
            bins[b][0] += h < floor
            if len(eff) >= MIN_ARC_FRAMES:
                arc[b].append(h)
        if len(eff) >= MIN_ARC_FRAMES:
            endings.append(ending_hz)
            drops.append(hz_to_st(ending_hz) - hz_to_st(statistics.median(hzs)))
            kinds[kind or "level"] += 1

    def pct(b: list[int]) -> float | None:
        return round(100 * b[0] / b[1], 1) if b[1] else None

    def med(xs: list[float]) -> float | None:
        return round(statistics.median(xs), 1) if xs else None

    all_hz = [h for (t, h) in voiced if t not in creaky]
    in_reg = [h for h in all_hz if h >= floor]
    landed = sum(p["ended_in_register"] for p in phrases)
    headline = {
        "v": REGISTER_VERSION,
        "floor_hz": floor,
        "in_register_pct": round(100 * len(in_reg) / len(all_hz), 1) if all_hz else None,
        "semitones_sd": clean(sd([hz_to_st(h) for h in all_hz])),
        "in_register_semitones_sd": clean(sd([hz_to_st(h) for h in in_reg])),
        "onset_sub_pct": pct(bins["onset"]),
        "mid_sub_pct": pct(bins["mid"]),
        "offset_sub_pct": pct(bins["offset"]),
        "phrases_landed_pct": round(100 * landed / len(phrases)) if phrases else None,
        "n_phrases": len(phrases),
        # the phrase arc: typical pitch at the start / middle / end of phrases
        "arc_onset_hz": med(arc["onset"]),
        "arc_mid_hz": med(arc["mid"]),
        "arc_end_hz": med(arc["offset"]),
        "ending_hz": med(endings),
        "ending_drop_st": round(statistics.fmean(drops), 1) if drops else None,
        "creaky_endings": n_creaky,
        # endings judged against each phrase's own middle (the main landing measure)
        "ending_kinds": kinds,
        "endings_ok_pct": round(100 * (sum(kinds.values()) - kinds["drop"]) / sum(kinds.values()))
        if sum(kinds.values()) else None,
    }
    return phrases, headline


def analyze_register(
    sound: parselmouth.Sound, floor: float, cp: CleanPitch | None = None
) -> tuple[dict, dict]:
    """Detailed register & phrasing analysis.

    Returns (detail, headline) where `detail` is the heavy per-frame/per-phrase
    payload written to public/analysis/<id>.json and `headline` is the compact
    summary folded into the recording entry for the dashboard cards.
    """
    cp = cp or clean_pitch(sound)
    frames_t = [round(float(t), 3) for t in cp.times]
    frames_hz = [round(float(h), 1) if h > 0 else None for h in cp.f0]
    spans = segment_phrases(sound)
    phrases, headline = register_from_frames(frames_t, frames_hz, spans, floor)
    detail = {
        "register_floor_hz": floor,
        "semitone_ref_hz": SEMITONE_REF,
        "duration_s": round(sound.get_total_duration(), 2),
        "time_step": 0.01,
        "frames": {"t": frames_t, "hz": frames_hz},
        "phrases": phrases,
        "summary": headline,
    }
    return detail, headline


def refresh_register(detail_path: Path, floor: float) -> dict | None:
    """Recompute an entry's register numbers from its stored detail JSON (no
    audio needed) for a new floor or register format. Rewrites the detail file
    and returns the new headline, or None when there's no detail to work from."""
    try:
        detail = json.loads(detail_path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None
    spans = [(p["start"], p["end"]) for p in detail.get("phrases", [])]
    fr = detail.get("frames") or {}
    phrases, headline = register_from_frames(fr.get("t", []), fr.get("hz", []), spans, floor)
    detail.update(register_floor_hz=floor, phrases=phrases, summary=headline)
    tmp = detail_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(detail))
    tmp.replace(detail_path)
    return headline


def needs_register_refresh(entry: dict, floor: float) -> bool:
    reg = entry.get("register") or {}
    return bool(entry.get("detail")) and (reg.get("v") != REGISTER_VERSION or reg.get("floor_hz") != floor)


def analyze_into(
    src: Path,
    *,
    rec_id: int,
    audio_dir: Path,
    analysis_dir: Path,
    url_prefix: str = "",
    floor: float = DEFAULT_REGISTER_FLOOR,
) -> dict:
    """Analyze `src` and store its playback copy + detail JSON.

    Returns a partial entry (id, source_file, audio, detail, metrics, register);
    the caller adds label/note/date (or a target's name) and persists the list.
    `url_prefix` is prepended to the audio/detail URLs (e.g. "targets/").
    Used by the CLI below and by server.py for both takes and target voices.
    """
    sound = load_sound(src)
    cp = clean_pitch(sound)
    metrics = analyze(sound, cp)
    detail, register = analyze_register(sound, floor, cp)

    audio_dir.mkdir(parents=True, exist_ok=True)
    analysis_dir.mkdir(parents=True, exist_ok=True)
    playback = make_playback_copy(src, audio_dir / f"{rec_id:03d}")
    (analysis_dir / f"{rec_id}.json").write_text(json.dumps(detail))
    entry = {
        "id": rec_id,
        "source_file": src.name,
        "audio": f"{url_prefix}audio/{playback.name}",
        "detail": f"{url_prefix}analysis/{rec_id}.json",
        **metrics,
        "register": register,
    }
    # When the playback copy had to be transcoded, keep the untouched original
    # too, so the full-quality file is never lost (it's included in exports).
    if playback.suffix.lower() != src.suffix.lower():
        originals = audio_dir.parent / "originals"
        originals.mkdir(parents=True, exist_ok=True)
        orig = originals / f"{rec_id:03d}{src.suffix.lower()}"
        shutil.copy2(src, orig)
        entry["original"] = f"{url_prefix}originals/{orig.name}"
    return entry


def load_recordings() -> list[dict]:
    if RECORDINGS_JSON.exists():
        return json.loads(RECORDINGS_JSON.read_text())
    return []


def save_recordings(recordings: list[dict]) -> None:
    payload = json.dumps(recordings, indent=2)
    RECORDINGS_JSON.write_text(payload)
    APP_PUBLIC.mkdir(parents=True, exist_ok=True)
    PUBLIC_RECORDINGS_JSON.write_text(payload)


def reanalyze_entry(entry: dict, data_root: Path, floor: float | None = None) -> dict:
    """Re-measure one stored take / target from its own audio (the untouched
    original when we kept one), keeping its id, label, notes, passage and files.
    Writes the refreshed detail JSON and returns the updated entry."""
    rel = entry.get("original") or entry.get("audio")
    if not rel or not (data_root / rel).exists():
        raise FileNotFoundError(f"audio for #{entry.get('id')} not found ({rel})")
    sound = load_sound(data_root / rel)
    cp = clean_pitch(sound)
    floor = floor or (entry.get("register") or {}).get("floor_hz", DEFAULT_REGISTER_FLOOR)
    updated = dict(entry)
    updated.update(analyze(sound, cp))
    detail, register = analyze_register(sound, floor, cp)
    updated["register"] = register
    if entry.get("detail"):
        out = data_root / entry["detail"]
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(detail))
    return updated


def needs_reanalysis(entry: dict) -> bool:
    return (entry.get("analysis_version") or 1) < ANALYSIS_VERSION


def backfill() -> None:
    """Recompute metrics for every existing recording from its stored audio,
    preserving id/label/note/date. Use after changing the analysis."""
    recordings = load_recordings()
    if not recordings:
        raise SystemExit("No recordings to backfill.")
    for i, entry in enumerate(recordings):
        try:
            recordings[i] = reanalyze_entry(entry, APP_PUBLIC)
            print(f"✅ #{entry['id']} re-analyzed")
        except (FileNotFoundError, ValueError) as exc:
            print(f"⚠️  #{entry['id']}: {exc} — skipped")
    recordings.sort(key=lambda r: r["id"])
    save_recordings(recordings)
    print("🌸 Backfill complete.")


def main() -> None:
    utf8_stdio()
    parser = argparse.ArgumentParser(description="Analyze a voice training recording 🌸")
    parser.add_argument("audio", nargs="?", help="Path to the audio file (mp3/m4a/wav/...)")
    parser.add_argument("--label", help="What you were trying this take")
    parser.add_argument("--note", default="", help="Optional extra note")
    parser.add_argument("--date", default="", help="Override date (YYYY-MM-DD); defaults to today")
    parser.add_argument(
        "--register-floor", type=float, default=DEFAULT_REGISTER_FLOOR,
        help=f"Hz below which the voice has crashed out of register (default {DEFAULT_REGISTER_FLOOR:g})",
    )
    parser.add_argument(
        "--id", type=int, default=None,
        help="Force this recording id (e.g. insert an older take as #1). Default: next available.",
    )
    parser.add_argument(
        "--backfill", action="store_true",
        help="Recompute metrics for ALL existing recordings from their stored audio "
             "(preserves id/label/note/date). Use after adding a new metric.",
    )
    args = parser.parse_args()

    if args.backfill:
        backfill()
        return

    if not args.audio:
        raise SystemExit("❌ Provide an audio file, or use --backfill.")
    if not args.label:
        raise SystemExit("❌ --label is required when analyzing a new recording.")

    src = Path(args.audio).expanduser()
    if not src.exists():
        raise SystemExit(f"❌ File not found: {src}")

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    ANALYSIS_DIR.mkdir(parents=True, exist_ok=True)
    recordings = load_recordings()
    if args.id is not None:
        if any(r["id"] == args.id for r in recordings):
            raise SystemExit(f"❌ id {args.id} already exists — pick another or renumber first.")
        rec_id = args.id
    else:
        rec_id = (max((r["id"] for r in recordings), default=0)) + 1

    print(f"🎧 Analyzing entry #{rec_id}: {src.name} ...")
    entry = analyze_into(
        src, rec_id=rec_id, audio_dir=AUDIO_DIR, analysis_dir=ANALYSIS_DIR,
        url_prefix="", floor=args.register_floor,
    )
    entry.update({
        "label": args.label,
        "note": args.note,
        "date": args.date or datetime.now().strftime("%Y-%m-%d"),
    })
    recordings.append(entry)
    recordings.sort(key=lambda r: r["id"])
    save_recordings(recordings)

    metrics, register = entry, entry["register"]
    p, f = metrics["pitch"], metrics["formants"]
    print(
        f"✅ Done!  pitch ~{p['mean_hz']} Hz, F1/F2/F3 = "
        f"{f['f1_hz']}/{f['f2_hz']}/{f['f3_hz']} Hz, loudness "
        f"{metrics['intensity']['mean_db']} dB"
    )
    print(
        f"🎚️  Register: {register['in_register_pct']}% in-register · "
        f"phrase endings landed {register['phrases_landed_pct']}% · "
        f"sub-register by position {register['onset_sub_pct']}/"
        f"{register['mid_sub_pct']}/{register['offset_sub_pct']}% "
        f"(onset/mid/offset)"
    )
    print("🌸 Saved. Run the React dashboard (npm run dev) and refresh.")


if __name__ == "__main__":
    main()
