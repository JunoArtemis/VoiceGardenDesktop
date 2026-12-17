// Intonation drills: short phrases with a target melody, scored on SHAPE.
//
// Melodies are in semitones relative to the person's own center pitch, so the
// same drill fits any voice. Scoring time-normalizes the spoken contour
// (first → last voiced moment), removes an overall level offset (speaking a
// little higher or lower than the center isn't penalized), and compares what's
// left with the target, using the same closeness curve as the Mimic game.

export interface Drill {
  id: string;
  name: string;
  phrase: string;
  /** target melody: [time 0–1, semitones from center] */
  points: [number, number][];
  /** words placed along the time axis */
  words: [string, number][];
  /** duration of the hummed example, seconds */
  dur: number;
  tip: string;
  focus: string;
}

export const DRILLS: Drill[] = [
  {
    id: "siren",
    name: "Siren glide",
    phrase: "ooo, slide up, then back down",
    points: [[0, -2], [0.45, 8], [0.55, 8], [1, -2]],
    words: [["oo", 0.06], ["up ↗", 0.32], ["↘ down", 0.78]],
    dur: 2.6,
    tip: "Light and smooth, like a siren. No pushing at the top: if it squeezes, slide less high.",
    focus: "warm-up · range",
  },
  {
    id: "question",
    name: "A real question",
    phrase: "Are you coming tonight?",
    points: [[0, 1], [0.25, 2], [0.55, 0], [0.72, 1], [1, 7]],
    words: [["Are", 0.04], ["you", 0.18], ["com", 0.34], ["ing", 0.5], ["to", 0.66], ["night?", 0.88]],
    dur: 1.7,
    tip: "A yes/no question climbs at the end. Let “tonight” rise instead of landing.",
    focus: "rising ending",
  },
  {
    id: "lifted",
    name: "Lifted statement",
    phrase: "I had the best day today.",
    points: [[0, 1], [0.25, 2], [0.4, 6], [0.55, 2], [0.8, 1.5], [1, 0]],
    words: [["I", 0.03], ["had", 0.15], ["the", 0.27], ["best", 0.4], ["day", 0.55], ["to", 0.72], ["day.", 0.9]],
    dur: 1.7,
    tip: "Peak on “best”, then come down gently. The ending settles but doesn't crash into creak.",
    focus: "peak · gentle ending",
  },
  {
    id: "greeting",
    name: "Bright greeting",
    phrase: "Oh, hi! How are you?",
    points: [[0, 3], [0.12, 8], [0.25, 4], [0.42, 6], [0.58, 3], [0.75, 4], [1, 7]],
    words: [["Oh,", 0.05], ["hi!", 0.2], ["How", 0.44], ["are", 0.62], ["you?", 0.86]],
    dur: 1.6,
    tip: "Bouncy and warm: a big lift on “hi”, a friendly rise on “you”.",
    focus: "range · bounce",
  },
  {
    id: "emphasis",
    name: "Emphasis with melody",
    phrase: "I said the blue one, not the green one.",
    points: [[0, 0], [0.18, 1], [0.3, 7], [0.42, 1], [0.6, 0], [0.75, 6], [0.87, 0], [1, -1]],
    words: [["I", 0.02], ["said", 0.12], ["the", 0.21], ["blue", 0.3], ["one,", 0.42], ["not", 0.55], ["the", 0.65], ["green", 0.75], ["one.", 0.9]],
    dur: 2.2,
    tip: "Two peaks, on “blue” and “green”. Mark the key words by lifting pitch rather than pressing louder.",
    focus: "pitch for emphasis",
  },
  {
    id: "list",
    name: "A list",
    phrase: "Apples, pears, and peaches.",
    points: [[0, 0], [0.2, 4], [0.3, 1], [0.48, 4], [0.56, 1], [0.72, 3], [1, -1]],
    words: [["Ap", 0.04], ["ples,", 0.18], ["pears,", 0.46], ["and", 0.6], ["peach", 0.72], ["es.", 0.92]],
    dur: 2.0,
    tip: "Each item lifts to say “more is coming”; the last one settles.",
    focus: "continuation rises",
  },
  {
    id: "surprise",
    name: "Surprise",
    phrase: "Really? No way!",
    points: [[0, 2], [0.25, 9], [0.4, 4], [0.55, 6], [0.75, 9], [1, 2]],
    words: [["Real", 0.08], ["ly?", 0.28], ["No", 0.55], ["way!", 0.8]],
    dur: 1.5,
    tip: "Go big. Surprise is where a wide range sounds most natural.",
    focus: "wide range",
  },
  {
    id: "reassure",
    name: "Warm reassurance",
    phrase: "It's okay, we'll figure it out.",
    points: [[0, 2], [0.2, 4], [0.35, 2], [0.55, 3], [0.75, 1], [1, 0]],
    words: [["It's", 0.03], ["o", 0.13], ["kay,", 0.28], ["we'll", 0.45], ["fig", 0.58], ["ure", 0.7], ["it", 0.8], ["out.", 0.93]],
    dur: 2.0,
    tip: "Gentle waves, no big jumps. Soft at the end, but keep it voiced, no drop into creak.",
    focus: "smooth · soft ending",
  },
];

/** Target semitone (relative to center) at time u ∈ [0, 1]. */
export function targetAt(d: Drill, u: number): number {
  const p = d.points;
  if (u <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++) {
    if (u <= p[i][0]) {
      const [u0, s0] = p[i - 1];
      const [u1, s1] = p[i];
      const k = (u - u0) / (u1 - u0 || 1);
      // ease between keypoints so the hum and the drawing glide naturally
      const e = 0.5 - 0.5 * Math.cos(Math.PI * k);
      return s0 + (s1 - s0) * e;
    }
  }
  return p[p.length - 1][1];
}

export const st = (hz: number, center: number) => 12 * Math.log2(hz / center);
export const hzAt = (semi: number, center: number) => center * 2 ** (semi / 12);

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
};
const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))] : NaN;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const r1 = (x: number) => Math.round(x * 10) / 10;

export interface DrillResult {
  score: number;
  rmse_st: number;
  offset_st: number;
  range_st: number;
  target_range_st: number;
  end_move_st: number;
  target_end_move_st: number;
  median_hz: number;
  creak: boolean;
  duration_s: number;
  center_hz: number;
  tips: string[];
  /** the spoken melody, time-normalized: [u, semitones from center] */
  contour: [number, number][];
}

/** Score one attempt from live pitch points (seconds, Hz). Null if too little voice. */
export function scoreAttempt(d: Drill, pts: { t: number; f0: number | null }[], center: number): DrillResult | null {
  const voiced = pts.filter((p): p is { t: number; f0: number } => p.f0 != null && p.f0 > 0);
  if (voiced.length < 8) return null;
  // drop octave glitches: frames far from their neighbourhood median
  const clean = voiced.filter((p, i) => {
    const nb = voiced.slice(Math.max(0, i - 3), i + 4).map((q) => q.f0);
    return Math.abs(st(p.f0, median(nb))) < 6;
  });
  if (clean.length < 8) return null;
  const t0 = clean[0].t;
  const t1 = clean[clean.length - 1].t;
  const span = t1 - t0;
  if (span < 0.3) return null;
  const user = clean.map((p) => ({ u: (p.t - t0) / span, s: st(p.f0, center), hz: p.f0 }));
  const offset = median(user.map((p) => p.s - targetAt(d, p.u)));
  const resid = user.map((p) => p.s - offset - targetAt(d, p.u));
  const rmse = Math.sqrt(mean(resid.map((r) => r * r)));
  const score = Math.round(100 * 2 ** -((rmse / 2.5) ** 2));

  const tgt = Array.from({ length: 101 }, (_, i) => targetAt(d, i / 100));
  const range = pct(user.map((p) => p.s), 0.95) - pct(user.map((p) => p.s), 0.05);
  const targetRange = Math.max(...tgt) - Math.min(...tgt);
  const endOf = (xs: { u: number; s: number }[]) =>
    mean(xs.filter((p) => p.u >= 0.85).map((p) => p.s)) - mean(xs.filter((p) => p.u >= 0.4 && p.u < 0.75).map((p) => p.s));
  const endMove = endOf(user);
  const targetEnd = endOf(tgt.map((s, i) => ({ u: i / 100, s })));
  const med = median(user.map((p) => p.hz));
  const tail = clean.filter((p) => p.t >= t1 - 0.25);
  const creak = tail.some((p) => p.f0 < 0.62 * med);

  const tips: string[] = [];
  if (range < targetRange * 0.6)
    tips.push(`You moved ${r1(range)} semitones; the melody spans about ${r1(targetRange)}. Exaggerate it, it'll feel bigger than it sounds.`);
  else if (range > targetRange * 1.6) tips.push("Lots of movement. If it felt sing-songy, smooth the jumps a little.");
  if (targetEnd >= 2 && endMove < targetEnd - 2.5) tips.push("The ending didn't rise much. Let the last word climb.");
  if (targetEnd < 1 && endMove < targetEnd - 3) tips.push("The ending dropped further than the melody. Come down gently.");
  if (creak) tips.push("Your last moment dipped into creak/fry. Keep a little air and lift through the final word.");
  if (score >= 85 && !tips.length) tips.push("Lovely, that's the shape. Try it a bit faster, like you'd really say it.");
  else if (score < 50 && !tips.length) tips.push("Hum the melody along with the example first, then speak it on the same tune.");

  const step = Math.max(1, Math.floor(user.length / 60));
  return {
    score,
    rmse_st: r1(rmse),
    offset_st: r1(offset),
    range_st: r1(range),
    target_range_st: r1(targetRange),
    end_move_st: r1(endMove),
    target_end_move_st: r1(targetEnd),
    median_hz: Math.round(med),
    creak,
    duration_s: r1(span),
    center_hz: Math.round(center),
    tips,
    contour: user.filter((_, i) => i % step === 0).map((p) => [Math.round(p.u * 1000) / 1000, r1(p.s)]),
  };
}

/** Hum the target melody (a soft filtered triangle wave). Returns a stop function. */
export function hum(d: Drill, center: number, onEnd?: () => void): () => void {
  const ctx = new AudioContext();
  const o = ctx.createOscillator();
  const lp = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o.type = "triangle";
  lp.type = "lowpass";
  lp.frequency.value = 1400;
  const n = 200;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) curve[i] = hzAt(targetAt(d, i / (n - 1)), center);
  const t = ctx.currentTime + 0.05;
  o.frequency.setValueCurveAtTime(curve, t, d.dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.22, t + 0.08);
  g.gain.setValueAtTime(0.22, t + d.dur - 0.12);
  g.gain.linearRampToValueAtTime(0, t + d.dur);
  o.connect(lp).connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + d.dur + 0.02);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    ctx.close().catch(() => {});
    onEnd?.();
  };
  o.onended = finish;
  return () => {
    try {
      o.stop();
    } catch {
      /* not started */
    }
    finish();
  };
}
