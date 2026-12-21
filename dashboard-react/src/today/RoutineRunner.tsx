import { Check, ChevronRight, Mic, Minus, Pause, Play, Plus, SkipForward, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api";
import { Intonation } from "../live/Intonation";
import { PitchTrace } from "../live/Meters";
import type { Baseline } from "../live/shared";
import { TargetDrill, TARGET_DRILLS, usePracticeTargets, type TargetResult } from "../live/Targets";
import { noteName, semisBetween, snapHz, stepHz, ToneGen } from "../live/tone";
import { useLiveMic } from "../live/useLiveMic";
import type { LiveEngine } from "../live/engine";
import type { Passage } from "../types";
import { CHECKIN_TAGS, FEEL, PROMPTS, dayIndex, type Routine, type Step } from "./routines";
import { DRILLS } from "../live/drills";

export interface StepResult {
  title: string;
  ok?: boolean;
  note?: string;
  skipped?: boolean;
}

export interface CheckinValue {
  feel: number;
  tags: string[];
  note: string;
}

/** Voice check-in: how it feels (1–5), a few tags, an optional note. */
export function CheckIn({
  title,
  onDone,
  doneLabel = "Save",
  compact,
}: {
  title: string;
  onDone: (v: CheckinValue) => void;
  doneLabel?: string;
  compact?: boolean;
}) {
  const [feel, setFeel] = useState<number | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState("");
  return (
    <div className={`ci${compact ? " compact" : ""}`}>
      {!compact && <h3>{title}</h3>}
      <div className="ci-feel" role="radiogroup" aria-label="How does your voice feel?">
        {FEEL.map((f, i) => (
          <button key={f} role="radio" aria-checked={feel === i + 1} className={feel === i + 1 ? "on" : ""} onClick={() => setFeel(i + 1)}>
            <span className={`ci-dot f${i + 1}`} />
            {f}
          </button>
        ))}
      </div>
      <div className="ci-tags">
        {CHECKIN_TAGS.map((t) => (
          <button
            key={t}
            className={tags.includes(t) ? "on" : ""}
            aria-pressed={tags.includes(t)}
            onClick={() => setTags((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]))}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="ci-row">
        <input value={note} maxLength={200} placeholder="anything else? (optional)" onChange={(e) => setNote(e.target.value)} aria-label="Note" />
        <button className="ntm-go dp-small" disabled={feel == null} onClick={() => feel != null && onDone({ feel, tags, note: note.trim() })}>
          <Check size={15} aria-hidden /> {doneLabel}
        </button>
      </div>
    </div>
  );
}

export function saveCheckin(v: CheckinValue, context: string) {
  return api.addLog({ kind: "checkin", name: context, data: { feel: v.feel, tags: v.tags, note: v.note } });
}

/** The start pitch you last used on the Live → Float tab (this computer), if any. */
function floatStartHz(): number | null {
  try {
    const v = JSON.parse(localStorage.getItem("vg-float") || "{}").startHz;
    return typeof v === "number" && v >= 80 && v <= 400 ? v : null;
  } catch {
    return null;
  }
}

function fmtClock(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/** A countdown you can pause; the bar fills as it goes. */
function useCountdown(secs: number, running: boolean) {
  const [left, setLeft] = useState(secs);
  useEffect(() => setLeft(secs), [secs]);
  useEffect(() => {
    if (!running) return;
    const t0 = performance.now();
    const from = left;
    const id = window.setInterval(() => setLeft(Math.max(0, from - (performance.now() - t0) / 1000)), 200);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);
  return left;
}

function TimerStep({ step, onDone }: { step: Extract<Step, { kind: "timer" }>; onDone: (r: StepResult) => void }) {
  const [running, setRunning] = useState(false);
  const left = useCountdown(step.secs, running);
  const done = left <= 0;
  useEffect(() => {
    if (done) setRunning(false);
  }, [done]);
  return (
    <div className="rt-step">
      <h3>{step.title}</h3>
      <p className="rt-how">{step.how}</p>
      <div className="rt-clock">
        <span>{fmtClock(left)}</span>
        <div className="rt-bar">
          <i style={{ width: `${100 - (left / step.secs) * 100}%` }} />
        </div>
      </div>
      <div className="lv-acts">
        {!done && (
          <button className={running ? "ntm-cancel dp-small" : "ntm-go dp-small"} onClick={() => setRunning((r) => !r)}>
            {running ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />} {running ? "Pause" : left < step.secs ? "Resume" : "Start"}
          </button>
        )}
        {done && (
          <button className="ntm-go dp-small" onClick={() => onDone({ title: step.title, ok: true })}>
            Next <ChevronRight size={15} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

function PitchStep({
  step,
  engine,
  ensureMic,
  base,
  floor,
  passage,
  tone,
  onTone,
  onDone,
}: {
  step: Extract<Step, { kind: "pitch" }>;
  /** the tone to play and its volume (settable here, remembered between routines) */
  tone: { hz: number; vol: number; usual: number };
  onTone: (t: { tone_hz?: number; tone_vol?: number }) => void;
  engine: LiveEngine | null;
  ensureMic: () => Promise<LiveEngine | null>;
  base: Baseline;
  floor: number;
  passage: Passage | null;
  onDone: (r: StepResult) => void;
}) {
  const [running, setRunning] = useState(false);
  const [muted, setMuted] = useState(false);
  const [prompt, setPrompt] = useState(() => PROMPTS[(dayIndex() * 7 + Math.floor(Math.random() * PROMPTS.length)) % PROMPTS.length]);
  const left = useCountdown(step.secs, running);
  const gen = useRef(new ToneGen());
  const tally = useRef({ voiced: 0, above: 0 });
  const toneHz = tone.hz;
  const done = left <= 0;
  const preview = useRef(0);

  useEffect(() => () => {
    window.clearTimeout(preview.current);
    gen.current.stop();
  }, []);
  useEffect(() => {
    if (done) {
      setRunning(false);
      gen.current.stop();
    }
  }, [done]);
  useEffect(() => {
    if (!step.tone) return;
    window.clearTimeout(preview.current);
    if (running && !muted) gen.current.start(toneHz, tone.vol, null);
    else gen.current.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, muted, step.tone]);
  // changing the tone while it plays glides there; while stopped, play a short preview
  const setTone = (hz: number) => {
    hz = Math.max(80, Math.min(400, Math.round(hz * 10) / 10));
    onTone({ tone_hz: hz });
    if (running && !muted) gen.current.glideTo(hz, 0.25);
    else if (!running) {
      gen.current.start(hz, tone.vol, null);
      window.clearTimeout(preview.current);
      preview.current = window.setTimeout(() => gen.current.stop(), 1400);
    }
  };
  const setVol = (vol: number) => {
    onTone({ tone_vol: vol });
    gen.current.setVolume(vol);
  };
  // count how much of the voiced time sits at or above the floor
  useEffect(() => {
    if (!running || !engine) return;
    const id = window.setInterval(() => {
      const last = engine.snaps[engine.snaps.length - 1];
      if (last && last.voiced && last.f0 && engine.latestT - last.t < 0.4) {
        tally.current.voiced += 1;
        if (last.f0 >= floor) tally.current.above += 1;
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [running, engine, floor]);

  const now = engine?.recent("f0", 1.5, 3) ?? null;
  const light = now == null ? "off" : now >= floor ? "ok" : "low";
  const pct = tally.current.voiced > 8 ? Math.round((tally.current.above / tally.current.voiced) * 100) : null;

  async function go() {
    if (!running) {
      const e = engine ?? (await ensureMic());
      if (!e) return;
    }
    setRunning((r) => !r);
  }

  return (
    <div className="rt-step">
      <div className="rt-head">
        <h3>{step.title}</h3>
      </div>
      {step.tone && (
        <div className="rt-tone" role="group" aria-label="Tone">
          <span className="rt-tone-label">Tone</span>
          <button className="lv-icon-btn" onClick={() => setTone(stepHz(toneHz, -1))} aria-label="Tone down a semitone" title="Down a semitone">
            <Minus size={15} />
          </button>
          <b>
            {noteName(toneHz)} · {Math.round(toneHz)} Hz
          </b>
          <button className="lv-icon-btn" onClick={() => setTone(stepHz(toneHz, 1))} aria-label="Tone up a semitone" title="Up a semitone">
            <Plus size={15} />
          </button>
          {Math.abs(semisBetween(toneHz, tone.usual)) >= 0.5 && (
            <button className="rt-skip" onClick={() => setTone(tone.usual)} title="Back to your usual pitch">
              usual ({noteName(tone.usual)})
            </button>
          )}
          <button className="lv-icon-btn" onClick={() => setMuted((m) => !m)} aria-label={muted ? "Unmute the tone" : "Mute the tone"}>
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          <input
            type="range"
            min={0.03}
            max={0.6}
            step={0.01}
            value={tone.vol}
            onChange={(e) => setVol(Number(e.target.value))}
            aria-label="Tone volume"
            className="rt-vol"
          />
        </div>
      )}
      <p className="rt-how">{step.how}</p>
      {step.text === "passage" && passage ? (
        <div className="rt-read">{passage.text}</div>
      ) : (
        <div className="rt-prompt">
          “{prompt}”
          <button className="lv-icon-btn" onClick={() => setPrompt(PROMPTS[Math.floor(Math.random() * PROMPTS.length)])} aria-label="Another prompt" title="Another prompt">
            <SkipForward size={15} />
          </button>
        </div>
      )}
      <div className="rt-clock">
        <span className={`rt-light ${light}`} title={light === "low" ? "below your floor" : light === "ok" ? "in your range" : "waiting for voice"} />
        <span>{now ? `${Math.round(now)} Hz` : "—"}</span>
        <span>{fmtClock(left)}</span>
        <div className="rt-bar">
          <i style={{ width: `${100 - (left / step.secs) * 100}%` }} />
        </div>
      </div>
      <PitchTrace engine={engine} base={base} floor={floor} />
      <div className="lv-acts">
        {!done && (
          <button className={running ? "ntm-cancel dp-small" : "ntm-go dp-small"} onClick={go}>
            {running ? <Pause size={15} aria-hidden /> : <Mic size={15} aria-hidden />} {running ? "Pause" : left < step.secs ? "Resume" : "Start"}
          </button>
        )}
        {done && (
          <button
            className="ntm-go dp-small"
            onClick={() => onDone({ title: step.title, ok: pct == null ? undefined : pct >= 70, note: pct == null ? undefined : `${pct}% above your floor` })}
          >
            Next <ChevronRight size={15} aria-hidden />
          </button>
        )}
        {done && pct != null && <span className="rt-sum">{pct}% of it above your floor</span>}
      </div>
    </div>
  );
}

/** Runs one routine start to finish, then logs it. */
export function RoutineRunner({
  routine,
  base,
  floor,
  apiOk,
  onClose,
}: {
  routine: Routine;
  base: Baseline;
  floor: number;
  apiOk: boolean;
  onClose: (saved: boolean) => void;
}) {
  const { engine, err, start, stop } = useLiveMic();
  const [i, setI] = useState(0);
  const [results, setResults] = useState<StepResult[]>([]);
  const [saved, setSaved] = useState(false);
  const [passage, setPassage] = useState<Passage | null>(null);
  const t0 = useRef(performance.now());
  const targets = usePracticeTargets(base, apiOk);
  const checkins = useRef<Record<string, CheckinValue>>({});
  const pending = useRef<StepResult | null>(null);
  const [, bump] = useState(0);

  useEffect(() => {
    if (!apiOk) return;
    api
      .getPassages()
      .then((r) => setPassage(r.passages.find((p) => p.id === r.default_id) ?? r.passages[0] ?? null))
      .catch(() => {});
  }, [apiOk]);

  const steps = routine.steps;
  const step = steps[i] as Step | undefined;
  const finished = i >= steps.length;

  function next(r: StepResult) {
    pending.current = null;
    setResults((x) => [...x, r]);
    setI((n) => n + 1);
  }

  // save when we reach the end
  useEffect(() => {
    if (!finished || saved) return;
    stop();
    const dur = (performance.now() - t0.current) / 1000;
    const done = results.filter((r) => !r.skipped).length;
    setSaved(true);
    if (!apiOk || done === 0) return;
    api
      .addLog({
        kind: "routine",
        name: routine.name,
        dur_s: dur,
        data: {
          routine: routine.id,
          // the daily counts for the calendar and streak once at least half of it was done
          daily: !!routine.daily && done >= Math.ceil(steps.length / 2),
          steps: steps.length,
          done,
          results: results.map((r) => ({ t: r.title, ok: r.ok ?? null, n: r.note ?? null, s: !!r.skipped })),
          before: checkins.current.before?.feel ?? null,
          after: checkins.current.after?.feel ?? null,
        },
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  // the Float tone: what you set last time (synced), else the Float tab's start pitch, else your usual pitch
  const usual = snapHz(base.centerHz);
  const toneSetting = {
    hz: targets.value.tone_hz ?? floatStartHz() ?? usual,
    vol: targets.value.tone_vol ?? 0.18,
    usual,
  };

  const title = (s: Step): string =>
    s.kind === "target"
      ? TARGET_DRILLS.find((d) => d.id === s.drill)?.name ?? s.drill
      : s.kind === "intonation"
        ? DRILLS.find((d) => d.id === s.drill)?.name ?? "Intonation"
        : s.title;

  const body = useMemo(() => {
    if (!step) return null;
    const key = `${i}-${step.kind}`;
    switch (step.kind) {
      case "checkin":
        return (
          <div className="rt-step" key={key}>
            <CheckIn
              title={step.title}
              doneLabel="Next"
              onDone={(v) => {
                checkins.current[step.when] = v;
                if (apiOk) saveCheckin(v, `${routine.name} ${step.when === "before" ? "start" : "end"}`).catch(() => {});
                next({ title: step.title, note: FEEL[v.feel - 1] });
              }}
            />
            {step.when === "before" && checkins.current.before == null && <RestHint />}
          </div>
        );
      case "timer":
        return <TimerStep key={key} step={step} onDone={next} />;
      case "pitch":
        return (
          <PitchStep
            key={key}
            step={step}
            engine={engine}
            ensureMic={start}
            base={base}
            floor={floor}
            passage={passage}
            tone={toneSetting}
            onTone={targets.set}
            onDone={next}
          />
        );
      case "target":
        return (
          <div key={key}>
            <TargetDrill
              id={step.drill}
              engine={engine}
              ensureMic={start}
              targets={targets.value}
              onTargets={targets.set}
              inRoutine
              onResult={(r: TargetResult) => {
                pending.current = { title: title(step), ok: r.ok, note: r.headline };
                bump((x) => x + 1);
              }}
            />
          </div>
        );
      case "intonation":
        return (
          <div key={key}>
            <Intonation
              engine={engine}
              ensureMic={start}
              base={base}
              apiOk={apiOk}
              only={step.drill}
              onScored={(r, name) => {
                pending.current = { title: name, ok: r.score >= 70, note: `shape ${r.score}` };
                bump((x) => x + 1);
              }}
            />
          </div>
        );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, step, engine, passage, targets.value, base, floor, apiOk, toneSetting.hz, toneSetting.vol]);

  const elapsed = (performance.now() - t0.current) / 1000;

  return (
    <div className="rt">
      <div className="rt-top">
        <div className="rt-name">
          <routine.Icon size={18} aria-hidden /> {routine.name}
        </div>
        <ol className="rt-dots" aria-label={`Step ${Math.min(i + 1, steps.length)} of ${steps.length}`}>
          {steps.map((s, k) => (
            <li key={k} className={k < i ? (results[k]?.skipped ? "skip" : "done") : k === i ? "now" : ""} title={title(s)} />
          ))}
        </ol>
        <button className="lv-icon-btn" onClick={() => { stop(); onClose(saved); }} aria-label="Close routine" title="Close">
          <X size={17} />
        </button>
      </div>
      {err && <p className="ntm-err">{err}</p>}
      {!finished && step && (
        <>
          {body}
          {(step.kind === "target" || step.kind === "intonation") && (
            <div className="lv-acts rt-next">
              <button
                className={pending.current ? "ntm-go dp-small" : "ntm-cancel dp-small"}
                onClick={() => next(pending.current ?? { title: title(step), skipped: true })}
              >
                {pending.current ? "Next" : "Skip"} <ChevronRight size={15} aria-hidden />
              </button>
            </div>
          )}
          {step.kind !== "target" && step.kind !== "intonation" && (
            <div className="lv-acts rt-next">
              <button className="rt-skip" onClick={() => next({ title: title(step), skipped: true })}>
                skip this step
              </button>
            </div>
          )}
        </>
      )}
      {finished && (
        <div className="rt-step rt-done">
          {routine.daily && results.filter((r) => !r.skipped).length < Math.ceil(steps.length / 2) ? (
            <h3>Saved. Do at least half the steps for the daily to count toward your streak.</h3>
          ) : (
            <h3>Done{routine.daily ? " for today" : ""}. Nice work.</h3>
          )}
          <p className="rt-how">
            {fmtClock(elapsed)} · {results.filter((r) => !r.skipped).length} of {steps.length} steps
          </p>
          <ul>
            {results.map((r, k) => (
              <li key={k} className={r.skipped ? "skip" : r.ok === false ? "meh" : "ok"}>
                <b>{r.title}</b>
                {r.skipped ? " skipped" : r.note ? ` · ${r.note}` : ""}
              </li>
            ))}
          </ul>
          <div className="lv-acts">
            <button className="ntm-go dp-small" onClick={() => onClose(true)}>
              <Check size={15} aria-hidden /> Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function RestHint() {
  return (
    <p className="rt-how rt-rest">
      If your voice feels strained, sore or sick today, do the warm-up and Cool-down only, or rest. Skipping a day to heal
      is part of practice.
    </p>
  );
}
