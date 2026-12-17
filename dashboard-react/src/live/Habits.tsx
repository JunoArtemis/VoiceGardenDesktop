import { useEffect, useRef, useState } from "react";
import { Help } from "../components/Help";
import type { LiveEngine } from "./engine";
import type { Baseline } from "./shared";

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
};
const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
};
const semis = (a: number, b: number) => 12 * Math.log2(a / b);

export interface Ending {
  t: number;
  kind: "rise" | "level" | "soft" | "drop" | "creak";
  st: number;
  endHz: number;
  belowFloor: boolean;
  onsetMs: number | null;
}

const ENDING_LABEL: Record<Ending["kind"], string> = {
  rise: "rose",
  level: "level",
  soft: "soft fall",
  drop: "big drop",
  creak: "creak",
};

/** Classify how a phrase ended, relative to its own middle (semitones). */
export function classifyEnding(dropSt: number, creak: boolean): Ending["kind"] {
  if (creak) return "creak";
  if (dropSt >= 1.5) return "rise";
  if (dropSt > -1.5) return "level";
  if (dropSt >= -4.5) return "soft";
  return "drop";
}

function onsetRise(engine: LiveEngine, start: number): number | null {
  const env = engine.env;
  const before = env.filter((e) => e.t >= start - 0.35 && e.t < start - 0.08).map((e) => e.rms);
  const win = env.filter((e) => e.t >= start - 0.1 && e.t <= start + 0.15);
  if (before.length < 5 || win.length < 10) return null;
  const noise = Math.min(...before);
  const peak = Math.max(...win.map((e) => e.rms));
  if (peak < Math.max(noise * 5, 0.01)) return null; // came out of speech, not silence
  const lo = noise + 0.1 * (peak - noise);
  const hi = noise + 0.9 * (peak - noise);
  const a = win.find((e) => e.rms >= lo);
  const b = win.find((e) => e.rms >= hi);
  return a && b ? Math.max(0, Math.round((b.t - a.t) * 1000)) : null;
}

export function Habits({ engine, base, floor }: { engine: LiveEngine | null; base: Baseline; floor: number }) {
  const [endings, setEndings] = useState<Ending[]>([]);
  const [, setTick] = useState(0);
  const state = useRef<{ until: number; cur: { start: number; pts: { t: number; f0: number }[] } | null; last: number }>({
    until: 0,
    cur: null,
    last: 0,
  });

  useEffect(() => {
    if (!engine) return;
    state.current = { until: engine.latestT, cur: null, last: 0 };
    const t = window.setInterval(() => {
      const s = state.current;
      for (const p of engine.points) {
        if (p.t <= s.until) continue;
        s.until = p.t;
        if (p.f0 == null) continue;
        if (!s.cur || p.t - s.last > 0.35) {
          if (s.cur) finalize(s.cur);
          s.cur = { start: p.t, pts: [] };
        }
        s.cur.pts.push({ t: p.t, f0: p.f0 });
        s.last = p.t;
      }
      if (s.cur && engine.latestT - s.last > 0.4) {
        finalize(s.cur);
        s.cur = null;
      }
      setTick((x) => x + 1);
    }, 250);
    function finalize(ph: { start: number; pts: { t: number; f0: number }[] }) {
      if (ph.pts.length < 12) return;
      const f = ph.pts.map((p) => p.f0);
      const med = median(f);
      const last = ph.pts[ph.pts.length - 1].t;
      const span = last - ph.start;
      const endHz = median(ph.pts.filter((p) => p.t >= last - 0.15).map((p) => p.f0));
      const midPts = ph.pts.filter((p) => p.t >= ph.start + span * 0.3 && p.t <= ph.start + span * 0.7).map((p) => p.f0);
      const mid = midPts.length ? median(midPts) : med;
      const creak = ph.pts.some((p) => p.t >= last - 0.25 && p.f0 < 0.62 * med);
      const drop = semis(endHz, mid);
      const e: Ending = {
        t: last,
        kind: classifyEnding(drop, creak),
        st: Math.round(drop * 10) / 10,
        endHz: Math.round(endHz),
        belowFloor: endHz < floor,
        onsetMs: onsetRise(engine!, ph.start),
      };
      setEndings((xs) => [e, ...xs].slice(0, 40));
    }
    return () => window.clearInterval(t);
  }, [engine, floor]);

  // melody over the last 20 s
  const cut = (engine?.latestT ?? 0) - 20;
  const f0s = (engine?.points ?? []).filter((p) => p.t >= cut && p.f0).map((p) => p.f0 as number);
  let sd: number | null = null;
  let range: number | null = null;
  if (f0s.length >= 40) {
    const m = median(f0s);
    // leave out creaky dips (as the Garden's melody does): they're not melody
    const s = f0s.filter((f) => f >= 0.62 * m).map((f) => semis(f, m));
    const mean = s.reduce((a, b) => a + b, 0) / s.length;
    sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / (s.length - 1));
    range = pct(s, 0.9) - pct(s, 0.1);
  }
  const sib = (engine?.sib ?? []).filter((r) => r.t >= cut).map((r) => r.khz);
  const sibNow = sib.length >= 4 ? median(sib) : null;
  const sibAll = (engine?.sib ?? []).map((r) => r.khz);
  const sibSession = sibAll.length >= 8 ? median(sibAll) : null;

  const counts = endings.reduce<Record<string, number>>((a, e) => ((a[e.kind] = (a[e.kind] ?? 0) + 1), a), {});
  const onsets = endings.filter((e) => e.onsetMs != null).slice(0, 12);
  const onsetKind = (ms: number) => (ms < 15 ? "firm" : ms < 35 ? "medium" : "soft");

  return (
    <div className="lv-grid">
      <div className="lv-card has-help">
        <Help>
          How much your pitch moves while you talk, over the last 20 seconds: the spread (SD) and the range you
          use most of the time, in semitones. A more varied melody is one of the cues listeners link with a
          feminine voice. Flat and monotone reads the other way. Talk normally for a bit to fill it in.
        </Help>
        <h3>Melody</h3>
        <div className="lv-big">
          {sd != null ? `${sd.toFixed(1)} st` : "—"} <span>spread</span>
        </div>
        <p className="lv-line">
          range {range != null ? `${range.toFixed(1)} st` : "—"}
          {base.you.stSd != null && <> · your takes ≈ {base.you.stSd.toFixed(1)} st spread</>}
        </p>
        <div className="lv-level">
          <span style={{ width: `${Math.min(100, ((sd ?? 0) / 6) * 100)}%` }} />
        </div>
        <div className="lv-scale-ends">
          <span>flat</span>
          <span>very melodic</span>
        </div>
      </div>

      <div className="lv-card has-help">
        <Help>
          How each phrase ended, compared to the middle of that same phrase. A small fall at the end of a statement is
          normal for everyone. Rises are normal for questions and lists. A <b>big drop</b> (more than ~4.5 semitones)
          is the one to watch. <b>Creak</b> is just noted: lots of women trail off into it. “below floor” means the
          ending went under {Math.round(floor)} Hz, which is usually about your overall level.
        </Help>
        <h3>Endings</h3>
        <div className="lv-counts">
          {(["rise", "level", "soft", "drop", "creak"] as const).map((k) => (
            <span key={k} className={`lv-end lv-end-${k}`}>
              {ENDING_LABEL[k]} <b>{counts[k] ?? 0}</b>
            </span>
          ))}
        </div>
        <ul className="lv-endings">
          {endings.slice(0, 8).map((e) => (
            <li key={e.t}>
              <span className={`lv-end lv-end-${e.kind}`}>{ENDING_LABEL[e.kind]}</span>
              <span>
                {e.st > 0 ? "+" : ""}
                {e.st} st · {e.endHz} Hz{e.belowFloor && <span className="cap"> · below floor</span>}
              </span>
            </li>
          ))}
          {!endings.length && <li className="cap">Say a few sentences. Each one shows up here when you pause.</li>}
        </ul>
      </div>

      <div className="lv-card has-help">
        <Help>
          <b>Experimental.</b> How suddenly each phrase starts. A hard, clicky start on vowels (a glottal attack) tends
          to sound heavier. A soft start lets the voice ease in. Works best on phrases that start with a vowel:
          “apple”, “every”, “I'm”, “only”, “open”. Measured as the time the loudness takes to rise.
        </Help>
        <h3>Onsets</h3>
        <ul className="lv-endings">
          {onsets.map((e) => (
            <li key={e.t}>
              <span className={`lv-end lv-on-${onsetKind(e.onsetMs as number)}`}>{onsetKind(e.onsetMs as number)}</span>
              <span>{e.onsetMs} ms rise</span>
            </li>
          ))}
          {!onsets.length && <li className="cap">Start a few phrases after a short pause.</li>}
        </ul>
      </div>

      <div className="lv-card has-help">
        <Help>
          <b>Experimental.</b> How bright your “s” is: where its hiss sits, in kHz. A sharper, more forward /s/ (tongue
          tip forward, a bit of a smile) is one of the articulation cues linked with feminine speech. Try “see, sea, sip,
          kiss, miss, fuss” and watch the number. Your mic matters a lot here, so compare yourself with yourself.
        </Help>
        <h3>S sound</h3>
        <div className="lv-big">
          {sibNow != null ? `${sibNow.toFixed(1)} kHz` : "—"} <span>last 20 s</span>
        </div>
        <p className="lv-line">{sibSession != null ? `this session ${sibSession.toFixed(1)} kHz` : "say some s-words"}</p>
        {engine && engine.sr < 32000 && <p className="ntm-err">Your mic runs below 32 kHz, so this can't be measured.</p>}
      </div>

      <div className="lv-card lv-wide has-help">
        <Help>
          From a review of the research on what makes listeners hear a voice as a woman's or a man's (Leung et al.,
          2018): pitch, resonance, loudness, articulation and intonation all mattered; speaking rate and word stress
          didn't; breathiness was mixed. None of this is a rule. Keep what feels like you.
        </Help>
        <h3>Other cues</h3>
        <ul className="lv-cues">
          <li>
            <b>Articulation.</b> Crisp, light consonants and clear vowels. Think precise, not heavy.
          </li>
          <li>
            <b>Emphasis.</b> Lift the important word in pitch instead of hitting it louder.
          </li>
          <li>
            <b>Volume.</b> Not quiet, just not booming. Loudness that comes from pressing adds weight.
          </li>
          <li>
            <b>Breath.</b> A little air can lighten the voice, but too much tires you out and gets lost in noise.
          </li>
        </ul>
      </div>
    </div>
  );
}
