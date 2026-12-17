import { X } from "lucide-react";
import { useState } from "react";
import type { Recording, TargetVoice } from "../types";
import { targetGaps, show, round, type TargetGap } from "../coach/coachMetrics";
import { Target } from "lucide-react";
import { WaveformPlayer } from "./WaveformPlayer";

// Target voices: voices the user wants to move toward. Each is measured with
// the same analyzer; the "active" ones are averaged into one target profile and
// the active take is compared against it, metric by metric, with direction.
export function TargetSection({
  targets,
  activeIds,
  onToggle,
  onAdd,
  onDelete,
  recording,
  prev,
  canEdit,
}: {
  targets: TargetVoice[];
  activeIds: number[];
  onToggle: (id: number) => void;
  onAdd: () => void;
  onDelete: (id: number) => void;
  recording: Recording | null;
  prev: Recording | null;
  canEdit: boolean;
}) {
  const active = targets.filter((t) => activeIds.includes(t.id));
  const gaps = recording ? targetGaps(recording, prev, active) : [];

  if (!targets.length) {
    return (
      <div className="tg-empty">
        <p>
          <b>Got a voice you'd love to sound more like?</b> Add a clip of it. It's measured like your takes, and
          you'll see which way to move (brighter, lighter, higher, lower) and whether each take got closer.
        </p>
        {canEdit ? (
          <button className="ntm-go" onClick={onAdd}>
            <Target size={17} aria-hidden /> Add a target
          </button>
        ) : (
          <p className="tg-note">Open the Voice Garden app to add targets.</p>
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="tg-cards">
        {targets.map((t) => (
          <TargetCard
            key={t.id}
            t={t}
            on={activeIds.includes(t.id)}
            onToggle={() => onToggle(t.id)}
            onDelete={() => onDelete(t.id)}
            canEdit={canEdit}
          />
        ))}
        {canEdit && (
          <button className="tg-add" onClick={onAdd}>
            + add another voice
          </button>
        )}
      </div>

      {recording && active.length > 0 && (
        <div className="tg-compare">
          <h4 className="coach-h">
            Take #{recording.id} vs {active.length === 1 ? `“${active[0].name}”` : `your ${active.length} targets (averaged)`}
          </h4>
          <div className="tg-legend">
            <span><i className="lg you" /> this take</span>
            <span><i className="lg tgt" /> target</span>
            {prev && <span><i className="lg prev" /> take #{prev.id}</span>}
          </div>
          {gaps.map((g) => (
            <GapRow key={g.metric.key} g={g} />
          ))}
          <p className="tg-note">
            A few Hz or tenths of a dB is noise. Recording both voices the same way (ideally the same passage) makes
            this a lot more accurate.
          </p>
        </div>
      )}
      {recording && active.length === 0 && (
        <p className="tg-note">Tick a target above to compare it with this take.</p>
      )}
    </div>
  );
}

function TargetCard({
  t,
  on,
  onToggle,
  onDelete,
  canEdit,
}: {
  t: TargetVoice;
  on: boolean;
  onToggle: () => void;
  onDelete: () => void;
  canEdit: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className={`tg-card${on ? " on" : ""}`}>
      <div className="tg-top">
        <label className="tg-check">
          <input type="checkbox" checked={on} onChange={onToggle} disabled={!canEdit} />
          <b>{t.name}</b>
        </label>
        {canEdit &&
          (confirm ? (
            <span className="tg-del">
              <button onClick={onDelete}>delete</button>
              <button onClick={() => setConfirm(false)}>keep</button>
            </span>
          ) : (
            <button className="tg-x" onClick={() => setConfirm(true)} aria-label={`Remove ${t.name}`}>
              <X size={18} aria-hidden />
            </button>
          ))}
      </div>
      <div className="tg-chips">
        <span>{round(t.pitch.mean_hz ?? 0, 0)} Hz</span>
        <span>F2 {round(t.formants.f2_hz ?? 0, 0)}</span>
        {t.weight?.h1a3c_db != null && <span>weight {round(t.weight.h1a3c_db, 1)}</span>}
      </div>
      {t.audio && <WaveformPlayer src={t.audio} duration={t.duration_s ?? undefined} downloadName={`${t.name}${t.audio.slice(t.audio.lastIndexOf("."))}`} />}
    </div>
  );
}

function GapRow({ g }: { g: TargetGap }) {
  const m = g.metric;
  const pts = [g.you, g.target, ...(g.prevGap !== null ? [g.target - g.prevGap] : [])];
  const lo = Math.min(...pts) - m.scale * 0.6;
  const hi = Math.max(...pts) + m.scale * 0.6;
  const pct = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const prevVal = g.prevGap !== null ? g.target - g.prevGap : null;
  const a = Math.min(g.you, g.target);
  const b = Math.max(g.you, g.target);

  return (
    <div className="tg-row">
      <div className="tg-label">{m.label}</div>
      <div className="tg-track" title={`you ${show(m, g.you)} · target ${show(m, g.target)}`}>
        <div className="tg-span" style={{ left: pct(a), width: `calc(${pct(b)} - ${pct(a)})` }} />
        {prevVal !== null && <span className="tg-dot prev" style={{ left: pct(prevVal) }} />}
        <span className="tg-dot tgt" style={{ left: pct(g.target) }} />
        <span className="tg-dot you" style={{ left: pct(g.you) }} />
      </div>
      <div className="tg-verdict">
        {g.matched ? (
          <span className="tg-ok">on target</span>
        ) : g.beyond ? (
          <span className="tg-ok">already past it</span>
        ) : (
          <>
            <b>{g.towardWord}</b> by {show(m, Math.abs(g.gap))}
            {g.closer === true && <span className="tg-closer"> · closer than last take</span>}
            {g.closer === false && <span className="tg-further"> · a bit further than last take</span>}
          </>
        )}
      </div>
    </div>
  );
}
