import { ArrowUpRight, Feather, Mic, Signal, Square, SunMedium, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import type { PracticeTargets } from "../types";
import { Help } from "../components/Help";
import type { LiveEngine } from "./engine";
import { COLORS, useLiveCanvas, type Baseline } from "./shared";

// Weight and resonance drills with live targets:
//   Lighten — hold a note and keep the weight under your target
//   Slide   — start low and heavy, slide up and let it go light
//   Steps   — Sumi's resonance stepping: a ladder of brighter F2 rungs, pitch held
//   Bright  — talk while keeping resonance (F2) above your target

export type TargetDrillId = "lighten" | "slide" | "steps" | "bright";
export const TARGET_DRILLS: { id: TargetDrillId; name: string; Icon: LucideIcon; how: string; help: string }[] = [
  {
    id: "lighten",
    name: "Lighten",
    Icon: Feather,
    how: "Hum or hold “ah” on one comfy note. Make it easier and easier, never airy, and keep the needle under the line without letting the note rise.",
    help: "Holding a note and letting it get less and less effortful is one of the simplest ways to train weight (Sumi's covert practice). The score is how long you stay under your target: 10 seconds total wins. The teal line is your pitch. Time only counts while you stay within 2 semitones of the note you started on, because going higher makes any voice read lighter without changing the weight itself. Breathiness can fake a light reading too, so keep the tone clear.",
  },
  {
    id: "slide",
    name: "Slide",
    Icon: ArrowUpRight,
    how: "Start low and a bit heavy, then slide up slowly and let the voice go lighter as it rises. Stop when you're done.",
    help: "Heavy-to-light slides teach the feeling of shedding weight as pitch rises. It compares the weight in the first third of your slide with the last third. Lightening by 2 dB or more is a good slide.",
  },
  {
    id: "steps",
    name: "Steps",
    Icon: Signal,
    how: "Hold one vowel (“ee” or “ih”) on one pitch. After a short calibration, brighten in small steps, pausing on each rung. Don't slide, and don't change pitch.",
    help: "Resonance stepping from Sumi's wiki. Each rung is about 4% brighter (higher F2) than your starting point, and lights up after you hold it for a moment. The classic mistakes are changing pitch and going buzzy or overbright. The teal line is your pitch: keep it inside the band around the note you calibrated on (you'll get a warning if it leaves). When you reach the top, tone it back to a balanced spot.",
  },
  {
    id: "bright",
    name: "Bright",
    Icon: SunMedium,
    how: "Talk or read for a minute. Keep your resonance above the line, so the dot stays in the pink.",
    help: "Your resonance (F2, over the last 3 seconds of voice) against your target while you actually speak. Different vowels move F2 a lot, so it's the average that matters. The teal line is your pitch: if resonance only climbs when pitch does, you're brightening with pitch rather than with the mouth and tongue. Smile slightly, tongue forward, voice toward the front.",
  },
];

const RUNGS = [1.04, 1.08, 1.12, 1.16, 1.2];
const trimmed = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const lo = Math.floor(s.length * 0.2);
  const m = s.slice(lo, Math.max(lo + 1, s.length - lo));
  return m.reduce((a, b) => a + b, 0) / m.length;
};
const semis = (a: number, b: number) => 12 * Math.log2(a / b);
/** semitones either side of "your note" that still count as holding it */
const PITCH_BAND = 2;
export const PITCH_COLOR = "#3f9fb0";

/** Trimmed mean of a field over the last `secs` of voiced snapshots (null if too few). */
function window_(e: LiveEngine, field: "f2" | "h1a3c" | "f0", secs: number, minN = 3, from = -Infinity): number | null {
  const cut = Math.max(e.latestT - secs, from);
  const xs = e.snaps.filter((s) => s.t >= cut && s.voiced && s[field] != null).map((s) => s[field] as number);
  return xs.length >= minN ? trimmed(xs) : null;
}

export interface TargetResult {
  drill: TargetDrillId;
  ok: boolean;
  headline: string;
  lines: string[];
  dur_s: number;
  data: Record<string, number | boolean | null>;
}

function Trace({
  engine,
  field,
  from,
  target,
  better,
  rungs,
  lit = 0,
  pitchRef = null,
}: {
  engine: LiveEngine | null;
  lit?: number;
  /** the note to hold (Hz): drawn as a band of ±PITCH_BAND semitones */
  pitchRef?: number | null;
  field: "h1a3c" | "f2";
  from: number;
  target: number | null;
  better: "below" | "above";
  rungs?: number[];
}) {
  const ref = useLiveCanvas(
    (g, w, h) => {
      if (!engine) return;
      const end = Math.max(engine.latestT, from + 12);
      const start = end - Math.max(12, Math.min(60, end - from));
      const pts = engine.snaps.filter((s) => s.t >= Math.max(start, from) && s.voiced && s[field] != null);
      const vals = pts.map((s) => s[field] as number);
      const refs = [...vals, ...(target != null ? [target] : []), ...(rungs ?? [])];
      const pad = field === "f2" ? 120 : 2.5;
      const lo = refs.length ? Math.min(...refs) - pad : field === "f2" ? 1100 : 0;
      const hi = refs.length ? Math.max(...refs) + pad : field === "f2" ? 2200 : 20;
      const padL = 46;
      const padR = 46; // the pitch axis
      const x = (t: number) => padL + ((t - start) / (end - start)) * (w - padL - padR);
      const y = (v: number) => h - 8 - ((v - lo) / (hi - lo || 1)) * (h - 16);
      g.font = "11px ui-rounded, system-ui, sans-serif";
      g.textBaseline = "middle";
      g.fillStyle = COLORS.soft;
      const unit = field === "f2" ? "Hz" : "dB";
      for (const v of [lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15]) {
        g.strokeStyle = COLORS.grid;
        g.beginPath();
        g.moveTo(padL, y(v));
        g.lineTo(w - padR, y(v));
        g.stroke();
        g.fillText(`${field === "f2" ? Math.round(v) : v.toFixed(1)}`, 4, y(v));
      }
      g.fillText(unit, 4, 10);

      // second axis: pitch (log scale, at least 8 semitones tall so a steady note looks steady)
      const ppts = engine.snaps.filter((s) => s.t >= Math.max(start, from) && s.voiced && s.f0);
      const pref = [...ppts.map((s) => s.f0 as number), ...(pitchRef ? [pitchRef * 2 ** (-PITCH_BAND / 12), pitchRef * 2 ** (PITCH_BAND / 12)] : [])];
      let plo = pref.length ? Math.min(...pref) : 160;
      let phi = pref.length ? Math.max(...pref) : 260;
      if (semis(phi, plo) < 8) {
        const mid = Math.sqrt(plo * phi);
        plo = mid * 2 ** (-4 / 12);
        phi = mid * 2 ** (4 / 12);
      }
      plo *= 2 ** (-1 / 12);
      phi *= 2 ** (1 / 12);
      const py = (f: number) => h - 8 - (Math.log2(f / plo) / Math.log2(phi / plo)) * (h - 16);
      g.fillStyle = PITCH_COLOR;
      g.textAlign = "right";
      for (const k of [0.15, 0.5, 0.85]) {
        const f = plo * (phi / plo) ** k;
        g.fillText(`${Math.round(f)}`, w - 4, py(f));
      }
      g.fillText("Hz", w - 4, 10);
      g.textAlign = "left";
      if (pitchRef) {
        g.fillStyle = "rgba(63,159,176,0.13)";
        const top = py(pitchRef * 2 ** (PITCH_BAND / 12));
        g.fillRect(padL, top, w - padL - padR, py(pitchRef * 2 ** (-PITCH_BAND / 12)) - top);
        g.setLineDash([3, 4]);
        g.strokeStyle = "rgba(63,159,176,0.7)";
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(padL, py(pitchRef));
        g.lineTo(w - padR, py(pitchRef));
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = PITCH_COLOR;
        g.fillText("your note", padL + 4, top - 7);
      }
      if (target != null) {
        g.fillStyle = "rgba(255,182,213,0.25)";
        if (better === "below") g.fillRect(padL, y(target), w - padL - padR, h - 8 - y(target));
        else g.fillRect(padL, 8, w - padL - padR, y(target) - 8);
        g.setLineDash([6, 4]);
        g.strokeStyle = COLORS.women;
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(padL, y(target));
        g.lineTo(w - padR, y(target));
        g.stroke();
        g.setLineDash([]);
      }
      (rungs ?? []).forEach((r, i) => {
        g.strokeStyle = i < lit ? "rgba(240,143,191,0.7)" : "rgba(168,139,232,0.35)";
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(padL, y(r));
        g.lineTo(w - padR - 36, y(r));
        g.stroke();
        g.fillStyle = i < lit ? "#e2589d" : COLORS.soft;
        g.textAlign = "right";
        g.fillText(`+${Math.round((RUNGS[i] - 1) * 100)}%`, w - padR - 4, y(r));
        g.textAlign = "left";
      });
      // pitch: a thinner smoothed line under the main one
      g.strokeStyle = PITCH_COLOR;
      g.lineWidth = 2;
      g.lineJoin = "round";
      g.beginPath();
      {
        let firstP = true;
        let prevP = -Infinity;
        for (const s of ppts) {
          const win = ppts.filter((q) => q.t > s.t - 1.5 && q.t <= s.t).map((q) => q.f0 as number);
          if (win.length < 3) continue;
          const v = trimmed(win);
          if (firstP || s.t - prevP > 0.9) g.moveTo(x(s.t), py(v));
          else g.lineTo(x(s.t), py(v));
          firstP = false;
          prevP = s.t;
        }
      }
      g.stroke();
      // raw readings as faint dots, a 1.5 s smoothed line on top
      g.fillStyle = "rgba(226,88,157,0.25)";
      for (const s of pts) {
        g.beginPath();
        g.arc(x(s.t), y(s[field] as number), 2.2, 0, Math.PI * 2);
        g.fill();
      }
      g.strokeStyle = COLORS.live;
      g.lineWidth = 3;
      g.lineJoin = "round";
      g.beginPath();
      let first = true;
      let prevT = -Infinity;
      for (const s of pts) {
        const win = pts.filter((q) => q.t > s.t - 1.5 && q.t <= s.t).map((q) => q[field] as number);
        if (win.length < 3) continue;
        const v = trimmed(win);
        // lift the pen across pauses so silence doesn't draw a line
        if (first || s.t - prevT > 0.9) g.moveTo(x(s.t), y(v));
        else g.lineTo(x(s.t), y(v));
        first = false;
        prevT = s.t;
      }
      g.stroke();
    },
    engine ? engine.subscribe.bind(engine) : null,
    [engine, field, from, target, better, rungs?.join(","), lit, pitchRef],
  );
  return (
    <>
      <canvas ref={ref} className="lv-canvas lv-target-trace" aria-label={field === "f2" ? "Resonance and pitch over time" : "Weight and pitch over time"} />
      <div className="tg-legend" aria-hidden>
        <span><i style={{ background: COLORS.live }} />{field === "f2" ? "resonance (left)" : "weight (left)"}</span>
        <span><i style={{ background: PITCH_COLOR }} />pitch (right){pitchRef ? " · band = your note" : ""}</span>
      </div>
    </>
  );
}

export function TargetDrill({
  id,
  engine,
  ensureMic,
  targets,
  onTargets,
  onResult,
  inRoutine = false,
}: {
  id: TargetDrillId;
  engine: LiveEngine | null;
  ensureMic: () => Promise<LiveEngine | null>;
  targets: { weight: number; f2: number };
  onTargets?: (t: { weight?: number; f2?: number }) => void;
  onResult?: (r: TargetResult) => void;
  /** inside a routine: the routine counts the time, this entry only keeps the result */
  inRoutine?: boolean;
}) {
  const d = TARGET_DRILLS.find((x) => x.id === id)!;
  const [phase, setPhase] = useState<"idle" | "calibrate" | "run">("idle");
  const [from, setFrom] = useState(0);
  const [result, setResult] = useState<TargetResult | null>(null);
  const [, tick] = useState(0);
  const st = useRef({ inZone: 0, voiced: 0, held: 0, lit: 0, baseF2: 0, basePitch: 0, best: NaN, warn: false, offPitch: 0, startWall: 0, lastVoice: 0 });
  const loop = useRef(0);
  useEffect(() => () => window.clearInterval(loop.current), []);
  useEffect(() => {
    setPhase("idle");
    setResult(null);
    window.clearInterval(loop.current);
  }, [id]);

  const field = id === "lighten" || id === "slide" ? "h1a3c" : "f2";
  const target = field === "h1a3c" ? targets.weight : targets.f2;
  const better = field === "h1a3c" ? "below" : "above";

  function finish(eng: LiveEngine, t0: number) {
    window.clearInterval(loop.current);
    setPhase("idle");
    const S = st.current;
    const dur = Math.round((performance.now() - S.startWall) / 100) / 10;
    let r: TargetResult;
    if (id === "lighten") {
      const ok = S.inZone >= 10;
      r = {
        drill: id,
        ok,
        headline: ok ? "Light and steady. Nice." : `${S.inZone.toFixed(1)} s under the line`,
        lines: [
          `lightest ${isFinite(S.best) ? S.best.toFixed(1) : "—"} dB on your note (target ${target.toFixed(1)})`,
          ...(S.offPitch >= 0.5
            ? [`${S.offPitch.toFixed(1)} s were light only because the note moved, so they didn't count. Stay on your note and ease the effort instead.`]
            : []),
          ...(ok ? [] : ["Ease off a little more each breath. Lighter, not airier."]),
        ],
        dur_s: dur,
        data: {
          in_zone_s: Math.round(S.inZone * 10) / 10,
          lightest_db: isFinite(S.best) ? Math.round(S.best * 10) / 10 : null,
          target_db: target,
          base_pitch: S.basePitch ? Math.round(S.basePitch) : null,
          off_pitch_s: Math.round(S.offPitch * 10) / 10,
        },
      };
    } else if (id === "slide") {
      const pts = eng.snaps.filter((s) => s.t >= t0 && s.voiced && s.h1a3c != null && s.f0);
      if (pts.length < 6) {
        r = { drill: id, ok: false, headline: "Too short to measure", lines: ["Slide for a few seconds."], dur_s: dur, data: {} };
      } else {
        const a = pts[0].t;
        const b = pts[pts.length - 1].t;
        const third = (b - a) / 3;
        const wStart = trimmed(pts.filter((p) => p.t <= a + third).map((p) => p.h1a3c as number));
        const wEnd = trimmed(pts.filter((p) => p.t >= b - third).map((p) => p.h1a3c as number));
        const f0s = pts.map((p) => p.f0 as number);
        const rise = semis(Math.max(...f0s), Math.min(...f0s));
        const drop = wStart - wEnd;
        const ok = drop >= 2;
        r = {
          drill: id,
          ok,
          headline: ok ? `Lightened by ${drop.toFixed(1)} dB` : drop > 0 ? `Lightened a little (${drop.toFixed(1)} dB)` : "Got heavier on the way up",
          lines: [
            `${wStart.toFixed(1)} → ${wEnd.toFixed(1)} dB over ${rise.toFixed(0)} semitones`,
            ...(ok ? [] : ["Let the voice thin out as it climbs. Less push at the top, not more."]),
          ],
          dur_s: dur,
          data: { start_db: Math.round(wStart * 10) / 10, end_db: Math.round(wEnd * 10) / 10, drop_db: Math.round(drop * 10) / 10, rise_st: Math.round(rise) },
        };
      }
    } else if (id === "steps") {
      const ok = S.lit >= RUNGS.length;
      r = {
        drill: id,
        ok,
        headline: ok ? "All the way up. Now tone it back to balanced." : `${S.lit} of ${RUNGS.length} rungs`,
        lines: [
          S.baseF2 ? `F2 ${Math.round(S.baseF2)} → ${isFinite(S.best) ? Math.round(S.best) : "—"} Hz (+${isFinite(S.best) ? Math.round(((S.best - S.baseF2) / S.baseF2) * 100) : 0}%)` : "no calibration",
          ...(S.warn ? ["Your pitch moved. Keep the note the same and change only the brightness."] : []),
        ],
        dur_s: dur,
        data: { rungs: S.lit, base_f2: Math.round(S.baseF2) || null, best_f2: isFinite(S.best) ? Math.round(S.best) : null, pitch_moved: S.warn },
      };
    } else {
      const pct = S.voiced > 0 ? Math.round((S.inZone / S.voiced) * 100) : 0;
      const avg = window_(eng, "f2", 120, 3, t0);
      const ok = pct >= 60;
      r = {
        drill: id,
        ok,
        headline: `${pct}% of your talking was bright`,
        lines: [`average F2 ${avg ? Math.round(avg) : "—"} Hz (target ${Math.round(target)})`, ...(ok ? [] : ["Smile slightly and keep the tongue forward."])],
        dur_s: dur,
        data: { in_zone_pct: pct, avg_f2: avg ? Math.round(avg) : null, target_f2: target, talk_s: Math.round(S.voiced) },
      };
    }
    setResult(r);
    onResult?.(r);
    if (r.dur_s >= 3)
      api
        .addLog({ kind: "practice", name: d.name, dur_s: inRoutine ? 0 : r.dur_s, data: { drill: id, ok: r.ok, in_routine: inRoutine, ...r.data } })
        .catch(() => {});
  }

  async function start() {
    const eng = engine ?? (await ensureMic());
    if (!eng) return;
    setResult(null);
    const t0 = eng.latestT;
    setFrom(t0);
    st.current = { inZone: 0, voiced: 0, held: 0, lit: 0, baseF2: 0, basePitch: 0, best: NaN, warn: false, offPitch: 0, startWall: performance.now(), lastVoice: t0 };
    setPhase(id === "steps" ? "calibrate" : "run");
    let calibrating = id === "steps";
    let calStart = t0;
    window.clearInterval(loop.current);
    loop.current = window.setInterval(() => {
      const S = st.current;
      const last = eng.snaps[eng.snaps.length - 1];
      const voicedNow = !!last && last.voiced && eng.latestT - last.t < 0.4;
      if (voicedNow) S.lastVoice = eng.latestT;
      const dt = 0.2;
      const elapsed = (performance.now() - S.startWall) / 1000;
      if (id === "lighten") {
        const w = window_(eng, "h1a3c", 1.5, 3, t0);
        const p = window_(eng, "f0", 1, 3, t0);
        if (voicedNow) S.voiced += dt;
        // your note = the first 1.5 s you hold; lighter only counts on that note
        if (!S.basePitch && S.voiced >= 1.5) S.basePitch = window_(eng, "f0", 1.5, 5, t0) ?? 0;
        const onNote = !S.basePitch || p == null || Math.abs(semis(p, S.basePitch)) <= PITCH_BAND;
        if (!onNote) S.warn = true;
        if (voicedNow && w != null) {
          if (onNote) S.best = isFinite(S.best) ? Math.min(S.best, w) : w;
          if (w <= target) {
            if (onNote) S.inZone += dt;
            else S.offPitch += dt;
          }
        }
        if (S.inZone >= 10 || elapsed > 45) finish(eng, t0);
      } else if (id === "slide") {
        if ((S.lastVoice > t0 + 0.5 && eng.latestT - S.lastVoice > 1.0) || elapsed > 20) finish(eng, t0);
      } else if (id === "steps") {
        if (calibrating) {
          const f2 = window_(eng, "f2", 2, 5, calStart);
          const p = window_(eng, "f0", 2, 5, calStart);
          // a steady 2 s of vowel, or (if the vowel keeps breaking up) whatever 6 s gave us
          const loose = eng.latestT - t0 > 6 ? [window_(eng, "f2", 6, 5, t0), window_(eng, "f0", 6, 5, t0)] : [null, null];
          if ((f2 && p && eng.latestT - calStart >= 2.2) || (loose[0] && loose[1])) {
            const [lf2, lp] = f2 && p ? [f2, p] : (loose as number[]);
            S.baseF2 = lf2;
            S.basePitch = lp;
            S.best = lf2;
            calibrating = false;
            setPhase("run");
          } else if (!voicedNow && eng.latestT - calStart > 1.5) calStart = eng.latestT;
        } else {
          const f2 = window_(eng, "f2", 1, 3, t0);
          const p = window_(eng, "f0", 1, 3, t0);
          if (p && S.basePitch && Math.abs(semis(p, S.basePitch)) > 2) S.warn = true;
          if (voicedNow && f2) {
            S.best = Math.max(S.best, f2);
            const next = S.baseF2 * RUNGS[Math.min(S.lit, RUNGS.length - 1)];
            if (S.lit < RUNGS.length && f2 >= next) {
              S.held += dt;
              if (S.held >= 1.2) {
                S.lit += 1;
                S.held = 0;
              }
            } else S.held = 0;
          }
          if (S.lit >= RUNGS.length || elapsed > 90) finish(eng, t0);
        }
      } else {
        const f2 = window_(eng, "f2", 3, 3, t0);
        if (voicedNow) {
          S.voiced += dt;
          if (f2 != null && f2 >= target) S.inZone += dt;
        }
        if (elapsed > 60) finish(eng, t0);
      }
      tick((x) => x + 1);
    }, 200);
  }

  const S = st.current;
  const liveVal = engine ? (field === "h1a3c" ? window_(engine, "h1a3c", 1.5, 3, from) : window_(engine, "f2", id === "bright" ? 3 : 1, 3, from)) : null;
  const inZone = liveVal != null && (better === "below" ? liveVal <= target : liveVal >= target);
  const rungs = id === "steps" && S.baseF2 ? RUNGS.map((k) => S.baseF2 * k) : undefined;
  const fmt = (v: number | null) => (v == null ? "—" : field === "f2" ? `${Math.round(v)} Hz` : `${v.toFixed(1)} dB`);
  const livePitch = engine ? window_(engine, "f0", 1, 3, from) : null;
  const pitchRef = (id === "steps" || id === "lighten") && phase === "run" && S.basePitch ? S.basePitch : null;
  const offNote = pitchRef != null && livePitch != null && Math.abs(semis(livePitch, pitchRef)) > PITCH_BAND;

  return (
    <div className="lv-card has-help lv-stage">
      <Help>{d.help}</Help>
      <div className="lv-stage-head">
        <div>
          <h3>{d.name}</h3>
          <p className="lv-tip" style={{ marginTop: 2 }}>
            {d.how}
          </p>
        </div>
        {onTargets && id !== "steps" && (
          <label className="lv-center" title={field === "h1a3c" ? "Lower = lighter. Starts at the reference women's average." : "Higher = brighter. Starts at the reference women's average."}>
            {field === "h1a3c" ? "under" : "over"}
            <input
              type="number"
              step={field === "h1a3c" ? 0.5 : 10}
              value={field === "h1a3c" ? target : Math.round(target)}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!isFinite(v)) return;
                onTargets(field === "h1a3c" ? { weight: Math.max(0, Math.min(25, v)) } : { f2: Math.max(900, Math.min(2600, v)) });
              }}
            />
            {field === "h1a3c" ? "dB" : "Hz"}
          </label>
        )}
      </div>

      <div className="tg-now">
        <div className={`lv-big tg-val${phase !== "idle" && inZone ? " in" : ""}`}>
          {phase === "calibrate" ? "listening…" : fmt(liveVal)}{" "}
          <span>{field === "h1a3c" ? "weight · lower = lighter" : "resonance (F2)"}</span>
        </div>
        <div className={`tg-pitch${offNote ? " off" : ""}`}>
          pitch <b>{livePitch == null ? "—" : `${Math.round(livePitch)} Hz`}</b>
          {pitchRef != null && (
            <em>
              {offNote
                ? livePitch! > pitchRef
                  ? `↑ ${semis(livePitch!, pitchRef).toFixed(1)} st · back down to your note`
                  : `↓ ${(-semis(livePitch!, pitchRef)).toFixed(1)} st · back up to your note`
                : `on your note (${Math.round(pitchRef)} Hz)`}
            </em>
          )}
        </div>
        {phase === "run" && id === "lighten" && (
          <div className="tg-progress" aria-label="Seconds under the line">
            <span style={{ width: `${Math.min(100, (S.inZone / 10) * 100)}%` }} />
            <b>{S.inZone.toFixed(1)} / 10 s</b>
          </div>
        )}
        {phase === "run" && id === "bright" && (
          <div className="tg-progress">
            <span style={{ width: `${S.voiced ? (S.inZone / S.voiced) * 100 : 0}%` }} />
            <b>{S.voiced ? Math.round((S.inZone / S.voiced) * 100) : 0}% bright · {Math.max(0, 60 - Math.round((performance.now() - S.startWall) / 1000))} s left</b>
          </div>
        )}
        {id === "steps" && phase !== "idle" && (
          <div className="tg-ladder" aria-label={`${S.lit} of ${RUNGS.length} rungs`}>
            {RUNGS.map((k, i) => (
              <span key={k} className={i < S.lit ? "lit" : i === S.lit && phase === "run" ? "next" : ""}>
                +{Math.round((k - 1) * 100)}%
              </span>
            ))}
            {S.warn && <em>pitch moved, keep the note</em>}
          </div>
        )}
      </div>

      <Trace
        engine={engine}
        field={field}
        from={phase === "idle" && !result ? (engine?.latestT ?? 0) - 12 : from}
        target={id === "steps" ? null : target}
        better={better}
        rungs={rungs}
        lit={S.lit}
        pitchRef={pitchRef ?? (phase === "idle" && result && (id === "steps" || id === "lighten") && S.basePitch ? S.basePitch : null)}
      />

      <div className="lv-acts">
        {phase === "idle" ? (
          <button className="ntm-go dp-small" onClick={start}>
            <Mic size={16} aria-hidden /> {result ? "Again" : "Start"}
          </button>
        ) : (
          <button className="ntm-cancel dp-small" onClick={() => engine && finish(engine, from)}>
            <Square size={14} aria-hidden /> Done
          </button>
        )}
        {phase === "calibrate" && <span className="lv-listening">hold your vowel… measuring your starting point</span>}
        {phase === "run" && id === "slide" && <span className="lv-listening">sliding… stops when you go quiet</span>}
      </div>

      {result && (
        <div className={`lv-result tg-result${result.ok ? " ok" : ""}`}>
          <div className="tg-headline">{result.headline}</div>
          <ul>
            {result.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The Targets mode: pick a drill; targets follow you between computers. */
export function Targets({
  engine,
  ensureMic,
  base,
  apiOk,
}: {
  engine: LiveEngine | null;
  ensureMic: () => Promise<LiveEngine | null>;
  base: Baseline;
  apiOk: boolean;
}) {
  const [id, setId] = useState<TargetDrillId>("lighten");
  const targets = usePracticeTargets(base, apiOk);
  return (
    <div className="lv-drills">
      <div className="lv-picker">
        {TARGET_DRILLS.map((d) => (
          <button key={d.id} className={d.id === id ? "on" : ""} onClick={() => setId(d.id)}>
            <d.Icon size={18} aria-hidden />
            <span>{d.name}</span>
          </button>
        ))}
      </div>
      <TargetDrill id={id} engine={engine} ensureMic={ensureMic} targets={targets.value} onTargets={targets.set} />
    </div>
  );
}

/** Weight / resonance targets (and the routines' Float tone): saved in settings, so they
 *  sync. Weight and F2 default to the reference women. */
export function usePracticeTargets(base: Baseline, apiOk: boolean) {
  const fallback = { weight: Math.round((base.women.w ?? 9) * 2) / 2, f2: Math.round((base.women.f2 ?? 1450) / 10) * 10 };
  const [value, setValue] = useState<PracticeTargets & { weight: number; f2: number }>(fallback);
  const [loaded, setLoaded] = useState(!apiOk);
  useEffect(() => {
    if (!apiOk) return;
    api
      .getSettings()
      .then((s) => setValue((v) => ({ ...v, ...(s.practice_targets ?? {}) })))
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, [apiOk]);
  const timer = useRef(0);
  const set = (t: PracticeTargets) => {
    setValue((v) => {
      const next = { ...v, ...t };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => api.putSettings({ practice_targets: next }).catch(() => {}), 600);
      return next;
    });
  };
  return { value, set, loaded };
}
