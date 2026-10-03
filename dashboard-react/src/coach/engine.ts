// 🌷 The Voice Garden coach — a deterministic rules engine.
//
// It does what the `analyze-voice` skill asked an AI agent to do, offline:
// read one take's numbers (plus earlier takes and any target voices), rank the
// possible issues by how much they matter, pick ONE lead focus, a couple of
// secondary ones, celebrate what improved, and attach concrete drills.
//
// Same input → same output (flavor text is picked with a seed from the take id),
// so a take's advice is stable when you come back to it.
//
// To add a rule: write a function returning a Finding (or null), add it to
// RULES, and point its `drills` at ids in drills.ts.
import { byChrono, chronoKey, type Recording, type RecordingDetail, type TargetVoice } from "../types";
import {
  F2_ZONES,
  F3_ZONES,
  PITCH_ZONES,
  WEIGHT_ZONES,
  zoneOf,
} from "../zones";
import {
  type Area,
  type CoachMetric,
  type Movement,
  type TargetGap,
  COACH_METRICS,
  METRIC_BY_KEY,
  movement,
  round,
  show,
  showDelta,
  targetGaps,
  val,
} from "./coachMetrics";
import { DRILLS, HEALTH_TIPS } from "./drills";

export interface Finding {
  id: string;
  area: Area;
  /** focus = something to work on · watch = a gentle heads-up */
  kind: "focus" | "watch";
  /** 0..1 — how much this matters right now */
  severity: number;
  title: string;
  body: string[];
  badges: string[];
  drills: string[];
  goalMatch?: boolean;
}

export interface Win {
  area: Area;
  text: string;
}

export interface TrendLine {
  metric: CoachMetric;
  from: number;
  to: number;
  move: Movement;
}

export interface PlanStep {
  title: string;
  minutes: number;
  drillId?: string;
}

export interface CoachReport {
  greeting: string;
  context: string;
  isFirst: boolean;
  goal: { areas: Area[]; text: string } | null;
  lead: Finding | null;
  next: Finding[];
  wins: Win[];
  sinceLast: TrendLine[];
  sinceStart: TrendLine[];
  targets: TargetGap[];
  plan: PlanStep[];
  healthTip: string;
  closing: string;
}

export interface CoachInput {
  recording: Recording;
  detail: RecordingDetail | null;
  /** every recording (any order) — the engine uses the ones before this take */
  history: Recording[];
  /** the active target voices (averaged into one target profile) */
  targets: TargetVoice[];
}

// ------------------------------------------------------------- flavor text ---
const GREETINGS = [
  "Hi lovely — let's see what this take is telling us 🌸",
  "Another take in the garden! Here's your compass for today 🌷",
  "You showed up and recorded — that's the hardest part done 💕",
  "Ooh, fresh data! Let's take a gentle look 🌱",
  "Welcome back! Let's find your next small step ✨",
];
const LEAD_SUBTITLES = [
  "Your biggest lever right now",
  "If you practice one thing before your next take, make it this",
  "The most clockable thing in this take",
  "Where a little practice will go the furthest",
];
const CLOSINGS = [
  "Small, steady steps — you're doing the work, and it shows 💗",
  "Be proud of yourself for practicing today. See you next take 🌷",
  "Voices grow like gardens: slowly, then all at once 🌱",
  "The numbers are a compass; your ears are the map 🎀",
  "One focus at a time. You've got this 💕",
];
const IMPROVE_CHEERS = ["lovely!", "go you!", "that's real progress 🌸", "nice work!", "it's working 💕"];

function pick<T>(arr: T[], seed: number): T {
  return arr[Math.abs(Math.floor(seed)) % arr.length];
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

// ------------------------------------------------------------ goal matching ---
const GOAL_WORDS: [Area, RegExp][] = [
  ["pitch", /pitch|higher|\bhz\b|\bf0\b/i],
  ["resonance", /reson|bright|size|\bf2\b|\bf3\b|forward|small(er)? (dog|space)|little dog/i],
  ["weight", /weight|light(er)?\b|thin|heav/i],
  ["register", /regist|ending|phrase|drop|crash|fall|trail|base pitch/i],
  ["melody", /melod|intonat|prosod|inflect|express|monoton|sing-?song/i],
  ["clarity", /breath|clar|clear|airy/i],
  ["steadiness", /creak|fry|rough|steady/i],
  ["loudness", /loud|volume|project|quiet/i],
];

const AREA_NAMES: Record<Area, string> = {
  pitch: "pitch",
  resonance: "resonance",
  weight: "vocal weight",
  register: "staying in register",
  melody: "melody",
  clarity: "clarity",
  steadiness: "steadiness",
  loudness: "loudness",
};

const AREA_HEADLINE_METRIC: Partial<Record<Area, CoachMetric>> = {
  pitch: METRIC_BY_KEY.pitch,
  resonance: METRIC_BY_KEY.f2,
  weight: METRIC_BY_KEY.weight,
  register: METRIC_BY_KEY.landed,
  melody: METRIC_BY_KEY.melody,
  clarity: METRIC_BY_KEY.hnr,
  steadiness: METRIC_BY_KEY.jitter,
  loudness: METRIC_BY_KEY.loudness,
};

function goalAreas(r: Recording): Area[] {
  const text = `${r.label} ${r.note ?? ""}`;
  return GOAL_WORDS.filter(([, re]) => re.test(text)).map(([a]) => a);
}

// ------------------------------------------------------------------- rules ---
type Rule = (r: Recording, d: RecordingDetail | null) => Finding | null;

const registerRule: Rule = (r, d) => {
  const reg = r.register;
  if (!reg || reg.in_register_pct === null) return null;
  const inReg = reg.in_register_pct;
  const on = reg.onset_sub_pct ?? 0;
  const mid = reg.mid_sub_pct ?? 0;
  const off = reg.offset_sub_pct ?? 0;
  const landed = reg.phrases_landed_pct;
  const floor = reg.floor_hz;
  if (inReg >= 93 && (landed ?? 100) >= 85) return null;

  const fell = d?.phrases.filter((p) => !p.ended_in_register).length ?? null;
  const total = d?.phrases.length ?? reg.n_phrases;
  const raw = reg.semitones_sd;
  const honest = reg.in_register_semitones_sd;
  const mirage =
    raw !== null && honest !== null && raw - honest >= 1.5
      ? `Heads up: your raw pitch movement (${round(raw, 1)} st) looks lively, but a good chunk of that is drops out of register — your true in-register melody is ${round(honest, 1)} st.`
      : null;

  const base = clamp01((100 - inReg) / 35) * 0.8 + 0.1;
  const endingsLed = off >= 15 && off - Math.max(on, mid) >= 8;
  const onsetLed = on >= 15 && on - Math.max(mid, off) >= 8;

  if (endingsLed) {
    return {
      id: "register-endings",
      area: "register",
      kind: "focus",
      severity: Math.min(1, base + 0.12),
      title: "Phrase endings are slipping out of register",
      body: [
        `In the last third of your phrases, ${round(off, 0)}% of the voice dipped below ${floor} Hz, compared with ${round(on, 0)}% at the starts. ${fell !== null ? `${fell} of ${total} phrases ended below the floor.` : ""}`,
        "Trailing-off endings are one of the most noticeable cues, and one of the most fixable: the voice is fine through most of the phrase and just lets go at the end.",
        ...(mirage ? [mirage] : []),
      ],
      badges: [
        `${round(off, 0)}% sub-register at endings`,
        ...(landed !== null ? [`${landed}% endings landed`] : []),
      ],
      drills: ["hold-last-note", "phrase-lift", "base-pitch-anchor"],
    };
  }
  if (onsetLed) {
    return {
      id: "register-onsets",
      area: "register",
      kind: "focus",
      severity: base,
      title: "Phrases are starting low",
      body: [
        `${round(on, 0)}% of the voice at the start of your phrases sat below ${floor} Hz — more than the middles (${round(mid, 0)}%) or endings (${round(off, 0)}%).`,
        "That usually means each sentence begins in chest register and climbs up. Starting right on your home note fixes a lot of it.",
        ...(mirage ? [mirage] : []),
      ],
      badges: [`${round(on, 0)}% sub-register at starts`, `${round(inReg, 0)}% in register`],
      drills: ["onset-start-high", "base-pitch-anchor"],
    };
  }
  return {
    id: "register-general",
    area: "register",
    kind: "focus",
    severity: base,
    title: "The voice drops out of register in places",
    body: [
      `${round(inReg, 0)}% of your voiced speech stayed above ${floor} Hz. The dips are spread through the phrases (starts ${round(on, 0)}% · middles ${round(mid, 0)}% · endings ${round(off, 0)}%), so it's more about your home note than one spot.`,
      ...(mirage ? [mirage] : []),
    ],
    badges: [`${round(inReg, 0)}% in register`],
    drills: ["base-pitch-anchor", "awww"],
  };
};

const pitchRule: Rule = (r) => {
  const p = r.pitch.mean_hz;
  if (p === null) return null;
  const z = zoneOf(PITCH_ZONES, p);
  if (p > 250) {
    return {
      id: "pitch-high",
      area: "pitch",
      kind: "watch",
      severity: 0.3,
      title: "Pitch is running high — check it feels easy",
      body: [
        `Your average was ${round(p, 0)} Hz. That's well above what you need; going very high can tip into strain or a falsetto-like sound.`,
        "If it feels effortless, great. If not, let your home note settle a little lower and lean on resonance instead.",
      ],
      badges: [`${round(p, 0)} Hz avg`],
      drills: ["base-pitch-anchor", "lip-trills"],
    };
  }
  if (!z || z.name === "fem") return null;
  const low = z.name === "masc";
  return {
    id: "pitch-low",
    area: "pitch",
    kind: "focus",
    severity: low ? 0.55 : 0.35,
    title: low ? "Pitch is sitting on the low side" : "Pitch is in the in-between zone",
    body: [
      `Your average was ${round(p, 0)} Hz (${low ? "below ~145" : "between ~145 and 165"} Hz). Many listeners start hearing a voice as feminine from around 165 Hz, but pitch works best as a helper: lifting it a little tends to lighten weight and brighten resonance along with it.`,
      "Aim for a comfortable home note (around 200 Hz is a common sweet spot) rather than the highest note you can hold.",
    ],
    badges: [`${round(p, 0)} Hz avg`],
    drills: ["hum-sweet-spot", "base-pitch-anchor", "sirens"],
  };
};

const resonanceRule: Rule = (r) => {
  const f2 = r.formants.f2_hz;
  const f3 = r.formants.f3_hz;
  if (f2 === null) return null;
  const z2 = zoneOf(F2_ZONES, f2);
  const z3 = zoneOf(F3_ZONES, f3);
  if (z2?.name === "bright" && z3?.name !== "deeper") return null;
  const dark = z2?.name === "deeper";
  const sev = dark ? 0.75 : z2?.name === "neutral" ? 0.45 : 0.3;
  return {
    id: "resonance",
    area: "resonance",
    kind: "focus",
    severity: sev,
    title: dark
      ? "Resonance is on the darker side"
      : z2?.name === "neutral"
        ? "Resonance is close — a touch more brightness would help"
        : "F2 is bright, but F3 is lagging",
    body: [
      `Your vowel resonance measured F2 ${round(f2, 0)} Hz${f3 !== null ? ` and F3 ${round(f3, 0)} Hz` : ""}. In the reference voices, women averaged around 1450 / 2740 Hz and men around 1280 / 2520 Hz.`,
      "Resonance (how 'big' the voice sounds) is often the biggest lever after pitch, and you can change it without changing pitch at all.",
    ],
    badges: [`F2 ${round(f2, 0)} Hz`, ...(f3 !== null ? [`F3 ${round(f3, 0)} Hz`] : [])],
    drills: ["small-dog", "resonance-stepping", "whisper-slides", "vowel-contrast"],
  };
};

const weightRule: Rule = (r) => {
  const w = r.weight?.h1a3c_db;
  if (w === null || w === undefined) return null;
  const hnr = r.voice_quality.hnr_db;
  const z = zoneOf(WEIGHT_ZONES, w);
  if (z?.name === "light") {
    if (hnr !== null && hnr < 10) {
      return {
        id: "weight-breathy",
        area: "weight",
        kind: "watch",
        severity: 0.35,
        title: "Light weight — make sure it isn't just breathiness",
        body: [
          `Weight measured light (${round(w, 1)} dB), but clarity was low (HNR ${round(hnr, 1)} dB). Breathiness can hide weight rather than actually reduce it, and it's tiring to keep up.`,
          "Try keeping the same light quality with a cleaner, less airy tone.",
        ],
        badges: [`weight ${round(w, 1)} dB`, `HNR ${round(hnr, 1)} dB`],
        drills: ["hum-into-speech", "awww"],
      };
    }
    return null;
  }
  const heavy = z?.name === "heavy";
  return {
    id: "weight",
    area: "weight",
    kind: "focus",
    severity: heavy ? 0.5 : 0.25,
    title: heavy ? "The voice is carrying some weight" : "Weight is in the middle",
    body: [
      `Weight (the thickness of the voice itself, separate from pitch and resonance) measured ${round(w, 1)} dB — lower is lighter.`,
      "This one overlaps a lot between people, so treat it as your own trend over time rather than a verdict. Lightening it usually comes from thinner, easier fold vibration — not from adding air.",
    ],
    badges: [`weight ${round(w, 1)} dB`],
    drills: ["awww", "yawn-down", "sirens"],
  };
};

const melodyRule: Rule = (r) => {
  const m = val(METRIC_BY_KEY.melody, r);
  if (m === null || m === undefined || m >= 2) return null;
  return {
    id: "melody-flat",
    area: "melody",
    kind: "focus",
    severity: 0.42,
    title: "Melody is a little flat",
    body: [
      `Your in-register melody moved ${round(m, 1)} semitones (with drops out of register removed). Lively, natural speech often lands around 3–4.`,
      "More intonation — rising for emphasis, varying speed — is one of the features listeners link with feminine speech, and it's fun to practice.",
    ],
    badges: [`melody ${round(m, 1)} st`],
    drills: ["overact-phrases", "pitch-emphasis"],
  };
};

const clarityRule: Rule = (r) => {
  const h = r.voice_quality.hnr_db;
  const w = r.weight?.h1a3c_db;
  // the weight rule already covers "light but breathy"
  if (h === null || h >= 10 || (w !== null && w !== undefined && w < 10)) return null;
  return {
    id: "clarity",
    area: "clarity",
    kind: "focus",
    severity: 0.38,
    title: "There's some breathiness in the tone",
    body: [
      `Clarity (HNR) was ${round(h, 1)} dB. Full passages always read lower than a held vowel, so compare this with your own past takes rather than textbook numbers.`,
      "Excess air makes the voice tire faster and can mask what's really happening with weight.",
    ],
    badges: [`HNR ${round(h, 1)} dB`],
    drills: ["hum-into-speech", "breathiness-stepping", "firm-onsets"],
  };
};

const steadinessRule: Rule = (r) => {
  const j = r.voice_quality.jitter_pct;
  const s = r.voice_quality.shimmer_pct;
  if ((j === null || j <= 2) && (s === null || s <= 9)) return null;
  return {
    id: "steadiness",
    area: "steadiness",
    kind: "watch",
    severity: 0.22,
    title: "A little roughness or creak",
    body: [
      `Jitter was ${j === null ? "—" : round(j, 2)}% and shimmer ${s === null ? "—" : round(s, 1)}%. On a read passage these are usually creak at phrase ends or running low on air.`,
    ],
    badges: [`jitter ${j === null ? "—" : round(j, 2)}%`],
    drills: ["lip-trills", "steady-airflow"],
  };
};

const loudnessRule: Rule = (r) => {
  const l = r.intensity.mean_db;
  if (l === null || l >= 55) return null;
  return {
    id: "loudness",
    area: "loudness",
    kind: "watch",
    severity: 0.15,
    title: "On the quiet side",
    body: [
      `Average loudness was ${round(l, 0)} dB. Mic distance changes this a lot, so only worry if it matches how it felt. Speaking very softly can hide habits you'll want to train for real conversations.`,
    ],
    badges: [`${round(l, 0)} dB`],
    drills: ["volume-airflow"],
  };
};

const RULES: Rule[] = [
  registerRule,
  pitchRule,
  resonanceRule,
  weightRule,
  melodyRule,
  clarityRule,
  steadinessRule,
  loudnessRule,
];

// ------------------------------------------------------------- the engine ---
export function buildReport({ recording: r, detail, history, targets }: CoachInput): CoachReport {
  const seed = r.id * 7 + 3;
  const prior = history.filter((h) => h.id !== r.id && chronoKey(h) < chronoKey(r)).sort(byChrono);
  const prev = prior.length ? prior[prior.length - 1] : null;
  const first = prior.length ? prior[0] : null;
  const isFirst = prior.length === 0;

  // 1) rule findings
  let findings = RULES.map((rule) => rule(r, detail)).filter((f): f is Finding => !!f);

  // 2) trends vs the previous take and vs the very first take
  const trendVs = (other: Recording | null): TrendLine[] =>
    other
      ? COACH_METRICS.flatMap((m) => {
          const a = val(m, other);
          const b = val(m, r);
          return a === null || b === null ? [] : [{ metric: m, from: a, to: b, move: movement(m, a, b) }];
        })
      : [];
  const sinceLast = trendVs(prev);
  const sinceStart = first && first.id !== prev?.id ? trendVs(first) : [];

  // a slip since last take nudges that area's finding up (or creates a watch)
  for (const t of sinceLast) {
    if (t.move !== "worse" || t.metric.key === "loudness") continue;
    const f = findings.find((x) => x.area === t.metric.area);
    const line = `${t.metric.label} slipped a little since last take (${show(t.metric, t.from)} → ${show(t.metric, t.to)}). One take is just one data point — keep an eye on it.`;
    if (f) {
      f.severity = Math.min(1, f.severity + 0.08);
      if (!f.body.some((b) => b.startsWith(t.metric.label))) f.body.push(line);
    } else if (
      ["pitch", "f2", "weight", "landed", "melody"].includes(t.metric.key) &&
      !(t.metric.key === "pitch" && t.to >= 165)
    ) {
      findings.push({
        id: `slip-${t.metric.key}`,
        area: t.metric.area,
        kind: "watch",
        severity: 0.2,
        title: `${t.metric.label} dipped since last take`,
        body: [line],
        badges: [showDelta(t.metric, t.to - t.from)],
        drills: defaultDrills(t.metric.area),
      });
    }
  }

  // 3) target voices — "directionally toward your target"
  const prevForTarget = prev;
  const gaps = targetGaps(r, prevForTarget, targets);
  for (const g of gaps) {
    if (g.matched || g.beyond || g.size < 0.35) continue;
    const m = g.metric;
    const sentence = `Your target's ${m.label} is ${show(m, g.target)} — about ${show(m, Math.abs(g.gap))} ${g.towardWord} than this take${
      g.closer === true ? ", and you moved closer since last time 🎯" : g.closer === false ? " (a bit further than last take)" : ""
    }.`;
    const targetSev = 0.3 + 0.35 * Math.min(1, g.size);
    const f = findings.find((x) => x.area === m.area);
    // The target can disagree with the generic default (e.g. a target pitch
    // LOWER than yours). The target wins: it's the user's own goal.
    const againstDefault = m.better !== null && (g.gap > 0) !== (m.better === "up");
    if (againstDefault && g.size < 0.6) continue;
    if (f && !againstDefault) {
      f.severity = Math.max(f.severity, targetSev) + 0.05;
      f.body.push(sentence);
      f.badges.push(`target ${show(m, g.target)}`);
    } else if (!findings.some((x) => x.id === `target-${m.area}`)) {
      if (f && againstDefault) findings = findings.filter((x) => x !== f);
      findings.push({
        id: `target-${m.area}`,
        area: m.area,
        kind: "focus",
        severity: targetSev,
        title: `${m.label}: move ${g.towardWord} toward your target`,
        body: [
          `${m.label} was ${show(m, g.you)} this take. ${sentence}`,
          againstDefault
            ? "That's the opposite of the generic advice — and that's fine. Your target is your goal; aim for it rather than for 'more'."
            : "Matching one aspect at a time is the way to get there.",
        ],
        badges: [`you ${show(m, g.you)}`, `target ${show(m, g.target)}`],
        drills: m.key === "pitch" && g.gap < 0 ? ["base-pitch-anchor", "lip-trills"] : defaultDrills(m.area),
      });
    }
  }

  // 4) the user's stated goal for this take (from the label / note)
  const goals = goalAreas(r);
  let goal: CoachReport["goal"] = null;
  if (goals.length) {
    for (const f of findings) if (goals.includes(f.area)) {
      f.severity = Math.min(1, f.severity + 0.1);
      f.goalMatch = true;
    }
    const a = goals[0];
    const m = AREA_HEADLINE_METRIC[a];
    const t = m ? sinceLast.find((x) => x.metric.key === m.key) : undefined;
    let text = `You said you were working on ${AREA_NAMES[a]}.`;
    if (t && t.move === "better") {
      text += ` ${t.metric.label} went ${show(m!, t.from)} → ${show(m!, t.to)} — that focus is paying off ${pick(IMPROVE_CHEERS, seed)}`;
    } else if (t && t.move === "same") {
      text += ` ${t.metric.label} held about steady (${show(m!, t.to)}). These change in small steps — keep at it.`;
    } else if (t && t.move === "worse") {
      text += ` ${t.metric.label} moved the other way this time (${show(m!, t.from)} → ${show(m!, t.to)}). Focusing hard on one thing often wobbles it at first; that's normal.`;
    } else if (m) {
      text += ` This take measured ${show(m, val(m, r))}.`;
    }
    goal = { areas: goals, text };
  }

  // 5) wins — improvements first, then things that are simply strong
  const wins: Win[] = [];
  const awayFromTarget = (t: TrendLine) => {
    const g = gaps.find((x) => x.metric.key === t.metric.key);
    return !!g && !!t.metric.directional && Math.abs(t.to - g.target) > Math.abs(t.from - g.target);
  };
  for (const t of sinceLast) {
    if (t.move !== "better" || awayFromTarget(t)) continue;
    wins.push({
      area: t.metric.area,
      text: `${t.metric.label}: ${show(t.metric, t.from)} → ${show(t.metric, t.to)} since last take — ${t.metric.better === "up" ? t.metric.upWord : t.metric.downWord}`,
    });
  }
  for (const t of sinceStart) {
    if (t.move !== "better" || awayFromTarget(t) || wins.some((w) => w.area === t.metric.area)) continue;
    wins.push({
      area: t.metric.area,
      text: `${t.metric.label}: ${show(t.metric, t.from)} on your first take → ${show(t.metric, t.to)} now`,
    });
  }
  const strong: [boolean, Area, string][] = [
    [(r.pitch.mean_hz ?? 0) >= 165 && (r.pitch.mean_hz ?? 0) <= 250, "pitch", `Pitch in the feminine zone (${round(r.pitch.mean_hz ?? 0, 0)} Hz)`],
    [zoneOf(F2_ZONES, r.formants.f2_hz)?.name === "bright", "resonance", `Bright resonance (F2 ${round(r.formants.f2_hz ?? 0, 0)} Hz)`],
    [(r.register?.phrases_landed_pct ?? 0) >= 85, "register", `${r.register?.phrases_landed_pct}% of phrase endings stayed in register`],
    [(val(METRIC_BY_KEY.melody, r) ?? 0) >= 3.5, "melody", `Lively in-register melody (${round(val(METRIC_BY_KEY.melody, r) ?? 0, 1)} st)`],
    [zoneOf(WEIGHT_ZONES, r.weight?.h1a3c_db)?.name === "light" && (r.voice_quality.hnr_db ?? 0) >= 10, "weight", "Light vocal weight without getting breathy"],
  ];
  for (const [ok, area, text] of strong) {
    if (ok && !wins.some((w) => w.area === area) && !findings.some((f) => f.area === area && f.kind === "focus")) {
      wins.push({ area, text });
    }
  }
  for (const g of gaps) {
    if (g.matched && !wins.some((w) => w.area === g.metric.area)) {
      wins.push({ area: g.metric.area, text: `${g.metric.label} matches your target voice 🎯` });
    } else if (g.beyond && g.size >= 0.35 && !wins.some((w) => w.area === g.metric.area)) {
      wins.push({ area: g.metric.area, text: `${g.metric.label} is already past your target (${show(g.metric, g.you)} vs ${show(g.metric, g.target)})` });
    }
  }

  // 6) rank: focus findings first, by severity
  findings.sort((a, b) =>
    a.kind === b.kind ? b.severity - a.severity : a.kind === "focus" ? -1 : 1,
  );
  const top = findings[0];
  const lead = top && (top.kind === "focus" || top.severity >= 0.3) ? top : null;
  const next: Finding[] = [];
  for (const f of lead ? findings.slice(1) : findings) {
    if (next.length >= 3) break;
    if (lead && f.area === lead.area) continue;
    if (next.some((n) => n.area === f.area)) continue;
    next.push(f);
  }

  // 7) a short practice plan for before the next take
  const warmups = ["lip-trills", "straw-bubbles", "sirens"];
  const plan: PlanStep[] = [{ title: `Warm up: ${DRILLS[pick(warmups, seed)].title}`, minutes: 2, drillId: pick(warmups, seed) }];
  if (lead) {
    const d = DRILLS[lead.drills[0]];
    if (d && !plan.some((p) => p.drillId === d.id)) plan.push({ title: d.title, minutes: Math.max(4, d.minutes + 1), drillId: d.id });
    const d2 = DRILLS[lead.drills[1]];
    if (d2 && !plan.some((p) => p.drillId === d2.id)) plan.push({ title: d2.title, minutes: d2.minutes, drillId: d2.id });
  }
  if (!lead) {
    // nothing pressing: keep the skill warm with the stated focus (or resonance)
    const id = defaultDrills(goals[0] ?? "resonance")[0];
    plan.push({ title: `Maintenance: ${DRILLS[id].title}`, minutes: 4, drillId: id });
  }
  const sec = next.find((n) => n.kind === "focus");
  if (sec) {
    const d = DRILLS[sec.drills[0]];
    if (d && !plan.some((p) => p.drillId === d.id)) plan.push({ title: d.title, minutes: d.minutes, drillId: d.id });
  }
  plan.push({ title: "Record a fresh take of the same passage", minutes: 2 });

  // 8) context line
  const dates = [...prior.map((p) => p.date), r.date].filter(Boolean).sort();
  const spanDays =
    dates.length > 1
      ? Math.round((Date.parse(dates[dates.length - 1]) - Date.parse(dates[0])) / 864e5)
      : 0;
  const context = isFirst
    ? "This is your first take — your baseline 🌱 Everything from here gets measured against it."
    : `Take ${prior.length + 1} · ${spanDays > 0 ? `${spanDays} day${spanDays === 1 ? "" : "s"} since your first take` : "same day as your first take"}${
        targets.length ? ` · comparing with ${targets.length === 1 ? `“${targets[0].name}”` : `${targets.length} target voices`}` : ""
      }${
        prev && (prev.passage_name || r.passage_name) && prev.passage_name !== r.passage_name
          ? ` · note: a different reading passage than last take, so take small changes with a grain of salt`
          : ""
      }`;

  return {
    greeting: pick(GREETINGS, seed),
    context,
    isFirst,
    goal,
    lead,
    next,
    wins: wins.slice(0, 5),
    sinceLast,
    sinceStart,
    targets: gaps,
    plan,
    healthTip: pick(HEALTH_TIPS, seed + 1),
    closing: pick(CLOSINGS, seed + 2),
  };
}

export const leadSubtitle = (id: number) => pick(LEAD_SUBTITLES, id * 7 + 3);

function defaultDrills(area: Area): string[] {
  switch (area) {
    case "pitch":
      return ["hum-sweet-spot", "base-pitch-anchor"];
    case "resonance":
      return ["small-dog", "resonance-stepping"];
    case "weight":
      return ["awww", "yawn-down"];
    case "register":
      return ["base-pitch-anchor", "hold-last-note"];
    case "melody":
      return ["overact-phrases", "pitch-emphasis"];
    case "clarity":
      return ["hum-into-speech", "breathiness-stepping"];
    case "steadiness":
      return ["lip-trills", "steady-airflow"];
    case "loudness":
      return ["volume-airflow"];
  }
}
