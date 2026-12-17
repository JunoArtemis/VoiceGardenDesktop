import { Bot, MessageCircle, Phone } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { byChrono, type ConvoAnswer, type Recording } from "../types";
import { fmt } from "../zones";
import * as api from "../api";
import { WaveformPlayer } from "../components/WaveformPlayer";

// How did the voice hold up in conversation, compared with reading?
// Every number here comes from the same analysis as the Garden. The baseline is
// the average of your last three reading takes, so the "gap" is what thinking
// on your feet costs your voice right now.

type Measured = Pick<Recording, "pitch" | "formants" | "weight" | "voice_quality" | "register" | "duration_s">;

interface MetricDef {
  key: string;
  label: string;
  unit: string;
  get: (r: Measured) => number | null | undefined;
  /** which way is closer to the trained voice; null = no direction */
  better: "up" | "down" | null;
  /** differences smaller than this are "about the same" */
  noise: number;
  decimals: number;
  explain: string;
}

export const GAP_METRICS: MetricDef[] = [
  { key: "pitch", label: "Pitch (median)", unit: "Hz", get: (r) => r.pitch.median_hz, better: "up", noise: 5, decimals: 0,
    explain: "your typical pitch" },
  { key: "landing", label: "Phrase landings", unit: "Hz", get: (r) => r.register?.ending_hz, better: "up", noise: 6, decimals: 0,
    explain: "where your phrases end up (last 150 ms)" },
  { key: "starts", label: "Phrase starts below floor", unit: "%", get: (r) => r.register?.onset_sub_pct, better: "down", noise: 3, decimals: 0,
    explain: "restarting low after a pause to think" },
  { key: "inreg", label: "Time above floor", unit: "%", get: (r) => r.register?.in_register_pct, better: "up", noise: 3, decimals: 0,
    explain: "share of voiced time above your register floor" },
  { key: "f2", label: "Resonance (F2)", unit: "Hz", get: (r) => r.formants.f2_hz, better: "up", noise: 40, decimals: 0,
    explain: "brightness; free speech uses different vowels, so read it loosely" },
  { key: "weight", label: "Weight", unit: "dB", get: (r) => r.weight?.h1a3c_db, better: "down", noise: 0.8, decimals: 1,
    explain: "lower = lighter" },
  { key: "melody", label: "In-register melody", unit: "st", get: (r) => r.register?.in_register_semitones_sd, better: "up", noise: 0.3,
    decimals: 1, explain: "how much your pitch moves while staying up" },
];

/** Duration-weighted mean of a metric over several clips. */
function wmean(items: Measured[], get: MetricDef["get"]): number | null {
  let s = 0;
  let w = 0;
  for (const it of items) {
    const v = get(it);
    const d = it.duration_s ?? 1;
    if (v != null && isFinite(v)) {
      s += v * d;
      w += d;
    }
  }
  return w ? s / w : null;
}

export function readingBaseline(takes: Recording[]): Recording[] {
  return [...takes].sort(byChrono).slice(-3);
}

export interface GapRow {
  def: MetricDef;
  reading: number | null;
  convo: number | null;
  gap: number | null;
  verdict: "held" | "slipped" | "better" | "same" | null;
}

export function gapRows(answers: Measured[], baseline: Measured[]): GapRow[] {
  return GAP_METRICS.map((def) => {
    const reading = baseline.length ? wmean(baseline, def.get) : null;
    const convo = wmean(answers, def.get);
    const gap = reading != null && convo != null ? convo - reading : null;
    let verdict: GapRow["verdict"] = null;
    if (gap != null) {
      if (Math.abs(gap) < def.noise) verdict = "held";
      else if (!def.better) verdict = "same";
      else verdict = (gap > 0) === (def.better === "up") ? "better" : "slipped";
    }
    return { def, reading, convo, gap, verdict };
  });
}

/** Pitch drift within answers: median of the first vs last 12 s of voicing (answers ≥ 25 s). */
function useDrift(answers: ConvoAnswer[]) {
  const [drift, setDrift] = useState<{ start: number; end: number; n: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const long = answers.filter((a) => (a.duration_s ?? 0) >= 25 && a.detail);
    Promise.all(long.map((a) => api.fetchDetail(a.detail))).then((ds) => {
      if (!alive) return;
      const med = (xs: number[]) => {
        const s = [...xs].sort((a, b) => a - b);
        return s.length ? s[s.length >> 1] : null;
      };
      const starts: number[] = [];
      const ends: number[] = [];
      for (const d of ds) {
        if (!d) continue;
        const v = d.frames.t.map((t, i) => [t, d.frames.hz[i]] as const).filter((x): x is [number, number] => !!x[1]);
        if (v.length < 40) continue;
        const tEnd = v[v.length - 1][0];
        const a = med(v.filter(([t]) => t <= v[0][0] + 12).map(([, h]) => h));
        const b = med(v.filter(([t]) => t >= tEnd - 12).map(([, h]) => h));
        if (a && b) {
          starts.push(a);
          ends.push(b);
        }
      }
      setDrift(
        starts.length
          ? {
              start: starts.reduce((x, y) => x + y, 0) / starts.length,
              end: ends.reduce((x, y) => x + y, 0) / ends.length,
              n: starts.length,
            }
          : null,
      );
    });
    return () => {
      alive = false;
    };
  }, [answers]);
  return drift;
}

/** "+3", "−1.2", and never "-0" */
export function signed(v: number, decimals: number): string {
  const t = v.toFixed(decimals);
  if (Number(t) === 0) return (0).toFixed(decimals);
  return v > 0 ? `+${t}` : t;
}

const VERDICT_TEXT: Record<NonNullable<GapRow["verdict"]>, string> = {
  held: "held",
  better: "even better",
  slipped: "room to grow",
  same: "different",
};

export function SessionResults({
  answers,
  takes,
  onDeleteAnswer,
}: {
  answers: ConvoAnswer[];
  takes: Recording[];
  onDeleteAnswer: (id: number) => void;
}) {
  const sorted = useMemo(() => [...answers].sort((a, b) => a.turn - b.turn || a.id - b.id), [answers]);
  const base = useMemo(() => readingBaseline(takes), [takes]);
  const rows = useMemo(() => gapRows(sorted, base), [sorted, base]);
  const drift = useDrift(sorted);
  const [confirm, setConfirm] = useState<number | null>(null);
  const directional = rows.filter((r) => r.verdict && r.def.better);
  const held = directional.filter((r) => r.verdict === "held" || r.verdict === "better").length;
  const worst = directional
    .filter((r) => r.verdict === "slipped")
    .sort((a, b) => Math.abs(b.gap! / b.def.noise) - Math.abs(a.gap! / a.def.noise))[0];
  const total = sorted.reduce((s, a) => s + (a.duration_s ?? 0), 0);

  if (!sorted.length) return <p className="cap">No answers were saved in this session.</p>;

  return (
    <div className="cv-results">
      <div className="cv-res-head">
        <div>
          <h3>
            {base.length ? (
              <>
                Your voice held on <b>{held}</b> of {directional.length} measures
              </>
            ) : (
              "Your conversation numbers"
            )}
          </h3>
          <p className="cap">
            {sorted.length} answer{sorted.length === 1 ? "" : "s"} · {Math.round(total)} s of talking ·{" "}
            {sorted[0].mode === "practice" ? "practice (with the pitch light)" : "test (no feedback)"}
          </p>
          {worst && (
            <p className="cv-worst">
              Biggest difference from reading: <b>{worst.def.label.toLowerCase()}</b> ({signed(worst.gap!, worst.def.decimals)}{" "}
              {worst.def.unit}): {worst.def.explain}.
            </p>
          )}
          {!base.length && (
            <p className="cap">Record a reading take in the Garden to compare talking with reading.</p>
          )}
        </div>
      </div>

      <table className="lab-table cv-gap">
        <thead>
          <tr>
            <th></th>
            <th>reading{base.length ? ` (last ${base.length} take${base.length === 1 ? "" : "s"})` : ""}</th>
            <th>this conversation</th>
            <th>gap</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.def.key} title={r.def.explain}>
              <td>{r.def.label}</td>
              <td>
                {r.reading == null ? "—" : r.reading.toFixed(r.def.decimals)} <small>{r.def.unit}</small>
              </td>
              <td>
                {r.convo == null ? "—" : r.convo.toFixed(r.def.decimals)} <small>{r.def.unit}</small>
              </td>
              <td className="lab-diff">{r.gap == null ? "—" : signed(r.gap, r.def.decimals)}</td>
              <td>{r.verdict && <span className={`cv-verdict ${r.verdict}`}>{VERDICT_TEXT[r.verdict]}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {drift && (
        <p className="cv-drift">
          <b>Within an answer:</b> your pitch started around <b>{Math.round(drift.start)} Hz</b> and finished around{" "}
          <b>{Math.round(drift.end)} Hz</b>
          {Math.abs(drift.end - drift.start) < 5
            ? ". Steady the whole way."
            : drift.end < drift.start
              ? ". It sinks as you keep talking, so try a quick reset midway (a breath and a light “mm-hm”)."
              : ". It rises as you warm up."}{" "}
          <span className="cap">
            (first vs last 12 s, {drift.n} longer answer{drift.n === 1 ? "" : "s"})
          </span>
        </p>
      )}

      <div className="cv-answers">
        {sorted.map((a) => (
          <div key={a.id} className="cv-ans">
            <div className="cv-ans-q">
              <span className="cv-by">
                {a.prompt_by === "claude" ? <Bot size={16} aria-label="Claude" /> : a.prompt_by === "script" ? <Phone size={16} aria-label="script" /> : <MessageCircle size={16} aria-label="card" />}
              </span>
              <b>{a.prompt}</b>
            </div>
            {a.transcript && <p className="cv-ans-t">“{a.transcript}”</p>}
            <div className="lab-item-chips">
              <span>{fmt(a.duration_s, "s")}</span>
              <span>{fmt(a.pitch.median_hz)} Hz</span>
              <span>landing {fmt(a.register?.ending_hz)} Hz</span>
              <span>{fmt(a.register?.in_register_pct)}% above floor</span>
              {a.think_s > 0 && <span>thought {Math.round(a.think_s)} s</span>}
            </div>
            {a.audio && <WaveformPlayer src={a.audio} duration={a.duration_s} downloadName={`conversation-answer-${a.id}`} />}
            <div className="rec-del">
              {confirm === a.id ? (
                <>
                  remove this answer? <button onClick={() => onDeleteAnswer(a.id)}>yes, remove</button>
                  <button onClick={() => setConfirm(null)}>keep</button>
                </>
              ) : (
                <button onClick={() => setConfirm(a.id)}>remove</button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
