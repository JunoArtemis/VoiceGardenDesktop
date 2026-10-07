// 🎯 Mimic scoring: how close is an attempt to its sample clip?
//
// Eight voice-feminization parameters, each scored 0–100 for closeness and
// weighted EQUALLY in the overall score:
//   pitch level · liveliness (pitch variation) · intonation shape · resonance F2 ·
//   resonance F3 · weight · clarity · phrase endings
// Loudness is shown but not scored — it mostly reflects mic distance and gain.
//
// closeness = 100 · 2^-(Δ/tolerance)²  → Δ = 0 scores 100, Δ = tolerance scores
// 50, Δ = 2×tolerance scores ~6. A parameter that can't be measured reliably on
// either clip (too little voicing, too few vowel frames) is "not scored" and
// left out of the average rather than counted as zero.
import type { Recording, RecordingDetail } from "../types";

export interface MeasuredClip {
  rec: Pick<Recording, "pitch" | "formants" | "weight" | "voice_quality" | "intensity">;
  detail: RecordingDetail | null;
}

export interface ScorePart {
  key: string;
  label: string;
  unit: string;
  sample: number | null;
  you: number | null;
  /** you − sample, in the unit shown (resonance: percent of the sample's value) */
  delta: number | null;
  /** unit of `delta` when it differs from `unit` (resonance: "%") */
  deltaUnit?: string;
  score: number | null;
  /** what to change to get closer ("a little higher"), or null when close */
  hint: string | null;
  explain: string;
}

export interface ScoreResult {
  overall: number | null;
  stars: 0 | 1 | 2 | 3;
  parts: ScorePart[];
  loudness: { sample: number | null; you: number | null };
}

const st = (hz: number) => 12 * Math.log2(hz / 100);
const closeness = (delta: number, tol: number) => 100 * Math.pow(2, -((delta / tol) ** 2));
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

function voicedSt(d: RecordingDetail | null): number[] {
  if (!d) return [];
  return d.frames.hz.filter((h): h is number => h !== null && h > 0).map(st);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function sd(xs: number[]): number {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1));
}

/** Pitch contour on a 50 ms grid, in semitones relative to the speaker's own
 *  median (so it captures the SHAPE of the melody, not its level). Short
 *  unvoiced gaps (< 150 ms) are bridged; longer ones stay NaN. */
function shapeContour(d: RecordingDetail, bins: number, binS: number): number[] {
  const all = voicedSt(d);
  if (all.length < 10) return [];
  const ref = median(all);
  const out: number[] = new Array(bins).fill(NaN);
  const buckets: number[][] = Array.from({ length: bins }, () => []);
  d.frames.t.forEach((t, i) => {
    const h = d.frames.hz[i];
    if (h && h > 0) {
      const b = Math.min(bins - 1, Math.floor(t / binS));
      buckets[b].push(st(h) - ref);
    }
  });
  buckets.forEach((b, i) => {
    if (b.length) out[i] = median(b);
  });
  // bridge short gaps
  let last = -1;
  for (let i = 0; i < bins; i++) {
    if (!Number.isNaN(out[i])) {
      if (last >= 0 && i - last > 1 && (i - last - 1) * binS < 0.15) {
        for (let k = last + 1; k < i; k++) out[k] = out[last] + ((out[i] - out[last]) * (k - last)) / (i - last);
      }
      last = i;
    }
  }
  return out;
}

/** RMS distance (semitones) between two melody shapes after a light dynamic
 *  time warp (±0.6 s), so a slightly faster or slower delivery isn't punished. */
export function contourDistance(a: RecordingDetail, b: RecordingDetail): number | null {
  const dur = Math.max(a.duration_s, b.duration_s);
  const binS = 0.05;
  const n = Math.max(1, Math.ceil(dur / binS));
  const x = shapeContour(a, n, binS);
  const y = shapeContour(b, n, binS);
  if (!x.length || !y.length) return null;
  const band = Math.round(0.6 / binS);
  const GAP = 0.6; // DTW step cost (st) when only one of the two is voicing there
  const MISS = 2.5; // semitones; missing (or extra) voicing is costed against this
  const MISS_TOLERANCE = 0.15; // up to 15% unmatched voicing is free (tracker edges)
  const INF = 1e18;
  const D: number[][] = Array.from({ length: n + 1 }, () => new Array(n + 1).fill(INF));
  const P: [number, number][][] = Array.from({ length: n + 1 }, () => new Array(n + 1));
  D[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = Math.max(1, i - band); j <= Math.min(n, i + band); j++) {
      const xi = x[i - 1];
      const yj = y[j - 1];
      const a1 = Number.isNaN(xi);
      const b1 = Number.isNaN(yj);
      const c = a1 && b1 ? 0 : a1 || b1 ? GAP : Math.abs(xi - yj);
      let best = D[i - 1][j - 1];
      let from: [number, number] = [i - 1, j - 1];
      if (D[i - 1][j] < best) {
        best = D[i - 1][j];
        from = [i - 1, j];
      }
      if (D[i][j - 1] < best) {
        best = D[i][j - 1];
        from = [i, j - 1];
      }
      D[i][j] = c + best;
      P[i][j] = from;
    }
  }
  // walk back the path: melody error over points where BOTH are voicing, plus
  // how much of each clip's voiced time found a voiced partner (coverage)
  let i = n;
  let j = n;
  let sum = 0;
  let both = 0;
  const xHit = new Set<number>();
  const yHit = new Set<number>();
  while (i > 0 && j > 0) {
    const xi = x[i - 1];
    const yj = y[j - 1];
    if (!Number.isNaN(xi) && !Number.isNaN(yj)) {
      sum += (xi - yj) ** 2;
      both++;
      xHit.add(i - 1);
      yHit.add(j - 1);
    }
    const p = P[i][j];
    if (!p) break;
    [i, j] = p;
  }
  const xVoiced = x.filter((v) => !Number.isNaN(v)).length;
  const yVoiced = y.filter((v) => !Number.isNaN(v)).length;
  if (xVoiced + yVoiced < 6) return null;
  if (both < 3) return MISS * 2;
  const coverage = Math.min(xHit.size / Math.max(1, xVoiced), yHit.size / Math.max(1, yVoiced));
  // a little mismatch is pitch-tracker edge noise; beyond that, missing (or
  // extra) voiced stretches count as being MISS·2 semitones off
  const miss = Math.max(0, 1 - coverage - MISS_TOLERANCE) / (1 - MISS_TOLERANCE);
  return Math.sqrt(sum / both + (miss * MISS * 2) ** 2);
}

/** Average pitch movement at phrase ends: last ~150 ms vs the phrase's own
 *  median, in semitones (negative = endings fall, positive = they lift). */
export function endingMovement(d: RecordingDetail | null): number | null {
  if (!d || !d.phrases.length) return null;
  const vals: number[] = [];
  for (const p of d.phrases) {
    const inP: { t: number; s: number }[] = [];
    d.frames.t.forEach((t, i) => {
      const h = d.frames.hz[i];
      if (h && h > 0 && t >= p.start && t <= p.end) inP.push({ t, s: st(h) });
    });
    if (inP.length < 8) continue;
    const med = median(inP.map((f) => f.s));
    const lastT = inP[inP.length - 1].t;
    const tail = inP.filter((f) => lastT - f.t <= 0.15).map((f) => f.s);
    vals.push(median(tail) - med);
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

interface Def {
  key: string;
  label: string;
  unit: string;
  tol: number;
  decimals: number;
  get: (m: MeasuredClip) => number | null;
  /** hint when YOU are above / below the sample */
  above: string;
  below: string;
  explain: string;
}

// Resonance is compared as a PERCENTAGE of the sample's formant, not in Hz: the
// same Hz gap matters less for a higher voice, and formant estimates on a few
// seconds of speech wobble by a few percent from one take to the next. The
// first RES_FREE_PCT is free (measurement noise); beyond that, RES_TOL_PCT more
// halves the score. So: ±3% → 100, ±6% → ~92, ±12% (roughly the gap between
// typical men's and women's F2) → 50, ±20% → ~8.
const RES_FREE_PCT = 3;
const RES_TOL_PCT = 9;

const DEFS: Def[] = [
  {
    key: "pitch", label: "Pitch level", unit: " st", tol: 2, decimals: 1,
    get: (m) => (m.rec.pitch.median_hz ? st(m.rec.pitch.median_hz) : null),
    above: "a little lower", below: "a little higher",
    explain: "Median pitch, compared in semitones (musical steps).",
  },
  {
    key: "lively", label: "Liveliness", unit: " st", tol: 1.2, decimals: 1,
    get: (m) => {
      const v = voicedSt(m.detail);
      return v.length >= 20 ? sd(v) : null;
    },
    above: "a bit calmer", below: "more pitch movement",
    explain: "How much the pitch moves around overall.",
  },
  {
    key: "shape", label: "Intonation shape", unit: " st", tol: 2, decimals: 1,
    get: () => null, // pairwise — computed in scoreAttempt
    above: "follow the sample's rises and falls", below: "follow the sample's rises and falls",
    explain: "How closely your melody rises and falls with the sample's, time-aligned.",
  },
  {
    key: "f2", label: "Resonance (F2)", unit: " Hz", tol: RES_TOL_PCT, decimals: 0,
    get: (m) => m.rec.formants.f2_hz ?? null,
    above: "a touch darker", below: "brighter / smaller",
    explain: "Main brightness cue, measured on vowels · compared as a % difference.",
  },
  {
    key: "f3", label: "Resonance (F3)", unit: " Hz", tol: RES_TOL_PCT, decimals: 0,
    get: (m) => m.rec.formants.f3_hz ?? null,
    above: "a touch darker", below: "brighter",
    explain: "Supporting brightness cue · compared as a % difference.",
  },
  {
    key: "weight", label: "Weight", unit: " dB", tol: 2.5, decimals: 1,
    get: (m) => m.rec.weight?.h1a3c_db ?? null,
    above: "lighter", below: "a bit fuller",
    explain: "Thickness of the voice itself (lower = lighter).",
  },
  {
    key: "clarity", label: "Clarity", unit: " dB", tol: 3, decimals: 1,
    get: (m) => m.rec.voice_quality.hnr_db ?? null,
    above: "a little airier", below: "clearer, less breathy",
    explain: "Harmonics-to-noise ratio; also affected by your mic and room.",
  },
  {
    key: "endings", label: "Phrase endings", unit: " st", tol: 2, decimals: 1,
    get: (m) => endingMovement(m.detail),
    above: "let endings settle more", below: "lift your endings more",
    explain: "Whether phrase ends rise, stay level or fall, like the sample's.",
  },
];

/** Read a formant from `m` at the ceiling the SAMPLE was measured with. */
function formantAt(m: MeasuredClip, which: "f2_hz" | "f3_hz", ceiling: number | undefined): number | null {
  const at = ceiling ? m.rec.formants.by_ceiling?.[String(ceiling)]?.[which] : undefined;
  return at ?? m.rec.formants[which] ?? null;
}

export function scoreAttempt(sample: MeasuredClip, you: MeasuredClip): ScoreResult {
  const ceiling = sample.rec.formants.ceiling_hz;
  const parts: ScorePart[] = DEFS.map((d) => {
    let s: number | null;
    let y: number | null;
    let delta: number | null;
    if (d.key === "shape") {
      const dist = sample.detail && you.detail ? contourDistance(sample.detail, you.detail) : null;
      s = dist === null ? null : 0;
      y = dist;
      delta = dist;
    } else if (d.key === "f2" || d.key === "f3") {
      s = formantAt(sample, `${d.key}_hz` as "f2_hz" | "f3_hz", ceiling);
      y = formantAt(you, `${d.key}_hz` as "f2_hz" | "f3_hz", ceiling);
      delta = s !== null && y !== null && s > 0 ? (100 * (y - s)) / s : null;
    } else {
      s = d.get(sample);
      y = d.get(you);
      delta = s !== null && y !== null ? y - s : null;
    }
    const resonance = d.key === "f2" || d.key === "f3";
    const off = delta === null ? null : resonance ? Math.max(0, Math.abs(delta) - RES_FREE_PCT) : Math.abs(delta);
    const score = off === null ? null : Math.round(closeness(off, d.tol));
    const hint =
      delta === null || score === null || score >= 80 ? null : d.key === "shape" ? d.above : delta > 0 ? d.above : d.below;
    return {
      key: d.key,
      label: d.label,
      unit: d.unit,
      sample: s === null ? null : round(s, d.decimals),
      you: y === null ? null : round(y, d.decimals),
      delta: delta === null ? null : round(delta, resonance ? 0 : d.decimals),
      ...(resonance ? { deltaUnit: "%" } : {}),
      score,
      hint,
      explain: d.explain,
    };
  });
  const scored = parts.filter((p) => p.score !== null).map((p) => p.score as number);
  const overall = scored.length >= 3 ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : null;
  const stars = overall === null ? 0 : overall >= 85 ? 3 : overall >= 70 ? 2 : overall >= 50 ? 1 : 0;
  return {
    overall,
    stars,
    parts,
    loudness: { sample: sample.rec.intensity.mean_db, you: you.rec.intensity.mean_db },
  };
}

/** Pitch shown in Hz for humans (semitones are used for scoring). */
export const stToHz = (s: number) => 100 * Math.pow(2, s / 12);
