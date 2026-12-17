import { useEffect, useRef, useState } from "react";
import type { EndingKind, Recording, ReferenceVoice } from "../types";
import { MASC, FEM, fmt } from "../zones";
import { PhraseArc } from "./PhraseArc";
import { ContourChart, ENDING_WORD } from "./ContourChart";
import { useAnnotations, Note } from "../annotations/AnnotationsProvider";
import { RichText } from "./RichText";
import { Help } from "./Help";

// Register & phrasing: the pitch contour, how phrases end (judged against each
// phrase's own pitch), the floor as a secondary line, and where dips happen.
export const DEFAULT_FLOOR = 165;

/** Floor slider: commits when you let go, then every take is re-scored from its saved pitch frames. */
function FloorControl({ value, busy, onChange }: { value: number; busy: boolean; onChange: (hz: number) => void }) {
  const [v, setV] = useState(value);
  const dragging = useRef(false);
  useEffect(() => setV(value), [value]);
  useEffect(() => {
    if (v === value || dragging.current) return;
    const t = window.setTimeout(() => onChange(v), 700);
    return () => window.clearTimeout(t);
  }, [v, value, onChange]);
  return (
    <div className="floor-ctl has-help">
      <Help>
        The pitch you count as “below register”. Around 165 Hz is roughly where voices start to read feminine. Moving
        it re-scores all your takes from their saved pitch data.
      </Help>
      <label>
        <span>
          Floor <b>{v} Hz</b>
        </span>
        <input
          type="range"
          min={120}
          max={210}
          step={5}
          value={v}
          onChange={(e) => setV(Number(e.target.value))}
          onPointerDown={() => (dragging.current = true)}
          onPointerUp={() => {
            dragging.current = false;
            if (v !== value) onChange(v);
          }}
          aria-label="Register floor in Hz"
        />
      </label>
      <span className="floor-note">
        {busy && "updating your takes…"}
        {!busy && value !== DEFAULT_FLOOR && (
          <button className="chip-btn" onClick={() => onChange(DEFAULT_FLOOR)}>
            reset to {DEFAULT_FLOOR}
          </button>
        )}
      </span>
    </div>
  );
}

const KIND_ORDER: EndingKind[] = ["rise", "level", "soft", "drop", "creak"];

export function RegisterSection({
  neutral = false,
  floor,
  prev,
  references,
}: {
  neutral?: boolean;
  /** Garden only: the adjustable floor */
  floor?: { value: number; busy: boolean; onChange: (hz: number) => void };
  prev?: Recording | null;
  references?: ReferenceVoice[];
} = {}) {
  const { recording, detail } = useAnnotations();
  const reg = recording.register;

  if (!reg || !detail) return <div className="empty">no register data for this {neutral ? "clip" : "take"} yet</div>;

  const positions = [
    { key: "onset", label: "phrase starts", v: reg.onset_sub_pct },
    { key: "mid", label: "mid-phrase", v: reg.mid_sub_pct },
    { key: "offset", label: "phrase endings", v: reg.offset_sub_pct },
  ];
  const worst = [...positions].sort((a, b) => (b.v ?? 0) - (a.v ?? 0))[0];
  const dEnd =
    prev?.register?.ending_hz != null && reg.ending_hz != null ? Math.round(reg.ending_hz - prev.register.ending_hz) : null;
  const ok = reg.endings_ok_pct;
  const kinds = reg.ending_kinds;
  const your = neutral ? "the" : "your";

  return (
    <div className="register">
      {floor && <FloorControl {...floor} />}

      <div className="contour-card has-help">
        <Help>
          {neutral ? "The" : "Your"} pitch through the whole clip. <span style={{ color: "#5e7fb8", fontWeight: 700 }}>Blue</span>{" "}
          stretches are under the floor ({reg.floor_hz} Hz). The dots underneath are phrase endings: pink held up, blue
          had a big drop.
        </Help>
        <ContourChart detail={detail} />
      </div>

      <div className="stat has-help" style={{ marginTop: 16 }}>
        <Help>
          Each ending is compared with the middle of its <i>own</i> phrase, so it's about the melody, not your overall
          pitch. A small fall is normal for statements, and rises are normal for questions. Only a big drop (more than
          ~4.5 semitones) counts against “held up”. The reference women hold up about 93% of the time. Creaky
          trail-offs don't count: they ended about 1 in 4 of the reference women's phrases. If your endings hold up
          but still land under the floor, it's your overall level, not the endings.
        </Help>
        <div className="label">
          <span>Endings</span>
        </div>
        <div className="value">
          {fmt(ok)}
          <small> % held up</small>
        </div>
        {kinds && (
          <div className="lv-counts">
            {KIND_ORDER.map((k) => (
              <span key={k} className={`lv-end lv-end-${k}`}>
                {ENDING_WORD[k]} <b>{kinds[k] ?? 0}</b>
              </span>
            ))}
          </div>
        )}
        <div className="arc-stats">
          <div>
            <b>{fmt(reg.ending_drop_st)}</b> st
            <span>average fall at the end</span>
          </div>
          <div>
            <b>{fmt(reg.ending_hz)}</b> Hz
            <span>
              typical landing
              {dEnd != null && dEnd !== 0 && (
                <>
                  {" "}
                  · {dEnd > 0 ? "+" : ""}
                  {dEnd} vs last take
                </>
              )}
            </span>
          </div>
          <div>
            <b>{fmt(reg.phrases_landed_pct)}</b> %
            <span>ended above the floor</span>
          </div>
        </div>
      </div>

      {reg.ending_hz != null && (
        <div className="stat has-help" style={{ marginTop: 16 }}>
          <Help>
            {neutral ? "The" : "Your"} typical pitch at the start, middle and late part of a phrase, and where it lands
            (the last 150 ms), next to the reference voices. Almost everyone's phrases drift down a little. The shape
            matters more than any single number.
          </Help>
          <div className="label">
            <span>Arc</span>
          </div>
          <PhraseArc recording={recording} prev={neutral ? null : prev} references={references} floor={reg.floor_hz} />
        </div>
      )}

      <div className="stat-grid" style={{ marginTop: 16 }}>
        <div className="stat has-help">
          <Help>Share of voiced time above the floor. Higher means a steadier register.</Help>
          <div className="label">
            <span>Above floor</span>
          </div>
          <div className="value">
            {fmt(reg.in_register_pct)}
            <small> %</small>
          </div>
        </div>
        <div className="stat has-help">
          <Help>
            How much {your} pitch moves while it's above the floor, in semitones. Drops below the floor are left out,
            because those are crashes, not melody (with them it'd read {fmt(reg.semitones_sd)} st).
          </Help>
          <div className="label">
            <span>Melody</span>
          </div>
          <div className="value">
            {fmt(reg.in_register_semitones_sd)}
            <small> st</small>
          </div>
        </div>
      </div>

      <div className="stat has-help" style={{ marginTop: 16 }}>
        <Help>Share of time spent under the floor at the start, middle and end of phrases. Taller = more dipping there.</Help>
        <div className="label">
          <span>Dips</span>
        </div>
        <div className="posbars">
          {positions.map((p) => {
            const v = p.v ?? 0;
            const h = Math.max(4, Math.min(100, v * 3));
            return (
              <div className="posbar" key={p.key}>
                <div className="posbar-track">
                  <div className="posbar-fill" style={{ height: `${h}%`, background: MASC }} />
                </div>
                <div className="posbar-val">{fmt(p.v)}%</div>
                <div className="posbar-lbl">{p.label}</div>
              </div>
            );
          })}
        </div>
        {!neutral && (
          <div className="res-summary" style={{ marginTop: 14, background: FEM + "22" }}>
            <Note id="note.register">
              <RichText>
                {ok != null && ok < 70 ? (
                  <>
                    Your endings drop a lot. Keep the last word floating, like there's more to say, and let it fall
                    just a little.
                  </>
                ) : (worst.v ?? 0) >= 5 ? (
                  <>
                    Most of your time under the floor is at <b>{worst.label}</b> ({fmt(worst.v)}%). Lift that spot,
                    or let your whole voice sit a little higher if that feels easy.
                  </>
                ) : (
                  <>You're holding steady through whole phrases. Nice. Watch the arc next.</>
                )}
              </RichText>
            </Note>
          </div>
        )}
      </div>
    </div>
  );
}
