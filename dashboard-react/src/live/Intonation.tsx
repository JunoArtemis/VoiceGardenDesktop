import {
  Hand,
  HeartHandshake,
  ListOrdered,
  type LucideIcon,
  MessageCircleQuestion,
  Mic,
  Play,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Volume2,
  Waves,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../api";
import { Help } from "../components/Help";
import { audioUrl } from "../mic";
import type { DrillAttempt } from "../types";
import { DRILLS, type Drill, type DrillResult, hum, hzAt, scoreAttempt, st, targetAt } from "./drills";
import type { LiveEngine } from "./engine";
import { COLORS, useLiveCanvas, type Baseline } from "./shared";

export const DRILL_ICONS: Record<string, LucideIcon> = {
  siren: Waves,
  question: MessageCircleQuestion,
  lifted: Sun,
  greeting: Hand,
  emphasis: Sparkles,
  list: ListOrdered,
  surprise: Zap,
  reassure: HeartHandshake,
};

const ST_LO = -8;
const ST_HI = 12;
const CENTER_KEY = "vg-drill-center";

type Phase = "idle" | "humming" | "listening";

function DrillCanvas({
  drill,
  center,
  engine,
  phase,
  startT,
  humStart,
  humTick,
  result,
}: {
  drill: Drill;
  center: number;
  engine: LiveEngine | null;
  phase: Phase;
  startT: number;
  humStart: number;
  humTick: number;
  result: DrillResult | null;
}) {
  const ref = useLiveCanvas(
    (g, w, h) => {
      const padL = 46;
      const padR = 10;
      const top = 30;
      const bot = 10;
      const x = (u: number) => padL + u * (w - padL - padR);
      const y = (s: number) => top + ((ST_HI - s) / (ST_HI - ST_LO)) * (h - top - bot);
      g.font = "11px ui-rounded, system-ui, sans-serif";
      g.textBaseline = "middle";
      for (let s = -6; s <= 12; s += 3) {
        g.strokeStyle = s === 0 ? "rgba(157,139,168,0.4)" : COLORS.grid;
        g.beginPath();
        g.moveTo(padL, y(s));
        g.lineTo(w - padR, y(s));
        g.stroke();
        g.fillStyle = COLORS.soft;
        g.fillText(`${Math.round(hzAt(s, center))}`, 6, y(s));
      }
      // words along the top
      g.textAlign = "center";
      g.fillStyle = COLORS.ink;
      g.font = "600 13px ui-rounded, system-ui, sans-serif";
      for (const [word, u] of drill.words) g.fillText(word, x(u), 13);
      g.textAlign = "left";
      // target melody: a soft band plus its center line
      const n = 120;
      g.lineCap = "round";
      g.lineJoin = "round";
      g.strokeStyle = "rgba(201,182,255,0.45)";
      g.lineWidth = 22;
      g.beginPath();
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        if (i) g.lineTo(x(u), y(targetAt(drill, u)));
        else g.moveTo(x(u), y(targetAt(drill, u)));
      }
      g.stroke();
      g.strokeStyle = COLORS.target;
      g.lineWidth = 2;
      g.stroke();
      // hum playhead
      if (phase === "humming") {
        const u = Math.min(1, (performance.now() - humStart) / 1000 / drill.dur);
        g.strokeStyle = COLORS.ink;
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(x(u), top - 4);
        g.lineTo(x(u), h - bot);
        g.stroke();
      }
      // your melody
      const drawUser = (pts: [number, number][]) => {
        g.fillStyle = COLORS.live;
        for (const [u, s] of pts) {
          if (u < 0 || u > 1.25) continue;
          g.beginPath();
          g.arc(x(Math.min(u, 1.02)), y(Math.max(ST_LO, Math.min(ST_HI, s))), 3.2, 0, Math.PI * 2);
          g.fill();
        }
      };
      if (phase === "listening" && engine) {
        const pts = engine.points.filter((p) => p.t >= startT && p.f0);
        if (pts.length) {
          const t0 = pts[0].t;
          const spanGuess = drill.dur * 1.35;
          const user = pts.map((p) => [(p.t - t0) / spanGuess, st(p.f0 as number, center)] as [number, number]);
          // the score ignores your overall level, so draw the shape on top of the melody
          const sorted = user.map(([, v]) => v - targetAt(drill, 0)).sort((a, b) => a - b);
          const off = sorted.length >= 5 ? sorted[sorted.length >> 1] : 0;
          drawUser(user.map(([u, v]) => [u, v - off]));
        }
      } else if (result) {
        drawUser(result.contour.map(([u, v]) => [u, v - result.offset_st] as [number, number]));
      }
    },
    phase === "idle" || !engine ? null : engine.subscribe.bind(engine),
    [drill, center, engine, phase, startT, humStart, humTick, result],
  );
  return <canvas ref={ref} className="lv-canvas lv-drill" aria-label={`Target melody for “${drill.phrase}”`} />;
}

const fmtWhen = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

export function Intonation({
  engine,
  ensureMic,
  base,
  apiOk,
  only,
  onScored,
}: {
  engine: LiveEngine | null;
  ensureMic: () => Promise<LiveEngine | null>;
  base: Baseline;
  apiOk: boolean;
  /** routines: show just this drill, no picker or attempt list */
  only?: string;
  onScored?: (r: DrillResult, drillName: string) => void;
}) {
  const [drillId, setDrillId] = useState(only ?? DRILLS[1].id);
  useEffect(() => {
    if (only) setDrillId(only);
  }, [only]);
  const drill = DRILLS.find((d) => d.id === drillId) ?? DRILLS[0];
  const [center, setCenter] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(CENTER_KEY));
      if (v >= 100 && v <= 320) return v;
    } catch {
      /* no storage */
    }
    return base.centerHz;
  });
  const [phase, setPhase] = useState<Phase>("idle");
  const [result, setResult] = useState<DrillResult | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [attempts, setAttempts] = useState<DrillAttempt[]>([]);
  const [startT, setStartT] = useState(0);
  const [humStart, setHumStart] = useState(0);
  const [humTick, setHumTick] = useState(0);
  const stopHum = useRef<(() => void) | null>(null);
  const loop = useRef(0);

  const load = useCallback(() => {
    if (apiOk) api.listDrills().then(setAttempts).catch(() => {});
  }, [apiOk]);
  useEffect(load, [load]);
  useEffect(() => {
    try {
      localStorage.setItem(CENTER_KEY, String(center));
    } catch {
      /* no storage */
    }
  }, [center]);
  useEffect(
    () => () => {
      stopHum.current?.();
      window.clearInterval(loop.current);
    },
    [],
  );

  const pick = (id: string) => {
    if (phase !== "idle") return;
    setDrillId(id);
    setResult(null);
    setMsg(null);
  };

  function playMelody() {
    stopHum.current?.();
    setPhase("humming");
    setHumStart(performance.now());
    const tick = window.setInterval(() => setHumTick((x) => x + 1), 40);
    stopHum.current = hum(drill, center, () => {
      window.clearInterval(tick);
      stopHum.current = null;
      setPhase("idle");
    });
  }

  async function speak() {
    stopHum.current?.();
    const eng = engine ?? (await ensureMic());
    if (!eng) return;
    setResult(null);
    setMsg(null);
    const start = eng.now;
    setStartT(start);
    eng.startRecording();
    setPhase("listening");
    window.clearInterval(loop.current);
    loop.current = window.setInterval(() => {
      const pts = eng.points.filter((p) => p.t >= start);
      const voiced = pts.filter((p) => p.f0);
      const latest = eng.latestT;
      if (!voiced.length) {
        if (latest - start > 6) finish(eng, start, true);
        return;
      }
      const lastV = voiced[voiced.length - 1].t;
      if (latest - lastV > 0.75 || latest - start > drill.dur * 3 + 3) finish(eng, start, false);
    }, 100);
  }

  async function finish(eng: LiveEngine, start: number, silent: boolean) {
    window.clearInterval(loop.current);
    const blob = await eng.stopRecording();
    setPhase("idle");
    if (silent) {
      setMsg("I didn't hear anything. Check the mic and try again?");
      return;
    }
    const res = scoreAttempt(drill, eng.points.filter((p) => p.t >= start), center);
    if (!res) {
      setMsg("Too short to score. Say the whole phrase.");
      return;
    }
    setResult(res);
    onScored?.(res, drill.name);
    if (apiOk && blob && blob.size > 1000) {
      const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
      api
        .uploadDrill(blob, `drill.${ext}`, {
          drill_id: drill.id,
          name: drill.name,
          phrase: drill.phrase,
          score: res.score,
          result: res,
        })
        .then(load)
        .catch((e) => setMsg(`Couldn't save that attempt (${e instanceof Error ? e.message : e}).`));
    }
  }

  function stopNow() {
    if (phase === "humming") stopHum.current?.();
    if (phase === "listening" && engine) finish(engine, startT, false);
  }

  const mine = attempts.filter((a) => a.drill_id === drill.id).sort((a, b) => b.id - a.id);
  const best: Record<string, number> = {};
  for (const a of attempts) if (a.score != null) best[a.drill_id] = Math.max(best[a.drill_id] ?? 0, a.score);

  return (
    <div className="lv-drills">
      {!only && <div className="lv-picker">
        {DRILLS.map((d) => {
          const Icon = DRILL_ICONS[d.id] ?? Sparkles;
          return (
            <button
              key={d.id}
              className={d.id === drill.id ? "on" : ""}
              onClick={() => pick(d.id)}
              disabled={phase !== "idle" && d.id !== drill.id}
            >
              <Icon size={18} aria-hidden />
              <span>{d.name}</span>
              {best[d.id] != null && <b className="lv-best">{Math.round(best[d.id])}</b>}
            </button>
          );
        })}
      </div>}

      <div className="lv-card has-help lv-stage">
        <Help>
          Hear the melody first, then say the phrase on that tune. The purple band is the target, your pitch shows up in
          pink. The score is about <i>shape</i>: speaking higher or lower overall doesn't cost points (your dots get
          shifted onto the band), but moving less than the melody does. The numbers on the left are Hz around your
          center pitch.
        </Help>
        <div className="lv-stage-head">
          <div>
            <h3>{drill.name}</h3>
            <div className="lv-phrase">“{drill.phrase}”</div>
          </div>
          <label className="lv-center" title="Drills are drawn around this pitch. It starts at your usual pitch from recent takes.">
            center
            <input
              type="number"
              min={100}
              max={320}
              step={5}
              value={center}
              onChange={(e) => setCenter(Math.max(100, Math.min(320, Number(e.target.value) || base.centerHz)))}
            />
            Hz
          </label>
        </div>
        <DrillCanvas drill={drill} center={center} engine={engine} phase={phase} startT={startT} humStart={humStart} humTick={humTick} result={result} />
        <p className="lv-tip">{drill.tip}</p>
        <div className="lv-acts">
          {phase === "idle" ? (
            <>
              <button className="ntm-cancel dp-small" onClick={playMelody}>
                <Volume2 size={16} aria-hidden /> Hear it
              </button>
              <button className="ntm-go dp-small" onClick={speak}>
                <Mic size={16} aria-hidden /> Say it
              </button>
            </>
          ) : (
            <button className="ntm-cancel dp-small" onClick={stopNow}>
              <Square size={14} aria-hidden /> {phase === "listening" ? "Done" : "Stop"}
            </button>
          )}
          {phase === "listening" && <span className="lv-listening">listening… stops when you go quiet</span>}
        </div>
        {msg && <p className="ntm-err">{msg}</p>}
        {result && (
          <div className="lv-result">
            <div className="lv-score">
              <b>{result.score}</b>
              <span>shape match</span>
            </div>
            <ul>
              <li>
                moved <b>{result.range_st}</b> of {result.target_range_st} semitones
              </li>
              <li>
                ending {result.end_move_st >= 0 ? "rose" : "fell"} <b>{Math.abs(result.end_move_st)}</b> st (melody:{" "}
                {result.target_end_move_st >= 0 ? "+" : ""}
                {result.target_end_move_st})
              </li>
              <li>
                around <b>{result.median_hz} Hz</b>
                {result.creak && <> · creak at the end</>}
              </li>
            </ul>
            {result.tips.map((t) => (
              <p key={t} className="lv-tip">
                {t}
              </p>
            ))}
          </div>
        )}
      </div>

      {!only && mine.length > 0 && (
        <div className="lv-card">
          <h3>Attempts</h3>
          <ul className="lv-attempts">
            {mine.slice(0, 8).map((a) => (
              <li key={a.id}>
                <span className="lv-chip">{a.score != null ? Math.round(a.score) : "—"}</span>
                <span className="cap">{fmtWhen(a.created_at)}</span>
                {a.audio && <AttemptPlayer src={audioUrl(a.audio)} />}
                <button
                  className="lv-icon-btn"
                  aria-label="Remove this attempt"
                  title="Remove (goes to Recently removed)"
                  onClick={() => api.deleteDrill(a.id).then(load).catch(() => {})}
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AttemptPlayer({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  const [on, setOn] = useState(false);
  return (
    <>
      <button
        className="lv-icon-btn"
        aria-label={on ? "Stop" : "Play"}
        onClick={() => {
          const a = ref.current;
          if (!a) return;
          if (on) {
            a.pause();
            a.currentTime = 0;
          } else a.play().catch(() => {});
        }}
      >
        {on ? <Square size={14} /> : <Play size={15} />}
      </button>
      <audio ref={ref} src={src} preload="none" onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => setOn(false)} />
    </>
  );
}
