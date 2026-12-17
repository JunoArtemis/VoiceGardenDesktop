// The metrics the coach reasons about, with everything needed to compare a
// take against an earlier take or a target voice: how to read the value, what
// counts as a real change (vs. measurement noise), which way is "good" by
// default, and how to describe moving each way.
import type { Recording, TargetVoice } from "../types";

export type Area =
  | "pitch"
  | "resonance"
  | "weight"
  | "register"
  | "melody"
  | "clarity"
  | "steadiness"
  | "loudness";

export type CoachKey =
  | "pitch"
  | "f2"
  | "f3"
  | "weight"
  | "melody"
  | "landed"
  | "ending"
  | "inreg"
  | "hnr"
  | "jitter"
  | "loudness";

type Measured = Recording | TargetVoice;

export interface CoachMetric {
  key: CoachKey;
  label: string;
  unit: string;
  area: Area;
  get: (r: Measured) => number | null | undefined;
  /** changes smaller than this are treated as "about the same" */
  noise: number;
  /** a gap this big counts as "a lot" when ranking target gaps */
  scale: number;
  /** generally desirable direction for voice feminization; null = no default */
  better: "up" | "down" | null;
  /** words for moving up / down, e.g. ["brighter", "darker"] */
  upWord: string;
  downWord: string;
  /** whether comparing against a target voice is meaningful */
  targetable: boolean;
  /** gendered cue: the target sets the direction even against the default.
   *  Skill cues (melody, clarity) never coach you to get "worse" to match. */
  directional?: boolean;
  decimals: number;
}

export const COACH_METRICS: CoachMetric[] = [
  {
    key: "pitch", label: "Pitch", unit: " Hz", area: "pitch",
    get: (r) => r.pitch.mean_hz, noise: 5, scale: 35, better: "up",
    upWord: "higher", downWord: "lower", targetable: true, directional: true, decimals: 0,
  },
  {
    key: "f2", label: "Resonance (F2)", unit: " Hz", area: "resonance",
    get: (r) => r.formants.f2_hz, noise: 25, scale: 120, better: "up",
    upWord: "brighter", downWord: "darker", targetable: true, directional: true, decimals: 0,
  },
  {
    key: "f3", label: "Resonance (F3)", unit: " Hz", area: "resonance",
    get: (r) => r.formants.f3_hz, noise: 40, scale: 200, better: "up",
    upWord: "brighter", downWord: "darker", targetable: true, directional: true, decimals: 0,
  },
  {
    key: "weight", label: "Weight", unit: " dB", area: "weight",
    get: (r) => r.weight?.h1a3c_db, noise: 0.8, scale: 3.5, better: "down",
    upWord: "heavier", downWord: "lighter", targetable: true, directional: true, decimals: 1,
  },
  {
    key: "melody", label: "In-register melody", unit: " st", area: "melody",
    // in-register melody is meaningless when almost nothing was in register
    get: (r) => ((r.register?.in_register_pct ?? 0) >= 50 ? r.register?.in_register_semitones_sd : null),
    noise: 0.3, scale: 1.2, better: "up",
    upWord: "more melodic", downWord: "flatter", targetable: true, decimals: 1,
  },
  {
    key: "landed", label: "Endings held up", unit: "%", area: "register",
    get: (r) => r.register?.endings_ok_pct ?? r.register?.phrases_landed_pct, noise: 10, scale: 30, better: "up",
    upWord: "steadier endings", downWord: "more endings dropping", targetable: false, decimals: 0,
  },
  {
    key: "ending", label: "Phrase-ending pitch", unit: " Hz", area: "register",
    get: (r) => r.register?.ending_hz, noise: 6, scale: 30, better: "up",
    upWord: "higher endings", downWord: "lower endings", targetable: true, directional: true, decimals: 0,
  },
  {
    key: "inreg", label: "Time in register", unit: "%", area: "register",
    get: (r) => r.register?.in_register_pct, noise: 3, scale: 15, better: "up",
    upWord: "more in register", downWord: "more drops", targetable: false, decimals: 0,
  },
  {
    key: "hnr", label: "Clarity (HNR)", unit: " dB", area: "clarity",
    get: (r) => r.voice_quality.hnr_db, noise: 1, scale: 5, better: "up",
    upWord: "clearer", downWord: "breathier", targetable: true, decimals: 1,
  },
  {
    key: "jitter", label: "Steadiness (jitter)", unit: "%", area: "steadiness",
    get: (r) => r.voice_quality.jitter_pct, noise: 0.25, scale: 1, better: "down",
    upWord: "rougher", downWord: "steadier", targetable: false, decimals: 2,
  },
  {
    key: "loudness", label: "Loudness", unit: " dB", area: "loudness",
    get: (r) => r.intensity.mean_db, noise: 2, scale: 8, better: null,
    upWord: "louder", downWord: "softer", targetable: false, decimals: 0,
  },
];

export const METRIC_BY_KEY = Object.fromEntries(
  COACH_METRICS.map((m) => [m.key, m]),
) as Record<CoachKey, CoachMetric>;

export function val(m: CoachMetric, r: Measured | null | undefined): number | null {
  if (!r) return null;
  const v = m.get(r);
  return v === null || v === undefined || Number.isNaN(v) ? null : v;
}

export function round(v: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

export function show(m: CoachMetric, v: number | null): string {
  return v === null ? "—" : `${round(v, m.decimals)}${m.unit}`;
}

/** signed change with unit, e.g. "+52 Hz" / "−1.2 dB" */
export function showDelta(m: CoachMetric, d: number): string {
  const r = round(Math.abs(d), m.decimals);
  return `${d >= 0 ? "+" : "−"}${r}${m.unit}`;
}

/** Average a metric over several target voices (the "target profile"). */
export function targetValue(m: CoachMetric, targets: TargetVoice[]): number | null {
  const vs = targets.map((t) => val(m, t)).filter((v): v is number => v !== null);
  return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
}

export type Movement = "better" | "worse" | "same" | "changed";

/** Classify a change between two values of one metric. */
export function movement(m: CoachMetric, from: number, to: number): Movement {
  const d = to - from;
  if (Math.abs(d) < m.noise) return "same";
  if (!m.better) return "changed";
  return (d > 0) === (m.better === "up") ? "better" : "worse";
}

export interface TargetGap {
  metric: CoachMetric;
  you: number;
  target: number;
  /** target − you */
  gap: number;
  /** |gap| / scale, capped at 2 */
  size: number;
  /** "brighter" / "lighter" … — which way to move to get closer */
  towardWord: string;
  /** within measurement noise of the target */
  matched: boolean;
  /** a skill cue where you're already past the target in the good direction */
  beyond: boolean;
  /** distance on the previous take (to show if you moved closer) */
  prevGap: number | null;
  closer: boolean | null;
}

export function targetGaps(
  r: Recording,
  prev: Recording | null,
  targets: TargetVoice[],
): TargetGap[] {
  if (!targets.length) return [];
  const out: TargetGap[] = [];
  for (const m of COACH_METRICS) {
    if (!m.targetable) continue;
    const you = val(m, r);
    const target = targetValue(m, targets);
    if (you === null || target === null) continue;
    const gap = target - you;
    const p = val(m, prev);
    const prevGap = p === null ? null : target - p;
    const closer =
      prevGap === null || Math.abs(Math.abs(prevGap) - Math.abs(gap)) < m.noise
        ? null
        : Math.abs(gap) < Math.abs(prevGap);
    out.push({
      metric: m,
      you,
      target,
      gap,
      size: Math.min(2, Math.abs(gap) / m.scale),
      towardWord: gap > 0 ? m.upWord : m.downWord,
      matched: Math.abs(gap) < m.noise * 1.5,
      beyond: !m.directional && m.better !== null && (gap > 0) !== (m.better === "up"),
      prevGap,
      closer,
    });
  }
  return out;
}
