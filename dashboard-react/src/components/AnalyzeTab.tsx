import { useCallback, useEffect, useMemo, useState } from "react";
import type { LabEntry, Recording, ReferenceVoice } from "../types";
import { PITCH_ZONES, LOUD_ZONES, SD_ZONES, HNR_ZONES, JITTER_ZONES, WEIGHT_ZONES, fmt } from "../zones";
import { StatCard } from "./StatCard";
import { ResonanceCard } from "./ResonanceCard";
import { RegisterSection } from "./RegisterSection";
import { WaveformPlayer } from "./WaveformPlayer";
import { NewTakeModal } from "./NewTakeModal";
import { MetricModal } from "./MetricModal";
import { METRICS, type MetricKey } from "../metrics";
import { AnnotationsProvider } from "../annotations/AnnotationsProvider";
import { AudioWaveform, ChartSpline, Columns2, Headphones, History, Plus, Target, Waves } from "lucide-react";
import { Help, SectionTitle } from "./Help";
import { HELP } from "./helpText";
import * as api from "../api";

// Analyze: measure any clip — a friend's voice, an experiment, something
// that isn't a practice take — with the same analysis as the Garden, but with
// no trends, no coaching and no directional advice. Kept in its own history.

const asRec = (e: LabEntry): Recording => ({ ...e, label: e.name });

interface Row {
  label: string;
  unit: string;
  get: (r: Recording) => number | null | undefined;
  decimals?: number;
}
const ROWS: Row[] = [
  { label: "Pitch (avg)", unit: "Hz", get: (r) => r.pitch.mean_hz },
  { label: "Pitch (median)", unit: "Hz", get: (r) => r.pitch.median_hz },
  { label: "Typical low", unit: "Hz", get: (r) => r.pitch.min_hz },
  { label: "Typical high", unit: "Hz", get: (r) => r.pitch.max_hz },
  { label: "Pitch variability", unit: "Hz", get: (r) => r.pitch.sd_hz },
  { label: "F1", unit: "Hz", get: (r) => r.formants.f1_hz },
  { label: "F2", unit: "Hz", get: (r) => r.formants.f2_hz },
  { label: "F3", unit: "Hz", get: (r) => r.formants.f3_hz },
  { label: "Weight (H1*–A3*)", unit: "dB", get: (r) => r.weight?.h1a3c_db, decimals: 1 },
  { label: "Clarity (HNR)", unit: "dB", get: (r) => r.voice_quality.hnr_db, decimals: 1 },
  { label: "Jitter", unit: "%", get: (r) => r.voice_quality.jitter_pct, decimals: 2 },
  { label: "Shimmer", unit: "%", get: (r) => r.voice_quality.shimmer_pct, decimals: 2 },
  { label: "Loudness", unit: "dB", get: (r) => r.intensity.mean_db, decimals: 1 },
  { label: "In-register time", unit: "%", get: (r) => r.register?.in_register_pct },
  { label: "Endings held up", unit: "%", get: (r) => r.register?.endings_ok_pct ?? r.register?.phrases_landed_pct },
  { label: "In-register melody", unit: "st", get: (r) => r.register?.in_register_semitones_sd, decimals: 1 },
  { label: "Length", unit: "s", get: (r) => r.duration_s, decimals: 1 },
];
const num = (v: number | null | undefined, d = 0) =>
  v == null || !isFinite(v) ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });

export function AnalyzeTab({
  takes,
  references,
  apiOk,
  onTargetsChanged,
  version,
  onDataChanged,
}: {
  takes: Recording[];
  references: ReferenceVoice[];
  apiOk: boolean;
  onTargetsChanged: () => void;
  version: number;
  onDataChanged: () => void;
}) {
  const [items, setItems] = useState<LabEntry[] | null>(null);
  const [selId, setSelId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);
  const [compareKey, setCompareKey] = useState<string>("");
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editNote, setEditNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [modal, setModal] = useState<{ key: MetricKey; rect: DOMRect } | null>(null);

  const load = useCallback(
    () =>
      api
        .listLab()
        .then((l) => setItems([...l].sort((a, b) => b.id - a.id)))
        .catch(() => setItems([])),
    [],
  );
  useEffect(() => {
    if (apiOk) load();
    else setItems([]);
  }, [apiOk, load, version]);

  const L = useMemo(() => items ?? [], [items]);
  const sel = L.find((e) => e.id === selId) ?? L[0] ?? null;
  const rec = sel ? asRec(sel) : null;

  useEffect(() => {
    setEditing(false);
    setMsg(null);
  }, [sel?.id]);

  const compareTo: { name: string; r: Recording } | null = useMemo(() => {
    if (!compareKey || !sel) return null;
    const [kind, id] = compareKey.split(":");
    if (kind === "lab") {
      const e = L.find((x) => x.id === Number(id));
      return e && e.id !== sel.id ? { name: e.name, r: asRec(e) } : null;
    }
    const t = takes.find((x) => x.id === Number(id));
    return t ? { name: `your take #${t.id}`, r: t } : null;
  }, [compareKey, sel, L, takes]);

  const remove = (id: number) =>
    api.deleteLab(id).then(() => {
      setConfirmDel(null);
      if (selId === id) setSelId(null);
      load();
      onDataChanged();
    });

  const saveEdit = () => {
    if (!sel) return;
    api.editLab(sel.id, { name: editName.trim() || sel.name, note: editNote.trim() }).then(() => {
      setEditing(false);
      load();
    });
  };

  const toTarget = () => {
    if (!sel) return;
    api
      .labToTarget(sel.id)
      .then(() => {
        setMsg(`“${sel.name}” is now one of your targets (Garden tab).`);
        onTargetsChanged();
      })
      .catch((e) => setMsg(String(e instanceof Error ? e.message : e)));
  };

  if (!apiOk)
    return (
      <div className="empty">
        Open the Voice Garden app (or run <code>uv run server.py</code>) to analyze clips here.
      </div>
    );

  return (
    <>
      <section className="tab-intro has-help">
        <Help>
          The same measurements for any voice clip: a friend, a creator, an experiment. Clips here stay out of your
          trends and coaching, and you can delete them whenever.
        </Help>
        <div>
          <h2 className="section-title" style={{ margin: 0 }}>
            <AudioWaveform size={22} aria-hidden className="section-icon" /> Analyze
          </h2>
          <p>Measure any clip.</p>
        </div>
        <button className="ntm-go" onClick={() => setAdding(true)}>
          <Plus size={17} aria-hidden /> Add a clip
        </button>
      </section>

      {items && L.length === 0 && (
        <div className="empty">nothing here yet. Record or upload a clip to see its numbers.</div>
      )}

      {sel && rec && (
        <AnnotationsProvider recording={rec} noAnnotations>
          <section>
            <div className="lab-head">
              {editing ? (
                <div className="lab-edit">
                  <input value={editName} onChange={(e) => setEditName(e.target.value)} aria-label="Name" />
                  <input
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    placeholder="note (optional)"
                    aria-label="Note"
                  />
                  <button className="ntm-go sm" onClick={saveEdit}>
                    Save
                  </button>
                  <button className="ntm-cancel sm" onClick={() => setEditing(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <>
                  <h2 className="section-title" style={{ margin: 0 }}>
                    <Headphones size={22} aria-hidden className="section-icon" /> {sel.name}
                    <span className="lab-date">
                      {sel.date} · {fmt(sel.duration_s, "s")}
                    </span>
                  </h2>
                  <div className="lab-actions">
                    <button
                      className="chip-btn"
                      onClick={() => {
                        setEditName(sel.name);
                        setEditNote(sel.note ?? "");
                        setEditing(true);
                      }}
                    >
                      rename
                    </button>
                    <button className="chip-btn" onClick={toTarget} title="Copy this clip into your targets">
                      <Target size={13} aria-hidden className="inline-icon" /> use as target
                    </button>
                  </div>
                </>
              )}
            </div>
            {sel.note && !editing && <p className="take-hint">{sel.note}</p>}
            {msg && <p className="lab-msg">{msg}</p>}
            {sel.audio && (
              <div className="lab-player">
                <WaveformPlayer src={sel.audio} duration={sel.duration_s} downloadName={`voice-clip-${sel.id}`} />
              </div>
            )}
            {sel.pitch.mean_hz == null && (
              <p className="take-hint">No speaking voice found in this clip. Silence, music or one steady tone?</p>
            )}
            <div className="stat-grid" style={{ marginTop: 14 }}>
              <StatCard
                title="Pitch"
                help={HELP.pitch}
                value={sel.pitch.mean_hz}
                unit="Hz"
                zones={PITCH_ZONES}
                lo={100}
                hi={260}
                metricKey="pitch"
                onExpand={(k, r) => setModal({ key: k, rect: r })}
                sub={<>median {fmt(sel.pitch.median_hz)} Hz</>}
              />
              <StatCard
                title="Range"
                value={sel.pitch.range_hz}
                unit="Hz"
                sub={
                  <>
                    {fmt(sel.pitch.min_hz)}–{fmt(sel.pitch.max_hz)} Hz
                  </>
                }
                help={
                  <>
                    {HELP.range}
                    {(sel.pitch.ignored_pct ?? 0) >= 0.5 && <> {sel.pitch.ignored_pct}% of readings were set aside as noise.</>}
                  </>
                }
              />
              <StatCard
                title="Loudness"
                value={sel.intensity.mean_db}
                unit="dB"
                zones={LOUD_ZONES}
                lo={45}
                hi={78}
                metricKey="loudness"
                onExpand={(k, r) => setModal({ key: k, rect: r })}
                help={HELP.loudness}
              />
              <StatCard
                title="Melody"
                value={sel.pitch.sd_hz}
                unit="Hz"
                zones={SD_ZONES}
                lo={0}
                hi={60}
                metricKey="sd"
                onExpand={(k, r) => setModal({ key: k, rect: r })}
                sub="pitch movement (SD)"
                help={HELP.melody}
              />
              <StatCard
                title="Clarity"
                value={sel.voice_quality.hnr_db}
                unit="dB"
                zones={HNR_ZONES}
                lo={0}
                hi={30}
                metricKey="hnr"
                onExpand={(k, r) => setModal({ key: k, rect: r })}
                sub="harmonics-to-noise"
                help={HELP.clarity}
              />
              <StatCard
                title="Steadiness"
                value={sel.voice_quality.jitter_pct}
                unit="%"
                zones={JITTER_ZONES}
                lo={0}
                hi={3}
                metricKey="jitter"
                onExpand={(k, r) => setModal({ key: k, rect: r })}
                sub={<>jitter · shimmer {fmt(sel.voice_quality.shimmer_pct)}%</>}
                help={HELP.steadiness}
              />
              <StatCard
                title="Weight"
                value={sel.weight?.h1a3c_db ?? null}
                unit="dB"
                zones={WEIGHT_ZONES}
                lo={0}
                hi={20}
                metricKey="weight"
                onExpand={(k, r) => setModal({ key: k, rect: r })}
                sub="lower = lighter"
                help={HELP.weight}
              />
            </div>
          </section>

          <section>
            <SectionTitle icon={Waves} title="Resonance" />
            <ResonanceCard r={rec} neutral onExpand={(k, r) => setModal({ key: k, rect: r })} />
          </section>

          <section>
            <SectionTitle icon={ChartSpline} title="Register" />
            <RegisterSection neutral references={references} />
          </section>

          <section>
            <SectionTitle icon={Columns2} title="Compare" help="Put this clip next to another clip or one of your takes." />
            <div className="stat lab-compare">
              <label className="lab-compare-pick">
                compare <b>{sel.name}</b> with{" "}
                <select value={compareKey} onChange={(e) => setCompareKey(e.target.value)}>
                  <option value="">— choose a clip —</option>
                  {L.filter((e) => e.id !== sel.id).length > 0 && (
                    <optgroup label="Analyzed clips">
                      {L.filter((e) => e.id !== sel.id).map((e) => (
                        <option key={e.id} value={`lab:${e.id}`}>
                          {e.name} ({e.date})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {takes.length > 0 && (
                    <optgroup label="Your takes">
                      {[...takes].reverse().map((t) => (
                        <option key={t.id} value={`take:${t.id}`}>
                          #{t.id} · {t.label} ({t.date})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
              {compareTo && (
                <table className="lab-table">
                  <thead>
                    <tr>
                      <th></th>
                      <th>{sel.name}</th>
                      <th>{compareTo.name}</th>
                      <th>difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ROWS.map((row) => {
                      const a = row.get(rec);
                      const b = row.get(compareTo.r);
                      const d = a != null && b != null ? b - a : null;
                      return (
                        <tr key={row.label}>
                          <td>{row.label}</td>
                          <td>
                            {num(a, row.decimals)} <small>{row.unit}</small>
                          </td>
                          <td>
                            {num(b, row.decimals)} <small>{row.unit}</small>
                          </td>
                          <td className="lab-diff">
                            {d == null ? "—" : `${d > 0 ? "+" : ""}${num(d, row.decimals)}`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </AnnotationsProvider>
      )}

      {L.length > 0 && (
        <section>
          <SectionTitle
            icon={History}
            title="History"
            help="Kept apart from your takes. Removed clips go to Recently removed under Data."
          />
          <div className="lab-list">
            {L.map((e) => (
              <div
                key={e.id}
                className={`lab-item${sel && e.id === sel.id ? " on" : ""}`}
                onClick={() => {
                  setSelId(e.id);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(k) => k.key === "Enter" && setSelId(e.id)}
              >
                <div className="lab-item-main">
                  <b>{e.name}</b>
                  <span>
                    {e.date} · {fmt(e.duration_s, "s")}
                  </span>
                </div>
                <div className="lab-item-chips">
                  <span>{fmt(e.pitch.mean_hz)} Hz</span>
                  <span>F2 {fmt(e.formants.f2_hz)}</span>
                  <span>HNR {fmt(e.voice_quality.hnr_db)}</span>
                </div>
                <div className="rec-del" onClick={(ev) => ev.stopPropagation()}>
                  {confirmDel === e.id ? (
                    <>
                      remove? <button onClick={() => remove(e.id)}>yes, remove</button>
                      <button onClick={() => setConfirmDel(null)}>keep</button>
                    </>
                  ) : (
                    <button onClick={() => setConfirmDel(e.id)}>remove</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {modal && rec && (
        <MetricModal
          metric={METRICS[modal.key]}
          recordings={[rec]}
          references={references}
          targets={[]}
          activeId={rec.id}
          origin={modal.rect}
          onClose={() => setModal(null)}
          clipMode
        />
      )}

      {adding && (
        <NewTakeModal
          mode="lab"
          onClose={() => setAdding(false)}
          onDone={(entry) => {
            setAdding(false);
            load().then(() => setSelId(entry.id));
            onDataChanged();
          }}
        />
      )}
    </>
  );
}
