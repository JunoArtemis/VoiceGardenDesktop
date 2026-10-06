import { useState } from "react";
import type { Recording, TargetVoice } from "../types";
import { LineChart, type Point, type ChartBand } from "./LineChart";
import {
  F2_ZONES,
  F3_ZONES,
  HNR_ZONES,
  MELODY_ZONES,
  PITCH_ZONES,
  WEIGHT_ZONES,
} from "../zones";
import {
  METRIC_BY_KEY,
  movement,
  show,
  showDelta,
  targetValue,
  val,
  type CoachKey,
} from "../coach/coachMetrics";

interface ChartDef {
  key: CoachKey;
  title: string;
  cap: string;
  color: string;
  bands?: ChartBand[];
  band?: [number, number];
  bandColor?: string;
}

const CHARTS: ChartDef[] = [
  { key: "pitch", title: "Pitch (avg)", cap: "pink = feminine zone (165 Hz+)", color: "#e07ab0", bands: PITCH_ZONES },
  { key: "ending", title: "Phrase-ending pitch", cap: "where your phrases land (last 150 ms) · same zones as pitch", color: "#d46aa0", bands: PITCH_ZONES },
  { key: "f2", title: "Resonance (F2)", cap: "higher = brighter / smaller-sounding", color: "#d99a4e", bands: F2_ZONES },
  { key: "weight", title: "Weight", cap: "lower = lighter · best read as your own trend", color: "#cf7fb0", bands: WEIGHT_ZONES },
  { key: "landed", title: "Phrase endings landed", cap: "% of phrases that stayed in register", color: "#5fb89a", band: [80, 100], bandColor: "#b8ecd8" },
  { key: "melody", title: "In-register melody", cap: "true expressiveness, crashes removed (st)", color: "#9b7ad0", bands: MELODY_ZONES },
  { key: "f3", title: "Resonance (F3)", cap: "supports brightness", color: "#c98a5a", bands: F3_ZONES },
  { key: "inreg", title: "Time in register", cap: "% of voiced speech above your register floor", color: "#4fa98a", band: [90, 100], bandColor: "#b8ecd8" },
  { key: "hnr", title: "Clarity (HNR)", cap: "higher = clearer, lower = breathier", color: "#8f86b8", bands: HNR_ZONES },
];

const SUMMARY_KEYS: CoachKey[] = ["pitch", "ending", "f2", "weight", "landed", "melody", "hnr"];

export function TrendsSection({
  recordings,
  targets,
}: {
  recordings: Recording[];
  targets: TargetVoice[];
}) {
  const [showAll, setShowAll] = useState(false);
  const R = recordings;
  const charts = showAll ? CHARTS : CHARTS.slice(0, 5);

  const mk = (key: CoachKey): Point[] =>
    R.map((r) => ({ label: r.id, y: val(METRIC_BY_KEY[key], r), title: `${r.date} · ${r.label}` }));

  // practice rhythm
  const dates = R.map((r) => r.date).filter(Boolean).sort();
  const days = new Set(dates).size;
  const span = dates.length > 1 ? Math.round((Date.parse(dates[dates.length - 1]) - Date.parse(dates[0])) / 864e5) : 0;
  const weekAgo = Date.now() - 7 * 864e5;
  const thisWeek = R.filter((r) => Date.parse(r.date) >= weekAgo).length;

  return (
    <div>
      {R.length >= 2 && (
        <div className="trend-top">
          <div className="trend-stats">
            <div><b>{R.length}</b><span>takes</span></div>
            <div><b>{days}</b><span>practice days</span></div>
            <div><b>{span}</b><span>days since first take</span></div>
            <div><b>{thisWeek}</b><span>takes this week</span></div>
          </div>
          <ProgressTable recordings={R} targets={targets} />
        </div>
      )}
      <div className="chart-grid">
        {R.length < 2 && (
          <p className="cap" style={{ gridColumn: "1/-1", margin: "0 0 4px" }}>
            add another recording to watch the lines grow 🌱
          </p>
        )}
        {charts.map((c) => (
          <div className="chart-card" key={c.key}>
            <h3>{c.title}</h3>
            <p className="cap">{c.cap}</p>
            <LineChart
              points={mk(c.key)}
              color={c.color}
              bands={c.bands}
              band={c.band}
              bandColor={c.bandColor}
              target={METRIC_BY_KEY[c.key].targetable ? targetValue(METRIC_BY_KEY[c.key], targets) : null}
            />
          </div>
        ))}
      </div>
      <button className="coach-link" style={{ marginTop: 10 }} onClick={() => setShowAll((s) => !s)}>
        {showAll ? "show fewer charts" : `show all ${CHARTS.length} charts`}
      </button>
    </div>
  );
}

function ProgressTable({ recordings, targets }: { recordings: Recording[]; targets: TargetVoice[] }) {
  const first = recordings[0];
  const latest = recordings[recordings.length - 1];
  return (
    <table className="progress">
      <thead>
        <tr>
          <th />
          <th>first (#{first.id})</th>
          <th>best</th>
          <th>latest (#{latest.id})</th>
          <th>change</th>
          {targets.length > 0 && <th>target</th>}
        </tr>
      </thead>
      <tbody>
        {SUMMARY_KEYS.map((k) => {
          const m = METRIC_BY_KEY[k];
          const vals = recordings
            .map((r) => ({ id: r.id, v: val(m, r) }))
            .filter((x): x is { id: number; v: number } => x.v !== null);
          if (vals.length < 1) return null;
          const tv = targets.length && m.targetable ? targetValue(m, targets) : null;
          // "best" = closest to target when there is one, else the good direction
          const best = vals.reduce((a, b) => {
            if (tv !== null && m.directional) return Math.abs(b.v - tv) < Math.abs(a.v - tv) ? b : a;
            if (m.better === "down") return b.v < a.v ? b : a;
            return b.v > a.v ? b : a;
          });
          const f = val(m, first);
          const l = val(m, latest);
          const mv = f !== null && l !== null ? movement(m, f, l) : "same";
          const towardTarget =
            tv !== null && m.directional && f !== null && l !== null && Math.abs(Math.abs(l - tv) - Math.abs(f - tv)) >= m.noise
              ? Math.abs(l - tv) < Math.abs(f - tv)
              : null;
          const cls = towardTarget === null ? mv : towardTarget ? "better" : "worse";
          return (
            <tr key={k}>
              <td>{m.label}</td>
              <td>{show(m, f)}</td>
              <td>
                {show(m, best.v)} <span className="cap">#{best.id}</span>
              </td>
              <td><b>{show(m, l)}</b></td>
              <td className={`chg ${cls}`}>{f !== null && l !== null ? showDelta(m, l - f) : "—"}</td>
              {targets.length > 0 && <td>{tv === null ? "—" : show(m, tv)}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
