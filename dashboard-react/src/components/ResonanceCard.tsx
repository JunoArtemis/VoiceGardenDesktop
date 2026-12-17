import type { Recording } from "../types";
import { F2_ZONES, F3_ZONES, zoneOf, fmt } from "../zones";
import { FormantGauge } from "./FormantGauge";
import { Note } from "../annotations/AnnotationsProvider";
import { Help } from "./Help";
import type { MetricKey } from "../metrics";

interface ResonanceCardProps {
  r: Recording;
  onExpand?: (key: MetricKey, rect: DOMRect) => void;
  /** raw numbers only — no summary / advice (Analyze tab) */
  neutral?: boolean;
}

export function ResonanceCard({ r, onExpand, neutral = false }: ResonanceCardProps) {
  const f = r.formants;
  const z2 = zoneOf(F2_ZONES, f.f2_hz);
  const z3 = zoneOf(F3_ZONES, f.f3_hz);
  // overall lean from the two reliable cues (F2, F3)
  const score = [z2, z3].reduce(
    (s, z) => s + (z?.name === "bright" ? 1 : z?.name === "deeper" ? -1 : 0),
    0,
  );

  let summary: JSX.Element;
  if (score >= 1)
    summary = (
      <>
        Your resonance <b>leans bright and light</b>. That's the cue that makes a voice read feminine beyond pitch.
        Lovely.
      </>
    );
  else if (score <= -1)
    summary = (
      <>
        Your resonance <b>leans deeper</b> right now. Totally workable, and usually the biggest lever after pitch.
      </>
    );
  else
    summary = (
      <>
        Your resonance is <b>in the middle</b>. A little more brightness will help it read lighter.
      </>
    );

  return (
    <div className="stat resonance has-help">
      <Help>
        Formants are {neutral ? "a" : "your"} voice's brightness, set by the size and shape of the throat and mouth.
        Pitch is <i>which note</i>, resonance is <i>the size of the room</i> it echoes in. Higher = smaller and
        brighter, which reads feminine. Measured on the steady middle of vowels, so consonants don't muddy it.
      </Help>
      <FormantGauge
        name="F2"
        desc="main brightness cue"
        value={f.f2_hz}
        zones={F2_ZONES}
        lo={1100}
        hi={2000}
        metricKey="f2"
        onExpand={onExpand}
      />
      <FormantGauge
        name="F3"
        desc="supports brightness"
        value={f.f3_hz}
        zones={F3_ZONES}
        lo={2100}
        hi={3400}
        metricKey="f3"
        onExpand={onExpand}
      />
      {!neutral && (
        <div className="res-summary">
          <Note id="note.resonance">{summary}</Note>
        </div>
      )}
      <div className="res-f1">
        <b>F1 = {fmt(f.f1_hz)} Hz.</b> Mostly says which <i>vowel</i> {neutral ? "is being spoken" : "you're on"}{" "}
        (how open the mouth is), so it's not much of a gender cue on its own.
      </div>
    </div>
  );
}
