import { useEffect, useRef, useState } from "react";
import { Help } from "../components/Help";
import type { LiveEngine } from "./engine";
import { COLORS, fmtHz, useLiveCanvas, type Baseline } from "./shared";

const SPAN_S = 10;
const HZ_LO = 70;
const HZ_HI = 420;

/** Ease a jumpy reading toward its new value (a light exponential filter). */
function useSmoothed(v: number | null, k = 0.3): number | null {
  const ref = useRef<number | null>(null);
  if (v == null) ref.current = null;
  else ref.current = ref.current == null ? v : ref.current + k * (v - ref.current);
  return ref.current;
}

function useTicker(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => set((x) => x + 1), ms);
    return () => window.clearInterval(t);
  }, [ms]);
}

export function PitchTrace({ engine, base, floor }: { engine: LiveEngine | null; base: Baseline; floor: number }) {
  const ref = useLiveCanvas(
    (g, w, h) => {
      const padL = 44;
      const padR = 8;
      const y = (hz: number) => h - 8 - ((Math.log(hz) - Math.log(HZ_LO)) / (Math.log(HZ_HI) - Math.log(HZ_LO))) * (h - 16);
      g.font = "11px ui-rounded, system-ui, sans-serif";
      g.textBaseline = "middle";
      for (const hz of [100, 150, 200, 250, 300, 400]) {
        g.strokeStyle = COLORS.grid;
        g.beginPath();
        g.moveTo(padL, y(hz));
        g.lineTo(w - padR, y(hz));
        g.stroke();
        g.fillStyle = COLORS.soft;
        g.fillText(`${hz}`, 6, y(hz));
      }
      const line = (hz: number | null, color: string, label: string, dash: number[]) => {
        if (!hz) return;
        g.setLineDash(dash);
        g.strokeStyle = color;
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(padL, y(hz));
        g.lineTo(w - padR, y(hz));
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = color;
        g.textAlign = "right";
        g.fillText(label, w - padR - 4, y(hz) - 8);
        g.textAlign = "left";
      };
      line(floor, COLORS.floor, "floor", [5, 4]);
      line(base.women.f0, COLORS.women, "women avg", [2, 4]);
      const tgt = base.targets.length ? base.targets.reduce((a, t) => a + (t.f0 ?? 0), 0) / base.targets.length : null;
      line(tgt, COLORS.target, "target", [8, 3]);
      if (!engine) return;
      const end = Math.max(engine.latestT, engine.now - 0.25);
      const x = (t: number) => padL + ((t - (end - SPAN_S)) / SPAN_S) * (w - padL - padR);
      g.strokeStyle = COLORS.live;
      g.lineWidth = 3;
      g.lineCap = "round";
      g.lineJoin = "round";
      let prev: { t: number; f0: number } | null = null;
      g.beginPath();
      for (const p of engine.points) {
        if (p.t < end - SPAN_S || p.f0 == null) {
          prev = null;
          continue;
        }
        if (prev && p.t - prev.t < 0.05) g.lineTo(x(p.t), y(p.f0));
        else g.moveTo(x(p.t), y(p.f0));
        prev = { t: p.t, f0: p.f0 };
      }
      g.stroke();
    },
    engine ? engine.subscribe.bind(engine) : null,
    [engine, base, floor],
  );
  return <canvas ref={ref} className="lv-canvas lv-trace" aria-label="Your pitch over the last 10 seconds" />;
}

function VowelChart({ engine, base }: { engine: LiveEngine | null; base: Baseline }) {
  const ref = useLiveCanvas(
    (g, w, h) => {
      const F2 = [700, 2900];
      const F1 = [200, 1000];
      const pad = 26;
      const padL = 52;
      const x = (f2: number) => padL + ((f2 - F2[0]) / (F2[1] - F2[0])) * (w - padL - 8);
      const y = (f1: number) => 8 + ((f1 - F1[0]) / (F1[1] - F1[0])) * (h - pad - 8);
      g.font = "11px ui-rounded, system-ui, sans-serif";
      g.fillStyle = COLORS.soft;
      g.strokeStyle = COLORS.grid;
      for (const f2 of [1000, 1500, 2000, 2500]) {
        g.beginPath();
        g.moveTo(x(f2), 8);
        g.lineTo(x(f2), h - pad);
        g.stroke();
        g.textAlign = "center";
        g.fillText(`${f2}`, x(f2), h - 10);
      }
      g.textBaseline = "middle";
      for (const f1 of [300, 500, 700, 900]) {
        g.beginPath();
        g.moveTo(padL, y(f1));
        g.lineTo(w - 8, y(f1));
        g.stroke();
        g.textAlign = "right";
        g.fillText(`${f1}`, padL - 6, y(f1));
      }
      // axis titles: F1 down the side (higher F1 = more open vowel), F2 along the bottom
      g.save();
      g.translate(11, 8 + (h - pad - 8) / 2);
      g.rotate(-Math.PI / 2);
      g.textAlign = "center";
      g.fillText("F1 (Hz) · more open ↓", 0, 0);
      g.restore();
      g.textBaseline = "alphabetic";
      g.textAlign = "left";
      g.fillText("F2 (Hz) → brighter", w - 118, h - pad - 6);
      const dot = (f2: number | null, f1: number | null, color: string, r: number, fill = true) => {
        if (!f2 || !f1) return;
        g.beginPath();
        g.arc(x(f2), y(f1), r, 0, Math.PI * 2);
        if (fill) {
          g.fillStyle = color;
          g.fill();
        } else {
          g.strokeStyle = color;
          g.lineWidth = 2.5;
          g.stroke();
        }
      };
      for (const r of base.refs) dot(r.f2, r.f1, r.gender === "f" ? "rgba(240,143,191,0.35)" : "rgba(127,166,201,0.35)", 4);
      dot(base.women.f2, base.women.f1, COLORS.women, 7);
      dot(base.men.f2, base.men.f1, COLORS.men, 7);
      for (const t of base.targets) {
        if (!t.f2 || !t.f1) continue;
        const cx = x(t.f2);
        const cy = y(t.f1);
        g.fillStyle = COLORS.target;
        g.beginPath();
        for (let i = 0; i < 10; i++) {
          const a = (Math.PI / 5) * i - Math.PI / 2;
          const rr = i % 2 ? 3.5 : 8;
          g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
        }
        g.fill();
      }
      dot(base.you.f2, base.you.f1, COLORS.you, 8, false);
      if (!engine) return;
      const now = engine.latestT;
      const trail = engine.snaps.filter((s) => s.voiced && s.f1 && s.f2 && s.t > now - 3);
      trail.forEach((s, i) => {
        g.globalAlpha = 0.15 + (0.6 * (i + 1)) / trail.length;
        dot(s.f2, s.f1, COLORS.live, 4);
      });
      g.globalAlpha = 1;
      const last = trail[trail.length - 1];
      if (last && now - last.t < 0.4) {
        dot(last.f2, last.f1, COLORS.live, 9);
        dot(last.f2, last.f1, "#fff", 3);
      }
    },
    engine ? engine.subscribe.bind(engine) : null,
    [engine, base],
  );
  return <canvas ref={ref} className="lv-canvas lv-vowel" aria-label="Resonance: your vowels on an F1/F2 chart" />;
}

function Scale({
  lo,
  hi,
  marks,
  value,
  left,
  right,
}: {
  lo: number;
  hi: number;
  marks: { v: number | null; label: string; color: string }[];
  value: number | null;
  left: string;
  right: string;
}) {
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  return (
    <div className="lv-scale">
      <div className="lv-scale-bar">
        {marks.map(
          (m) =>
            m.v != null && (
              <span key={m.label} className="lv-mark" style={{ left: pos(m.v), borderColor: m.color }} title={`${m.label}: ${m.v.toFixed(1)}`} />
            ),
        )}
        {value != null && <span className="lv-needle" style={{ left: pos(value) }} />}
      </div>
      <div className="lv-scale-ends">
        <span>{left}</span>
        <span>{right}</span>
      </div>
      <div className="lv-legend">
        {marks.map(
          (m) =>
            m.v != null && (
              <span key={m.label}>
                <i style={{ background: m.color }} /> {m.label}
              </span>
            ),
        )}
      </div>
    </div>
  );
}

export function Meters({ engine, base, floor }: { engine: LiveEngine | null; base: Baseline; floor: number }) {
  useTicker(300);
  const f0 = engine?.recent("f0", 0.4) ?? null;
  const f0Avg = engine?.recent("f0", 10, 5) ?? null;
  const f2 = engine?.recent("f2", 3, 3) ?? null;
  const f1 = engine?.recent("f1", 3, 3) ?? null;
  const w = useSmoothed(engine?.steady("h1a3c", 4, 4) ?? null);
  const ws = [base.women.w, base.men.w, base.you.w, w].filter((v): v is number => v != null);
  const wLo = Math.min(...ws, 4) - 3;
  const wHi = Math.max(...ws, 16) + 3;
  return (
    <div className="lv-grid">
      <div className="lv-card has-help lv-wide">
        <Help>
          Your pitch over the last 10 seconds. The dashed lines are your register floor, the reference women's average
          and your active target. Speech pitch is supposed to move. Watch where it <i>lives</i> and where phrases end.
        </Help>
        <h3>Pitch</h3>
        <div className="lv-big">
          {fmtHz(f0)} <span>avg {fmtHz(f0Avg)}</span>
        </div>
        <PitchTrace engine={engine} base={base} floor={floor} />
      </div>

      <div className="lv-card has-help">
        <Help>
          Each pink dot is a vowel you just made: F2 sideways (further right = brighter), F1 down. Brighter resonance
          (higher F2) is one of the strongest cues people hear. Hold an “ee” or “ah” and shape your mouth and tongue (a
          smile, tongue forward) to watch it move. The green ring is your recent takes, the stars are your targets, the
          big dots are the reference averages.
        </Help>
        <h3>Resonance</h3>
        <div className="lv-big">
          {f2 ? `${Math.round(f2)} Hz` : "—"} <span>F2 · F1 {f1 ? Math.round(f1) : "—"}</span>
        </div>
        <VowelChart engine={engine} base={base} />
        <div className="lv-legend">
          <span>
            <i style={{ background: COLORS.women }} /> women
          </span>
          <span>
            <i style={{ background: COLORS.men }} /> men
          </span>
          <span>
            <i style={{ background: COLORS.you }} /> you (takes)
          </span>
          {base.targets.length > 0 && (
            <span>
              <i style={{ background: COLORS.target }} /> targets
            </span>
          )}
        </div>
      </div>

      <div className="lv-col">
        <div className="lv-card has-help">
          <Help>
            Weight is how thick and pressed your vocal folds sound: lower = lighter. It's the same measure as your takes
            (corrected H1*–A3*), averaged over the last 3 seconds of voice. It doesn't split men and women cleanly, so
            watch your own direction. Try a softer, slightly airy start and see the needle move left.
          </Help>
          <h3>Weight</h3>
          <div className="lv-big">{w != null ? `${w.toFixed(1)} dB` : "—"}</div>
          <Scale
            lo={wLo}
            hi={wHi}
            value={w}
            left="lighter"
            right="heavier"
            marks={[
              { v: base.women.w, label: "women", color: COLORS.women },
              { v: base.men.w, label: "men", color: COLORS.men },
              { v: base.you.w, label: "you", color: COLORS.you },
            ]}
          />
        </div>
        <div className="lv-card has-help">
          <Help>
            Mic level. Quiet speech hides resonance and makes everything harder to measure, so if numbers keep dropping
            out, get closer or speak up a little.
          </Help>
          <h3>Volume</h3>
          <div className="lv-level">
            <span style={{ width: `${Math.round((engine?.level ?? 0) * 100)}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
}
