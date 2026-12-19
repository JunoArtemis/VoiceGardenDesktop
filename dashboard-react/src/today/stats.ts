import { today } from "../api";
import type { Goal, GoalMetric, LogEntry, Recording } from "../types";

// Everything the Today tab shows is derived here from the practice log plus the
// things you've saved elsewhere (takes, drill attempts, mimic attempts, answers).

export interface Saved {
  date: string;
  created_at?: string;
  duration_s: number | null;
}

export interface DayInfo {
  date: string;
  /** practice minutes (routines, live practice, takes, drills, mimic, talk) */
  min: number;
  daily: boolean;
  routines: Record<string, number>;
  items: { label: string; kind: string; min?: number }[];
  feel: number[];
  tags: string[];
  monitor?: { speak_s: number; above_pct: number | null; median_hz: number | null };
}

export interface Activity {
  days: Map<string, DayInfo>;
  takes: Recording[];
  log: LogEntry[];
  scores: { date: string; score: number }[];
}

const dayOf = (s: Saved) => (s.created_at ? today(new Date(s.created_at)) : s.date);

export function buildActivity(
  log: LogEntry[],
  takes: Recording[],
  extra: { label: string; kind: string; items: Saved[]; perItemS: number }[],
  scored: (Saved & { score: number | null })[] = [],
): Activity {
  const days = new Map<string, DayInfo>();
  const get = (d: string) => {
    let x = days.get(d);
    if (!x) {
      x = { date: d, min: 0, daily: false, routines: {}, items: [], feel: [], tags: [] };
      days.set(d, x);
    }
    return x;
  };
  for (const e of log) {
    const d = get(e.date);
    const m = (e.dur_s || 0) / 60;
    if (e.kind === "routine") {
      d.min += m;
      const id = String(e.data.routine ?? e.name);
      d.routines[id] = (d.routines[id] ?? 0) + 1;
      if (e.data.daily) d.daily = true;
      d.items.push({ label: e.name, kind: "routine", min: m });
    } else if (e.kind === "practice") {
      d.min += m;
      if (!e.data.in_routine) d.items.push({ label: e.name, kind: "practice", min: m });
    } else if (e.kind === "checkin") {
      const f = Number(e.data.feel);
      if (f >= 1 && f <= 5) d.feel.push(f);
      if (Array.isArray(e.data.tags)) d.tags.push(...(e.data.tags as string[]));
    } else if (e.kind === "monitor") {
      const prev = d.monitor;
      const sp = Number(e.data.speak_s ?? e.dur_s) || 0;
      // several computers: keep the one that heard the most
      if (!prev || sp > prev.speak_s)
        d.monitor = {
          speak_s: sp,
          above_pct: (e.data.above_pct as number | null) ?? null,
          median_hz: (e.data.median_hz as number | null) ?? null,
        };
    }
  }
  for (const t of takes) {
    const d = get(t.date);
    const m = (t.duration_s ?? 30) / 60;
    d.min += m;
    d.items.push({ label: t.label || "Take", kind: "take", min: m });
  }
  for (const g of extra) {
    const per = new Map<string, number>();
    for (const it of g.items) {
      const k = dayOf(it);
      per.set(k, (per.get(k) ?? 0) + 1);
      get(k).min += Math.max(g.perItemS, it.duration_s ?? 0) / 60;
    }
    for (const [k, n] of per) get(k).items.push({ label: n > 1 ? `${g.label} ×${n}` : g.label, kind: g.kind });
  }
  const scores = scored.filter((s) => s.score != null).map((s) => ({ date: dayOf(s), score: s.score as number }));
  return { days, takes, log, scores };
}

export const practiced = (d: DayInfo | undefined) => !!d && (d.min >= 1 || d.daily || d.items.length > 0);

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return today(new Date(y, m - 1, d + n));
}

/** Days in a row (ending today, or yesterday if today isn't done yet) that pass `ok`. */
export function streak(days: Map<string, DayInfo>, ok: (d: DayInfo | undefined) => boolean): { now: number; best: number; todayDone: boolean } {
  const t = today();
  const todayDone = ok(days.get(t));
  let n = 0;
  let d = todayDone ? t : addDays(t, -1);
  while (ok(days.get(d))) {
    n++;
    d = addDays(d, -1);
  }
  // best ever
  const dates = [...days.keys()].filter((k) => ok(days.get(k))).sort();
  let best = 0;
  let run = 0;
  let prev = "";
  for (const k of dates) {
    run = prev && addDays(prev, 1) === k ? run + 1 : 1;
    best = Math.max(best, run);
    prev = k;
  }
  return { now: n, best: Math.max(best, n), todayDone };
}

/** Monday of the week holding `date`. */
export function weekStart(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const dow = (dt.getDay() + 6) % 7;
  return addDays(date, -dow);
}

const median = (xs: number[]) => {
  const s = xs.filter((x) => isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : null;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export interface Series {
  key: string;
  label: string;
  unit: string;
  /** "up" = higher is better, "down" = lower is better, null = neither */
  better: "up" | "down" | null;
  /** oldest → newest, one per week (null = no data that week) */
  weeks: (number | null)[];
  digits?: number;
  help: string;
}

export const WEEKS = 8;

/** Weekly series for the Changes section (last 8 weeks, this week last). */
export function weeklySeries(a: Activity, floorHz: number): Series[] {
  const thisWeek = weekStart(today());
  const starts = Array.from({ length: WEEKS }, (_, i) => addDays(thisWeek, -7 * (WEEKS - 1 - i)));
  const idx = (date: string) => {
    const w = weekStart(date);
    return starts.indexOf(w);
  };
  const buckets = <T,>() => starts.map(() => [] as T[]);
  const mins = starts.map(() => 0);
  const daysP = starts.map(() => 0);
  const feel = buckets<number>();
  const talk = buckets<number>();
  const above = buckets<number>();
  for (const [date, d] of a.days) {
    const i = idx(date);
    if (i < 0) continue;
    mins[i] += d.min;
    if (practiced(d)) daysP[i] += 1;
    feel[i].push(...d.feel);
    if (d.monitor) {
      talk[i].push(d.monitor.speak_s / 60);
      if (d.monitor.above_pct != null) above[i].push(d.monitor.above_pct);
    }
  }
  const pitch = buckets<number>();
  const f2 = buckets<number>();
  const weight = buckets<number>();
  const endings = buckets<number>();
  for (const t of a.takes) {
    const i = idx(t.date);
    if (i < 0) continue;
    if (t.pitch?.median_hz) pitch[i].push(t.pitch.median_hz);
    if (t.formants?.f2_hz) f2[i].push(t.formants.f2_hz);
    if (t.weight?.h1a3c_db != null) weight[i].push(t.weight.h1a3c_db);
    const e = (t.register as { endings_ok_pct?: number | null } | undefined)?.endings_ok_pct;
    if (e != null) endings[i].push(e);
  }
  const drillScores = buckets<number>();
  const lighten = buckets<number>();
  const bright = buckets<number>();
  for (const e of a.log) {
    const i = idx(e.date);
    if (i < 0 || e.kind !== "practice") continue;
    if (e.data.drill === "lighten" && typeof e.data.in_zone_s === "number") lighten[i].push(e.data.in_zone_s);
    if (e.data.drill === "bright" && typeof e.data.in_zone_pct === "number") bright[i].push(e.data.in_zone_pct);
  }
  for (const s of a.scores) {
    const i = idx(s.date);
    if (i >= 0) drillScores[i].push(s.score);
  }
  void floorHz;
  return [
    { key: "min", label: "Practice", unit: "min", better: "up", weeks: mins.map((m) => Math.round(m)), help: "Minutes of practice that week: routines, live drills, takes, mimic and talk." },
    { key: "days", label: "Days", unit: "of 7", better: "up", weeks: daysP, help: "How many days that week you practiced at all." },
    { key: "pitch", label: "Pitch", unit: "Hz", better: null, weeks: pitch.map(median), help: "Typical speaking pitch in that week's takes (median)." },
    { key: "f2", label: "Resonance", unit: "Hz", better: "up", weeks: f2.map(median), help: "F2 in that week's takes. Higher = brighter, smaller-sounding." },
    { key: "weight", label: "Weight", unit: "dB", better: "down", weeks: weight.map(median), digits: 1, help: "Vocal weight in that week's takes. Lower = lighter." },
    { key: "endings", label: "Endings", unit: "%", better: "up", weeks: endings.map((x) => (x.length ? Math.round(median(x)!) : null)), help: "How many phrase endings held up (didn't drop) in that week's takes." },
    { key: "melody", label: "Intonation", unit: "/100", better: "up", weeks: drillScores.map((x) => (x.length ? Math.round(mean(x)!) : null)), help: "Average shape-match score in the intonation drills." },
    { key: "lighten", label: "Lighten", unit: "s", better: "up", weeks: lighten.map((x) => (x.length ? Math.round(mean(x)! * 10) / 10 : null)), digits: 1, help: "Average seconds under your weight target in Lighten." },
    { key: "bright", label: "Bright", unit: "%", better: "up", weeks: bright.map((x) => (x.length ? Math.round(mean(x)!) : null)), help: "Average % of talking above your resonance target in Bright." },
    { key: "feel", label: "Feel", unit: "/5", better: "up", weeks: feel.map((x) => (x.length ? Math.round(mean(x)! * 10) / 10 : null)), digits: 1, help: "How your voice felt at check-ins (1 rough – 5 great)." },
    { key: "talk", label: "Everyday", unit: "min/day", better: null, weeks: talk.map((x) => (x.length ? Math.round(mean(x)!) : null)), help: "Everyday monitor: minutes of voice it heard per day." },
    { key: "above", label: "Above floor", unit: "%", better: "up", weeks: above.map((x) => (x.length ? Math.round(mean(x)!) : null)), help: "Everyday monitor: % of your everyday voice that stayed above your floor." },
  ];
}

// ---------------------------------------------------------------- goals ---
export const METRICS: Record<GoalMetric, { label: string; unit: string; better: "up" | "down"; step: number; help: string }> = {
  pitch: { label: "Pitch", unit: "Hz", better: "up", step: 5, help: "typical pitch in your last 3 takes" },
  f2: { label: "Resonance (F2)", unit: "Hz", better: "up", step: 10, help: "F2 in your last 3 takes" },
  weight: { label: "Weight", unit: "dB", better: "down", step: 0.5, help: "weight in your last 3 takes (lower = lighter)" },
  endings: { label: "Endings held", unit: "%", better: "up", step: 5, help: "phrase endings that held up, last 3 takes" },
  melody: { label: "Melody", unit: "st", better: "up", step: 0.5, help: "in-register pitch movement, last 3 takes" },
};

export function metricNow(takes: Recording[], m: GoalMetric): number | null {
  const recent = [...takes].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 3);
  const pick = (t: Recording): number | null | undefined =>
    m === "pitch"
      ? t.pitch?.median_hz
      : m === "f2"
        ? t.formants?.f2_hz
        : m === "weight"
          ? t.weight?.h1a3c_db
          : m === "endings"
            ? (t.register as { endings_ok_pct?: number | null } | undefined)?.endings_ok_pct
            : t.register?.in_register_semitones_sd;
  const v = recent.map(pick).filter((x): x is number => typeof x === "number");
  return v.length ? median(v) : null;
}

export interface GoalProgress {
  label: string;
  now: string;
  pct: number;
  met: boolean;
}

export function goalProgress(g: Goal, a: Activity): GoalProgress {
  const t = today();
  if (g.kind === "days") {
    const ws = weekStart(t);
    let n = 0;
    for (let i = 0; i < 7; i++) if (practiced(a.days.get(addDays(ws, i)))) n++;
    const target = g.target ?? 5;
    return { label: `Practice ${target} days a week`, now: `${n} so far this week`, pct: Math.min(100, (n / target) * 100), met: n >= target };
  }
  if (g.kind === "minutes") {
    const m = Math.round(a.days.get(t)?.min ?? 0);
    const target = g.target ?? 10;
    return { label: `${target} minutes a day`, now: `${m} today`, pct: Math.min(100, (m / target) * 100), met: m >= target };
  }
  if (g.kind === "metric" && g.metric) {
    const M = METRICS[g.metric];
    const now = metricNow(a.takes, g.metric);
    const target = g.target ?? 0;
    const start = g.start ?? null;
    const met = now != null && (M.better === "up" ? now >= target : now <= target);
    let pct = met ? 100 : 0;
    if (!met && now != null && start != null && start !== target) pct = Math.max(0, Math.min(99, ((now - start) / (target - start)) * 100));
    const fmt = (v: number) => (M.step < 1 ? v.toFixed(1) : String(Math.round(v)));
    return {
      label: `${M.label} ${M.better === "up" ? "≥" : "≤"} ${fmt(target)} ${M.unit}`,
      now: now == null ? "no takes yet" : `now ${fmt(now)} ${M.unit}${start != null ? ` (started at ${fmt(start)})` : ""}`,
      pct,
      met,
    };
  }
  return { label: g.text || "Goal", now: g.done ? `done ${g.done}` : "", pct: g.done ? 100 : 0, met: !!g.done };
}

// ------------------------------------------------------------ milestones ---
export function milestones(a: Activity, dailyStreakBest: number): { label: string; got: boolean }[] {
  const all = [...a.days.values()];
  const dailies = all.filter((d) => d.daily).length;
  const daysPracticed = all.filter(practiced).length;
  const routines = all.reduce((n, d) => n + Object.values(d.routines).reduce((x, y) => x + y, 0), 0);
  const totalMin = all.reduce((n, d) => n + d.min, 0);
  return [
    { label: "First daily", got: dailies >= 1 },
    { label: "3-day streak", got: dailyStreakBest >= 3 },
    { label: "7-day streak", got: dailyStreakBest >= 7 },
    { label: "30-day streak", got: dailyStreakBest >= 30 },
    { label: "10 days practiced", got: daysPracticed >= 10 },
    { label: "50 days practiced", got: daysPracticed >= 50 },
    { label: "100 routines", got: routines >= 100 },
    { label: "10 hours", got: totalMin >= 600 },
  ];
}

/** Gentle rest suggestion: recent check-ins say the voice is tired, strained or sick. */
export function needsRest(a: Activity): boolean {
  const t = today();
  const recent = [t, addDays(t, -1), addDays(t, -2)].map((d) => a.days.get(d)).filter(Boolean) as DayInfo[];
  let bad = 0;
  for (const d of recent) {
    bad += d.tags.filter((x) => x === "strained" || x === "sick").length;
    bad += d.feel.filter((f) => f <= 1).length;
  }
  return bad >= 2;
}
