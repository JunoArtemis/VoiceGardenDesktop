import { ChevronDown, ChevronUp, Pause, Play, RotateCcw, Square, Volume2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../api";
import { Help } from "../components/Help";
import type { Passage } from "../types";
import type { LiveEngine } from "./engine";
import { COLORS, useLiveCanvas, type Baseline } from "./shared";
import { noteName, semisBetween, snapHz, stepHz, ToneGen } from "./tone";

// Float: pitch floating / naturalisation (Sumi's PIPM). Read a passage while a
// soft tone holds, slowly glides or steps toward a comfortable target, and see
// your pitch, where each phrase lands compared with the tone, and whether
// resonance and weight follow along.

type ToneMode = "hold" | "ramp" | "step";
interface Settings {
  startHz: number;
  targetHz: number;
  mode: ToneMode;
  rampMin: number;
  stepSt: number;
  autoStepS: number; // 0 = only when you press +
  pulseS: number; // 0 = continuous
  volume: number;
  passageId: number | null;
  big: boolean;
}
const KEY = "vg-float";
const SPAN_S = 15;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
};

function loadSettings(center: number): Settings {
  const start = Math.round(snapHz(center));
  const base: Settings = {
    startHz: start,
    targetHz: Math.round(stepHz(start, 4)),
    mode: "ramp",
    rampMin: 5,
    stepSt: 1,
    autoStepS: 0,
    pulseS: 0,
    volume: 0.25,
    passageId: null,
    big: false,
  };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "{}");
    return { ...base, ...s };
  } catch {
    return base;
  }
}

interface Landing {
  t: number;
  hz: number;
  toneHz: number | null;
  diff: number | null; // semitones vs the tone
}

/** Voiced frames worth trusting for the scale: in runs of ≥120 ms and within 7
 *  semitones of the recent median (no clicks, squeaks, octave jumps or creak). */
function steadyPoints(pts: { t: number; f0: number | null }[]): { t: number; f0: number }[] {
  const runs: { t: number; f0: number }[][] = [];
  let cur: { t: number; f0: number }[] = [];
  for (const p of pts) {
    if (p.f0 && (!cur.length || p.t - cur[cur.length - 1].t < 0.05)) cur.push({ t: p.t, f0: p.f0 });
    else {
      if (cur.length) runs.push(cur);
      cur = p.f0 ? [{ t: p.t, f0: p.f0 }] : [];
    }
  }
  if (cur.length) runs.push(cur);
  const long = runs.filter((r) => r[r.length - 1].t - r[0].t >= 0.12).flat();
  if (long.length < 5) return long;
  const m = median(long.map((p) => p.f0));
  return long.filter((p) => Math.abs(12 * Math.log2(p.f0 / m)) <= 7);
}

function FloatTrace({ engine, tone }: { engine: LiveEngine | null; tone: { t: number; hz: number | null }[] }) {
  // the visible range, eased toward its goal so it never jumps (log Hz)
  const scale = useRef<{ lo: number; hi: number } | null>(null);
  const ref = useLiveCanvas(
    (g, w, h) => {
      if (!engine) return;
      const end = Math.max(engine.latestT, engine.now - 0.25);
      const vis = engine.points.filter((p) => p.t >= end - SPAN_S && p.f0);
      const steady = steadyPoints(engine.points.filter((p) => p.t >= end - SPAN_S));
      const tvis = tone.filter((x) => x.t >= end - SPAN_S && x.hz).map((x) => x.hz as number);
      // goal: the tone and the middle 80% of your steady pitch, plus a couple of
      // semitones of air; at least 12 semitones tall, centred on what matters
      const sp = steady.map((p) => p.f0).sort((a, b) => a - b);
      const core = sp.length >= 10 ? [sp[Math.floor(sp.length * 0.1)], sp[Math.floor(sp.length * 0.9)]] : sp;
      const anchor = [...core, ...tvis];
      const lnLo0 = Math.log(anchor.length ? Math.min(...anchor) : 150) - Math.log(2) * (2.5 / 12);
      const lnHi0 = Math.log(anchor.length ? Math.max(...anchor) : 230) + Math.log(2) * (2.5 / 12);
      const minSpan = Math.log(2) * (12 / 12);
      const mid = (lnLo0 + lnHi0) / 2;
      const half = Math.max(minSpan, lnHi0 - lnLo0) / 2;
      const goal = { lo: Math.max(Math.log(65), mid - half), hi: Math.min(Math.log(600), mid + half) };
      const sc = scale.current ?? goal;
      sc.lo += (goal.lo - sc.lo) * 0.06;
      sc.hi += (goal.hi - sc.hi) * 0.06;
      scale.current = sc;
      const padL = 44;
      const x = (t: number) => padL + ((t - (end - SPAN_S)) / SPAN_S) * (w - padL - 8);
      const y = (hz: number) => h - 8 - ((Math.log(hz) - sc.lo) / (sc.hi - sc.lo)) * (h - 16);
      const inView = (hz: number) => Math.log(hz) >= sc.lo && Math.log(hz) <= sc.hi;
      g.font = "11px ui-rounded, system-ui, sans-serif";
      g.textBaseline = "middle";
      for (const hz of [70, 80, 90, 100, 110, 125, 140, 150, 165, 175, 190, 200, 220, 240, 260, 280, 300, 340, 400, 450, 500]) {
        if (!inView(hz)) continue;
        // keep labels at least ~16 px apart
        g.strokeStyle = COLORS.grid;
        g.beginPath();
        g.moveTo(padL, y(hz));
        g.lineTo(w - 8, y(hz));
        g.stroke();
      }
      let lastY = Infinity;
      for (const hz of [70, 80, 90, 100, 110, 125, 140, 150, 165, 175, 190, 200, 220, 240, 260, 280, 300, 340, 400, 450, 500]) {
        if (!inView(hz) || lastY - y(hz) < 16) continue;
        g.fillStyle = COLORS.soft;
        g.fillText(`${hz}`, 6, y(hz));
        lastY = y(hz);
      }
      g.save();
      g.beginPath();
      g.rect(padL, 0, w - padL, h);
      g.clip();
      // the tone: a soft band ±½ semitone
      g.lineCap = "round";
      g.lineJoin = "round";
      g.strokeStyle = "rgba(168,139,232,0.28)";
      g.lineWidth = Math.max(8, Math.abs(y(200 * 2 ** (0.5 / 12)) - y(200 * 2 ** (-0.5 / 12))));
      let on = false;
      g.beginPath();
      for (const s of tone) {
        if (s.t < end - SPAN_S - 1) continue;
        if (!s.hz) {
          on = false;
          continue;
        }
        if (on) g.lineTo(x(s.t), y(s.hz));
        else g.moveTo(x(s.t), y(s.hz));
        on = true;
      }
      g.stroke();
      // your pitch: steady stretches bold, blips faint
      const steadySet = new Set(steady.map((p) => p.t));
      const draw = (keep: (t: number) => boolean, style: string, width: number) => {
        g.strokeStyle = style;
        g.lineWidth = width;
        let prev = -1;
        g.beginPath();
        for (const p of vis) {
          if (!keep(p.t)) {
            prev = -1;
            continue;
          }
          if (prev > 0 && p.t - prev < 0.05) g.lineTo(x(p.t), y(p.f0 as number));
          else g.moveTo(x(p.t), y(p.f0 as number));
          prev = p.t;
        }
        g.stroke();
      };
      draw((t) => !steadySet.has(t), "rgba(226,88,157,0.25)", 2);
      draw((t) => steadySet.has(t), COLORS.live, 3);
      g.restore();
    },
    engine ? engine.subscribe.bind(engine) : null,
    [engine, tone],
  );
  return <canvas ref={ref} className="lv-canvas lv-float" aria-label="Your pitch and the reference tone, last 15 seconds" />;
}

export function Float({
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
  const [s, setS] = useState<Settings>(() => loadSettings(base.centerHz));
  const set = (p: Partial<Settings>) => setS((x) => ({ ...x, ...p }));
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* no storage */
    }
  }, [s]);

  const [passages, setPassages] = useState<Passage[]>([]);
  useEffect(() => {
    if (!apiOk) return;
    api
      .getPassages()
      .then((r) => {
        setPassages(r.passages);
        setS((x) => (x.passageId != null && r.passages.some((p) => p.id === x.passageId) ? x : { ...x, passageId: r.default_id ?? r.passages[0]?.id ?? null }));
      })
      .catch(() => {});
  }, [apiOk]);
  const passage = passages.find((p) => p.id === s.passageId) ?? null;

  // ---- the tone
  const gen = useRef(new ToneGen());
  const [playing, setPlaying] = useState(false);
  const [hz, setHz] = useState(s.startHz); // where the tone is now
  const ramp = useRef<{ from: number; to: number; dur: number; t0: number; done: number } | null>(null);
  const [rampPaused, setRampPaused] = useState(false);
  const [toneHist, setToneHist] = useState<{ t: number; hz: number | null }[]>([]);
  useEffect(() => () => gen.current.stop(), []);

  const current = useCallback((): number => {
    const r = ramp.current;
    if (!r) return hz;
    const el = r.done + (rampPaused ? 0 : (performance.now() - r.t0) / 1000);
    const k = Math.min(1, el / r.dur);
    return r.from * (r.to / r.from) ** k;
  }, [hz, rampPaused]);

  async function startTone() {
    await ensureMic();
    const from = s.startHz;
    setHz(from);
    gen.current.start(from, s.volume, s.pulseS > 0 ? s.pulseS : null);
    setPlaying(true);
    setRampPaused(false);
    ramp.current = null;
    if (s.mode === "ramp" && s.targetHz !== from) {
      const dur = Math.max(10, s.rampMin * 60);
      ramp.current = { from, to: s.targetHz, dur, t0: performance.now(), done: 0 };
      gen.current.glideTo(s.targetHz, dur);
    }
  }
  function stopTone() {
    if (ramp.current) setHz(current());
    ramp.current = null;
    gen.current.stop();
    setPlaying(false);
  }
  function pauseRamp() {
    const r = ramp.current;
    if (!r) return;
    if (!rampPaused) {
      r.done += (performance.now() - r.t0) / 1000;
      const now = r.from * (r.to / r.from) ** Math.min(1, r.done / r.dur);
      gen.current.glideTo(now, 0.05);
      setRampPaused(true);
    } else {
      r.t0 = performance.now();
      gen.current.glideTo(r.to, Math.max(0.05, r.dur - r.done));
      setRampPaused(false);
    }
  }
  const step = useCallback(
    (dir: 1 | -1) => {
      const next = stepHz(hz, dir * s.stepSt);
      setHz(next);
      gen.current.glideTo(next);
    },
    [hz, s.stepSt],
  );
  function backToStart() {
    setRampPaused(false);
    setHz(s.startHz);
    gen.current.glideTo(s.startHz, 0.3);
    ramp.current = null;
    if (playing && s.mode === "ramp" && s.targetHz !== s.startHz) {
      const dur = Math.max(10, s.rampMin * 60);
      ramp.current = { from: s.startHz, to: s.targetHz, dur, t0: performance.now() + 350, done: 0 };
      window.setTimeout(() => gen.current.glideTo(s.targetHz, dur), 350);
    }
  }

  // automatic steps toward the target
  useEffect(() => {
    if (!playing || s.mode !== "step" || !s.autoStepS) return;
    const t = window.setInterval(() => {
      setHz((cur) => {
        const up = s.targetHz >= s.startHz ? 1 : -1;
        if ((up > 0 && cur >= s.targetHz * 0.995) || (up < 0 && cur <= s.targetHz * 1.005)) return cur;
        const next = stepHz(cur, up * s.stepSt);
        const capped = up > 0 ? Math.min(next, s.targetHz) : Math.max(next, s.targetHz);
        gen.current.glideTo(capped);
        return capped;
      });
    }, s.autoStepS * 1000);
    return () => window.clearInterval(t);
  }, [playing, s.mode, s.autoStepS, s.stepSt, s.targetHz, s.startHz]);

  useEffect(() => gen.current.setVolume(s.volume), [s.volume]);
  useEffect(() => {
    if (playing) gen.current.setPulse(s.pulseS > 0 ? s.pulseS : null);
  }, [s.pulseS, playing]);

  // tone history on the engine's clock (for the trace and the landings) + a display tick
  const [, tick] = useState(0);
  const curRef = useRef(current);
  curRef.current = current;
  useEffect(() => {
    const t = window.setInterval(() => {
      if (engine) {
        const point = { t: engine.now, hz: playing ? curRef.current() : null };
        setToneHist((h) => [...h.filter((x) => x.t > engine.now - 40), point]);
      }
      tick((x) => x + 1);
    }, 200);
    return () => window.clearInterval(t);
  }, [engine, playing]);
  const toneAt = (t: number): number | null => {
    let best: { t: number; hz: number | null } | null = null;
    for (const x of toneHist) if (x.t <= t) best = x;
    return best?.hz ?? null;
  };
  const toneAtRef = useRef(toneAt);
  toneAtRef.current = toneAt;

  // ---- phrase landings: where each phrase comes to rest, vs the tone
  const [landings, setLandings] = useState<Landing[]>([]);
  const st = useRef<{ until: number; cur: { t: number; f0: number }[] | null; last: number }>({ until: 0, cur: null, last: 0 });
  useEffect(() => {
    if (!engine) return;
    st.current = { until: engine.latestT, cur: null, last: 0 };
    const finalize = (pts: { t: number; f0: number }[]) => {
      if (pts.length < 12) return;
      const med = median(pts.map((p) => p.f0));
      const clean = pts.filter((p) => p.f0 >= 0.62 * med); // ignore a creaky tail
      const last = clean[clean.length - 1].t;
      const land = median(clean.filter((p) => p.t >= last - 0.15).map((p) => p.f0));
      const tz = toneAtRef.current(last);
      setLandings((xs) => [{ t: last, hz: Math.round(land), toneHz: tz, diff: tz ? Math.round(semisBetween(tz, land) * 10) / 10 : null }, ...xs].slice(0, 60));
    };
    const t = window.setInterval(() => {
      const S = st.current;
      for (const p of engine.points) {
        if (p.t <= S.until) continue;
        S.until = p.t;
        if (p.f0 == null) continue;
        if (!S.cur || p.t - S.last > 0.35) {
          if (S.cur) finalize(S.cur);
          S.cur = [];
        }
        S.cur.push({ t: p.t, f0: p.f0 });
        S.last = p.t;
      }
      if (S.cur && engine.latestT - S.last > 0.4) {
        finalize(S.cur);
        S.cur = null;
      }
    }, 250);
    return () => window.clearInterval(t);
  }, [engine]);

  // resonance + weight: the first minute of this session vs the last 20 s
  const sessionStart = useRef<number | null>(null);
  useEffect(() => {
    if (engine && sessionStart.current == null) sessionStart.current = engine.latestT;
  }, [engine]);
  const firstVsNow = (field: "f2" | "h1a3c") => {
    if (!engine || sessionStart.current == null) return { now: null as number | null, first: null as number | null };
    const t0 = sessionStart.current;
    const early = engine.snaps.filter((x) => x.voiced && x[field] != null && x.t >= t0 && x.t < t0 + 60).map((x) => x[field] as number);
    return { now: engine.recent(field, 20, 5), first: early.length >= 8 ? median(early) : null };
  };
  const f2 = firstVsNow("f2");
  const w = firstVsNow("h1a3c");
  const you = engine?.recent("f0", 0.5) ?? null;
  const toneNow = playing ? current() : null;
  const withTone = landings.filter((l) => l.diff != null);
  const onBase = withTone.filter((l) => Math.abs(l.diff as number) <= 1).length;
  const under = withTone.filter((l) => (l.diff as number) < -1).length;
  const rampFrac = ramp.current ? Math.min(1, (ramp.current.done + (rampPaused ? 0 : (performance.now() - ramp.current.t0) / 1000)) / ramp.current.dur) : null;

  const hzInput = (label: string, v: number, on: (n: number) => void) => (
    <label className="fl-field">
      {label}
      <span className="fl-hz">
        <button type="button" aria-label={`${label} down a note`} onClick={() => on(Math.round(stepHz(v, -1)))}>
          <ChevronDown size={14} />
        </button>
        <input
          type="number"
          min={70}
          max={500}
          value={v}
          onChange={(e) => on(Math.max(70, Math.min(500, Number(e.target.value) || v)))}
        />
        <button type="button" aria-label={`${label} up a note`} onClick={() => on(Math.round(stepHz(v, 1)))}>
          <ChevronUp size={14} />
        </button>
        <small>
          Hz · {noteName(v)}
        </small>
      </span>
    </label>
  );

  return (
    <div className="lv-grid fl">
      <div className="lv-card has-help lv-wide">
        <Help>
          Pitch floating, from Sumi's PIPM. Read (or just talk) while a soft tone sits where you want your base pitch: the
          note your voice comes back to at the end of a phrase. Hold the last word of each phrase a little longer and let
          it rest on the tone. Move the tone up only when it feels easy, almost suspiciously easy. Never push. Use
          headphones, or the mic will hear the tone instead of you.
        </Help>
        <h3>Tone</h3>
        <div className="fl-controls">
          <div className="lv-modes fl-modes" role="tablist" aria-label="Tone mode">
            {(
              [
                ["hold", "Hold"],
                ["ramp", "Ramp"],
                ["step", "Step"],
              ] as [ToneMode, string][]
            ).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={s.mode === k} className={s.mode === k ? "on" : ""} disabled={playing} onClick={() => set({ mode: k })}>
                {label}
              </button>
            ))}
          </div>
          {hzInput("start", s.startHz, (n) => {
            set({ startHz: n });
            if (!playing || s.mode === "hold") {
              setHz(n);
              if (playing) gen.current.glideTo(n);
            }
          })}
          {s.mode !== "hold" && hzInput("target", s.targetHz, (n) => set({ targetHz: n }))}
          {s.mode === "ramp" && (
            <label className="fl-field">
              over
              <span className="fl-hz">
                <input type="number" min={1} max={60} value={s.rampMin} disabled={playing} onChange={(e) => set({ rampMin: Math.max(1, Math.min(60, Number(e.target.value) || 5)) })} />
                <small>min</small>
              </span>
            </label>
          )}
          {s.mode === "step" && (
            <>
              <label className="fl-field">
                step
                <select value={s.stepSt} onChange={(e) => set({ stepSt: Number(e.target.value) })}>
                  <option value={0.5}>½ note</option>
                  <option value={1}>1 note (semitone)</option>
                  <option value={2}>2 notes (tone)</option>
                </select>
              </label>
              <label className="fl-field">
                auto
                <select value={s.autoStepS} onChange={(e) => set({ autoStepS: Number(e.target.value) })}>
                  <option value={0}>only when I press +</option>
                  <option value={30}>every 30 s</option>
                  <option value={60}>every minute</option>
                  <option value={120}>every 2 min</option>
                  <option value={300}>every 5 min</option>
                </select>
              </label>
            </>
          )}
          <label className="fl-field">
            sound
            <select value={s.pulseS} onChange={(e) => set({ pulseS: Number(e.target.value) })}>
              <option value={0}>continuous</option>
              <option value={4}>reminder every 4 s</option>
              <option value={8}>reminder every 8 s</option>
              <option value={15}>reminder every 15 s</option>
            </select>
          </label>
          <label className="fl-field fl-vol">
            <Volume2 size={15} aria-hidden />
            <input type="range" min={0.02} max={0.6} step={0.01} value={s.volume} onChange={(e) => set({ volume: Number(e.target.value) })} aria-label="Tone volume" />
          </label>
        </div>

        <div className="fl-now">
          <div className="fl-tone">
            <span className="cap">tone</span>
            <b>{toneNow ? `${Math.round(toneNow)} Hz` : "off"}</b>
            {toneNow != null && <span className="fl-note">{noteName(toneNow)}</span>}
          </div>
          <div className="fl-tone">
            <span className="cap">you</span>
            <b>{you ? `${Math.round(you)} Hz` : "—"}</b>
            {you && toneNow && <span className="fl-note">{(semisBetween(toneNow, you) >= 0 ? "+" : "") + semisBetween(toneNow, you).toFixed(1)} st</span>}
          </div>
          <div className="lv-acts fl-acts">
            {!playing ? (
              <button className="ntm-go dp-small" onClick={startTone}>
                <Play size={16} aria-hidden /> Start tone
              </button>
            ) : (
              <button className="ntm-cancel dp-small" onClick={stopTone}>
                <Square size={14} aria-hidden /> Stop tone
              </button>
            )}
            {playing && s.mode === "step" && (
              <>
                <button className="ntm-cancel dp-small" onClick={() => step(-1)} aria-label="Down a step">
                  <ChevronDown size={16} aria-hidden /> down
                </button>
                <button className="ntm-go dp-small" onClick={() => step(1)} aria-label="Up a step">
                  <ChevronUp size={16} aria-hidden /> up
                </button>
              </>
            )}
            {playing && s.mode === "ramp" && (
              <button className="ntm-cancel dp-small" onClick={pauseRamp}>
                {rampPaused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />} {rampPaused ? "keep rising" : "hold here"}
              </button>
            )}
            {(playing || hz !== s.startHz) && (
              <button className="coach-link" onClick={backToStart}>
                <RotateCcw size={13} aria-hidden className="inline-icon" /> back to start
              </button>
            )}
          </div>
        </div>
        {rampFrac != null && (
          <div className="fl-ramp" title={`${Math.round(rampFrac * 100)}% of the way to ${s.targetHz} Hz`}>
            <span style={{ width: `${rampFrac * 100}%` }} />
          </div>
        )}
        <FloatTrace engine={engine} tone={toneHist} />
      </div>

      <div className="lv-card has-help fl-read">
        <Help>
          Reading is a good start, but Sumi points out talking is better practice than reading, so try narrating what
          you're doing or just chatting too. Add or edit passages from the New take window.
        </Help>
        <div className="fl-read-head">
          <h3>Read</h3>
          <select value={s.passageId ?? ""} onChange={(e) => set({ passageId: e.target.value ? Number(e.target.value) : null })}>
            {passages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="">no passage (talk freely)</option>
          </select>
          <button className="coach-link" onClick={() => set({ big: !s.big })}>
            {s.big ? "smaller text" : "bigger text"}
          </button>
        </div>
        {passage ? (
          <p className={`fl-passage${s.big ? " big" : ""}`}>{passage.text}</p>
        ) : (
          <p className="lv-tip">Talk about your day, describe the room, narrate what you're doing. Let each phrase come back to rest on the tone.</p>
        )}
      </div>

      <div className="lv-col">
        <div className="lv-card has-help">
          <Help>
            Where each phrase comes to rest (its last 150 ms, ignoring a creaky tail) compared with the tone. Within a
            semitone counts as on the base. Below means your voice drifted down under it. Above is fine.
          </Help>
          <h3>Landings</h3>
          <div className="lv-big">
            {withTone.length ? `${onBase}/${withTone.length}` : "—"} <span>on the base{under ? ` · ${under} under` : ""}</span>
          </div>
          <ul className="lv-endings">
            {landings.slice(0, 6).map((l) => (
              <li key={l.t}>
                <span className={`lv-end ${l.diff == null ? "" : Math.abs(l.diff) <= 1 ? "lv-end-rise" : l.diff < -1 ? "lv-end-drop" : "lv-end-level"}`}>
                  {l.diff == null ? "no tone" : Math.abs(l.diff) <= 1 ? "on base" : l.diff < -1 ? "under" : "over"}
                </span>
                <span>
                  {l.hz} Hz{l.diff != null && ` · ${l.diff > 0 ? "+" : ""}${l.diff} st`}
                </span>
              </li>
            ))}
            {!landings.length && <li className="cap">Each phrase shows up here when you pause.</li>}
          </ul>
        </div>
        <div className="lv-card has-help">
          <Help>
            As pitch floats up, resonance usually brightens and weight lightens by themselves. That's the point of
            the method. These compare the first minute of this session with the last 20 seconds.
          </Help>
          <h3>Following along</h3>
          <p className="lv-line">
            resonance (F2) <b>{f2.now ? `${Math.round(f2.now)} Hz` : "—"}</b>
            {f2.now && f2.first ? ` · ${f2.now - f2.first >= 0 ? "+" : ""}${Math.round(f2.now - f2.first)} since start` : ""}
          </p>
          <p className="lv-line">
            weight <b>{w.now != null ? `${w.now.toFixed(1)} dB` : "—"}</b>
            {w.now != null && w.first != null ? ` · ${w.now - w.first >= 0 ? "+" : ""}${(w.now - w.first).toFixed(1)} since start (lower = lighter)` : ""}
          </p>
          {base.women.f2 && <p className="lv-line">reference women: F2 ≈ {Math.round(base.women.f2)} Hz · weight ≈ {base.women.w?.toFixed(1)} dB</p>}
        </div>
      </div>
    </div>
  );
}
