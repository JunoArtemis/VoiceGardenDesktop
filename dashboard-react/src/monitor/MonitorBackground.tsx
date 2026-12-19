import { useEffect, useState } from "react";
import * as api from "../api";
import { desktop, type MonitorDay } from "../desktop";
import { LiveEngine } from "../live/engine";

// The everyday monitor runs in a hidden desktop window (#/monitor-bg). It listens through
// the mic, keeps only numbers (nothing is recorded), and adds them up per day:
// how long you talked, your typical pitch, how much of it sat above your floor,
// resonance and weight. Every 10 minutes it saves the day so far into the practice log.
// If your pitch has stayed under your floor for a while it can send a gentle nudge.

const BIN_LO = 55; // Hz
const BINS = 4 * 12 * 4; // quarter-semitone bins over 4 octaves
const binOf = (hz: number) => Math.max(0, Math.min(BINS - 1, Math.round(4 * 12 * Math.log2(hz / BIN_LO))));
const hzOf = (b: number) => BIN_LO * 2 ** (b / 48);
const NUDGE_GAP_MS = 10 * 60 * 1000;
const STORE = "vg-monitor-day";

interface Acc {
  date: string;
  speak_s: number;
  above_s: number;
  bins: number[];
  f2_sum: number;
  f2_n: number;
  w_sum: number;
  w_n: number;
  on_s: number;
  nudges: number;
}

const fresh = (date: string): Acc => ({ date, speak_s: 0, above_s: 0, bins: new Array(BINS).fill(0), f2_sum: 0, f2_n: 0, w_sum: 0, w_n: 0, on_s: 0, nudges: 0 });

function load(date: string): Acc {
  try {
    const a = JSON.parse(localStorage.getItem(STORE) || "null") as Acc | null;
    if (a && a.date === date && Array.isArray(a.bins) && a.bins.length === BINS) return a;
  } catch {
    /* start over */
  }
  return fresh(date);
}

function summary(a: Acc, nowHz: number | null): MonitorDay {
  const total = a.bins.reduce((x, y) => x + y, 0);
  let median: number | null = null;
  if (total > 0) {
    let c = 0;
    for (let b = 0; b < BINS; b++) {
      c += a.bins[b];
      if (c >= total / 2) {
        median = Math.round(hzOf(b));
        break;
      }
    }
  }
  return {
    date: a.date,
    speak_s: Math.round(a.speak_s),
    median_hz: median,
    above_pct: a.speak_s >= 10 ? Math.round((a.above_s / a.speak_s) * 100) : null,
    f2: a.f2_n >= 5 ? Math.round(a.f2_sum / a.f2_n) : null,
    weight: a.w_n >= 5 ? Math.round((a.w_sum / a.w_n) * 10) / 10 : null,
    on_min: Math.round(a.on_s / 60),
    nudges: a.nudges,
    now_hz: nowHz,
  };
}

export function MonitorBackground() {
  const [status, setStatus] = useState("starting…");
  useEffect(() => {
    document.title = "Voice Garden monitor";
    let eng: LiveEngine | null = null;
    let stopped = false;
    let acc = load(api.today());
    let floor = 165;
    let nudgesOn = true;
    let nudgeMin = 2;
    let lastNudge = 0;
    let lastT = 0;
    let lastSave = 0;
    let lastWall = performance.now();
    // rolling window for nudges: [t, voiced seconds, seconds below floor]
    const recent: { t: number; v: number; low: number }[] = [];

    const readSettings = () =>
      api
        .getSettings()
        .then((s) => {
          floor = s.register_floor || floor;
          nudgesOn = s.monitor_nudges !== false;
          nudgeMin = s.monitor_nudge_minutes || 2;
        })
        .catch(() => {});

    // the running totals are kept locally every tick; the practice log (which syncs)
    // gets the day so far every 10 minutes, at midnight and when the monitor stops
    const save = (force = false) => {
      try {
        localStorage.setItem(STORE, JSON.stringify(acc));
      } catch {
        /* full */
      }
      const now = Date.now();
      if (!force && now - lastSave < 10 * 60_000) return;
      lastSave = now;
      const s = summary(acc, null);
      if (acc.speak_s >= 5)
        return api
          .upsertMonitorDay(acc.date, { dur_s: s.speak_s, data: { ...s, now_hz: undefined, floor_hz: floor } })
          .then(() => true)
          .catch(() => false);
    };
    // the desktop app calls this before it closes the monitor window
    (window as unknown as { __vgFlush?: () => Promise<boolean> | undefined }).__vgFlush = () => save(true);

    const tick = () => {
      if (!eng) return;
      const wall = performance.now();
      const dWall = Math.min(10, (wall - lastWall) / 1000);
      lastWall = wall;
      const day = api.today();
      if (day !== acc.date) {
        save(true);
        acc = fresh(day);
      }
      acc.on_s += dWall;
      let v = 0;
      let low = 0;
      for (const s of eng.snaps) {
        if (s.t <= lastT) continue;
        const dt = Math.min(0.6, s.t - lastT || 0.6);
        lastT = s.t;
        if (!s.voiced || !s.f0) continue;
        v += dt;
        acc.speak_s += dt;
        acc.bins[binOf(s.f0)] += dt;
        if (s.f0 >= floor) acc.above_s += dt;
        else low += dt;
        if (s.f2 != null) {
          acc.f2_sum += s.f2;
          acc.f2_n += 1;
        }
        if (s.h1a3c != null) {
          acc.w_sum += s.h1a3c;
          acc.w_n += 1;
        }
      }
      const nowMs = Date.now();
      recent.push({ t: nowMs, v, low });
      while (recent.length && recent[0].t < nowMs - nudgeMin * 60_000) recent.shift();
      const rv = recent.reduce((a, r) => a + r.v, 0);
      const rl = recent.reduce((a, r) => a + r.low, 0);
      // a nudge needs real talking (a quarter of the window), mostly under the floor
      if (nudgesOn && rv >= nudgeMin * 15 && rl / rv >= 0.6 && nowMs - lastNudge > NUDGE_GAP_MS) {
        lastNudge = nowMs;
        acc.nudges += 1;
        desktop()?.notify?.("Pitch check", `You've been under your floor (${Math.round(floor)} Hz) for a bit. Float it back up?`, "today");
      }
      const nowHz = eng.recent("f0", 4, 3);
      const s = summary(acc, nowHz);
      desktop()?.monitor?.report(s);
      setStatus(`listening · ${Math.round(acc.speak_s / 60)} min of voice today`);
      save();
    };

    (async () => {
      await readSettings();
      try {
        const e = new LiveEngine({ everyMs: 600, quietDb: -52 });
        await e.open();
        if (stopped) {
          e.close();
          return;
        }
        eng = e;
        setStatus("listening");
      } catch (x) {
        setStatus(`mic unavailable: ${x instanceof Error ? x.message : x}`);
      }
    })();
    const t = window.setInterval(tick, 5000);
    const st = window.setInterval(readSettings, 5 * 60_000);
    const onUnload = () => save(true);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      stopped = true;
      window.clearInterval(t);
      window.clearInterval(st);
      window.removeEventListener("beforeunload", onUnload);
      save(true);
      eng?.close();
    };
  }, []);
  return <p style={{ fontFamily: "system-ui", padding: 16 }}>Voice Garden monitor: {status}</p>;
}
