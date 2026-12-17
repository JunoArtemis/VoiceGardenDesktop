import { Bot, MessageCircle, Mic, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import { beep, extFor, micErrorText, pickMime } from "../mic";
import { PITCH_ZONES } from "../zones";
import { INTERJECTIONS, shuffle, type Deck, type Scenario } from "./decks";
import { LiveMic, speak, stopSpeaking, type LiveFrame } from "./live";

// One conversation session: the partner speaks (prompt card, scripted
// role-play line, or Claude) → optional think time → you answer (recorded,
// ends at the time limit, on "Done", or when you go quiet) → repeat. Answers are
// analyzed (and transcribed, if speech recognition is on) in the background so
// the conversation keeps moving.

export interface SessionConfig {
  mode: "practice" | "test";
  partner: "cards" | "claude";
  /** what to talk about */
  source: { kind: "deck"; deck: Deck } | { kind: "scenario"; scenario: Scenario } | { kind: "custom"; prompts: string[] };
  turns: number;
  thinkS: number;
  answerS: number;
  endOnQuiet: boolean;
  interruptions: boolean;
  followups: boolean;
  showText: boolean;
  voice: string;
  rate: number;
  stt: boolean;
  floor: number;
}

type Phase =
  | { k: "starting" }
  | { k: "waiting"; why: string }
  | { k: "partner"; text: string }
  | { k: "think"; left: number }
  | { k: "answer" }
  | { k: "closing"; text: string }
  | { k: "saving"; done: number; total: number }
  | { k: "error"; msg: string };

interface LogLine {
  who: "partner" | "you";
  text: string;
  pending?: boolean;
}

class Aborted extends Error {}

const QUIET_S = 3;
const MIN_SPOKEN_S = 1;

function PitchLight({ hz, floor, pct }: { hz: number | null; floor: number; pct: number | null }) {
  const lo = 90;
  const hi = 320;
  const x = (v: number) => (Math.log(Math.min(hi, Math.max(lo, v)) / lo) / Math.log(hi / lo)) * 100;
  const below = hz != null && hz < floor;
  return (
    <div className="cv-light" aria-label="Live pitch">
      <div className="cv-light-bar">
        <div className="cv-light-zone" style={{ left: 0, width: `${x(PITCH_ZONES[0].from)}%`, background: PITCH_ZONES[0].color }} />
        {PITCH_ZONES.map((z) => (
          <div
            key={z.name}
            className="cv-light-zone"
            style={{ left: `${x(z.from)}%`, width: `${x(Math.min(z.to, hi)) - x(z.from)}%`, background: z.color }}
          />
        ))}
        <div className="cv-light-zone" style={{ left: `${x(260)}%`, right: 0, background: PITCH_ZONES[2].color }} />
        <div className="cv-light-floor" style={{ left: `${x(floor)}%` }} title={`your floor ${floor} Hz`} />
        {hz != null && <div className={`cv-light-dot${below ? " below" : ""}`} style={{ left: `${x(hz)}%` }} />}
      </div>
      <div className="cv-light-read">
        <b className={below ? "below" : ""}>{hz != null ? `${Math.round(hz)} Hz` : "—"}</b>
        {pct != null && <span>{pct}% above your floor this answer</span>}
      </div>
    </div>
  );
}

export function Session({
  config,
  onDone,
  onCancel,
}: {
  config: SessionConfig;
  onDone: (sessionId: string) => void;
  onCancel: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ k: "starting" });
  const [turn, setTurn] = useState(0);
  const [log, setLog] = useState<LogLine[]>([]);
  const [frame, setFrame] = useState<LiveFrame>({ level: 0, speaking: false, hz: null });
  const [elapsed, setElapsed] = useState(0);
  const [peek, setPeek] = useState(false);
  const [interjection, setInterjection] = useState<string | null>(null);
  const [inPct, setInPct] = useState<number | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const abort = useRef(false);
  const doneRef = useRef<(() => void) | null>(null);
  const skipThinkRef = useRef<(() => void) | null>(null);
  const micRef = useRef<LiveMic | null>(null);
  const cfg = useRef(config).current;

  useEffect(() => {
    abort.current = false;
    run().catch((e) => {
      if (e instanceof Aborted) return;
      setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
    });
    return () => {
      abort.current = true;
      stopSpeaking();
      micRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Space = "done" while answering, "start now" while thinking
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || (e.target as HTMLElement)?.tagName === "INPUT") return;
      if (doneRef.current || skipThinkRef.current) {
        e.preventDefault();
        (doneRef.current ?? skipThinkRef.current)?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const check = () => {
    if (abort.current) throw new Aborted();
  };

  async function say(text: string) {
    check();
    await speak(text, { voice: cfg.voice, rate: cfg.rate });
    check();
  }

  async function think(seconds: number) {
    if (seconds <= 0) return;
    await new Promise<void>((resolve) => {
      let left = seconds;
      setPhase({ k: "think", left });
      const t = window.setInterval(() => {
        left -= 1;
        if (left <= 0 || abort.current) finish();
        else setPhase({ k: "think", left });
      }, 1000);
      const finish = () => {
        window.clearInterval(t);
        skipThinkRef.current = null;
        resolve();
      };
      skipThinkRef.current = finish;
    });
    check();
  }

  async function record(): Promise<{ blob: Blob; mime: string; spoken: number }> {
    const mic = micRef.current!;
    const mime = pickMime();
    const rec = new MediaRecorder(mic.stream!, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    beep(880, 90, 0.12);
    setPhase({ k: "answer" });
    setInPct(null);
    rec.start(250);
    const t0 = performance.now();
    let spoken = 0;
    let lastVoice = t0;
    let lastT = t0;
    let voiced = 0;
    let above = 0;
    const interjectAt = cfg.interruptions ? cfg.answerS * (0.35 + Math.random() * 0.3) : Infinity;
    let interjected = false;
    mic.wantPitch = cfg.mode === "practice";
    await new Promise<void>((resolve) => {
      let finished = false;
      const stop = () => {
        if (finished) return;
        finished = true;
        doneRef.current = null;
        mic.onFrame = (f) => setFrame(f);
        resolve();
      };
      doneRef.current = stop;
      mic.onFrame = (f) => {
        const now = performance.now();
        const dt = (now - lastT) / 1000;
        lastT = now;
        setFrame(f);
        const el = (now - t0) / 1000;
        setElapsed(el);
        if (f.speaking) {
          spoken += dt;
          lastVoice = now;
        }
        if (f.hz != null) {
          voiced++;
          if (f.hz >= cfg.floor) above++;
          if (voiced % 10 === 0) setInPct(Math.round((100 * above) / voiced));
        }
        if (!interjected && el >= interjectAt && f.speaking) {
          interjected = true;
          const line = INTERJECTIONS[Math.floor(Math.random() * INTERJECTIONS.length)];
          setInterjection(line);
          speak(line, { voice: cfg.voice, rate: cfg.rate }).then(() => setTimeout(() => setInterjection(null), 600));
        }
        if (abort.current) stop();
        else if (el >= cfg.answerS) stop();
        else if (cfg.endOnQuiet && spoken >= 2.5 && (now - lastVoice) / 1000 >= QUIET_S) stop();
      };
    });
    mic.wantPitch = false;
    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: mime || "audio/webm" }));
      rec.stop();
    });
    check();
    return { blob, mime, spoken };
  }

  async function run() {
    const mic = new LiveMic();
    micRef.current = mic;
    try {
      await mic.open();
    } catch (e) {
      throw new Error(micErrorText(e));
    }
    mic.onFrame = (f) => setFrame(f);
    check();
    const sid = crypto.randomUUID();
    const started = new Date().toISOString();
    const src = cfg.source;
    const deckName = src.kind === "deck" ? src.deck.title : src.kind === "scenario" ? src.scenario.title : "Your own questions";
    const scenarioForClaude =
      src.kind === "scenario"
        ? { kind: "roleplay" as const, title: src.scenario.title, setup: src.scenario.setup, partner: src.scenario.partner }
        : {
            kind: "chat" as const,
            title: deckName,
            setup:
              src.kind === "deck"
                ? `${src.deck.blurb} Example questions: ${src.deck.prompts.slice(0, 4).join(" / ")}`
                : `Example questions: ${src.prompts.slice(0, 4).join(" / ")}`,
          };
    const pool =
      src.kind === "deck"
        ? shuffle(src.deck.prompts)
        : src.kind === "custom"
          ? shuffle(src.prompts)
          : [];
    const followups = src.kind === "deck" ? src.deck.followups : [];
    const turns: api.PartnerTurn[] = [];
    const jobs: Promise<unknown>[] = [];
    let lastWasFollowup = false;
    const total = src.kind === "scenario" && cfg.partner === "cards" ? src.scenario.lines.length - 1 : cfg.turns;

    for (let i = 0; i < total; i++) {
      check();
      setTurn(i);
      // 1 · the partner's line
      let line: string;
      let by: "deck" | "claude" | "script" | "custom";
      if (cfg.partner === "claude") {
        setPhase({ k: "waiting", why: i === 0 ? "Claude is getting ready…" : "Claude is listening back…" });
        const r = await api.convoReply({ scenario: scenarioForClaude, turns });
        line = r.text;
        by = "claude";
      } else if (src.kind === "scenario") {
        line = src.scenario.lines[i];
        by = "script";
      } else if (cfg.followups && i > 0 && !lastWasFollowup && followups.length && Math.random() < 0.4) {
        line = followups[Math.floor(Math.random() * followups.length)];
        lastWasFollowup = true;
        by = src.kind === "deck" ? "deck" : "custom";
      } else {
        line = pool.length ? pool.shift()! : "Tell me about anything on your mind today.";
        lastWasFollowup = false;
        by = src.kind === "deck" ? "deck" : "custom";
      }
      check();
      turns.push({ who: "partner", text: line });
      setLog((l) => [...l, { who: "partner", text: line }]);
      setPeek(false);
      setPhase({ k: "partner", text: line });
      await say(line);

      // 2 · think, 3 · answer
      const thinkStart = performance.now();
      await think(cfg.thinkS);
      const thought = (performance.now() - thinkStart) / 1000;
      const { blob, mime, spoken } = await record();

      // 4 · transcribe + analyze in the background
      if (spoken < MIN_SPOKEN_S) {
        setWarn("That answer was too quiet to measure, so it got skipped.");
        turns.push({ who: "you", text: "" });
        setLog((l) => [...l, { who: "you", text: "(no answer)" }]);
        continue;
      }
      setWarn(null);
      const name = `answer-${i + 1}.${extFor(mime)}`;
      const tP = cfg.stt
        ? api
            .transcribe(blob, name)
            .then((r) => r.text)
            .catch(() => "")
        : Promise.resolve("");
      const idx = i;
      jobs.push(
        tP.then((transcript) =>
          api.uploadAnswer(blob, name, {
            session_id: sid,
            session_started: started,
            mode: cfg.mode,
            deck: deckName,
            prompt: line,
            prompt_by: by,
            turn: idx,
            think_s: thought,
            transcript,
          }),
        ),
      );
      if (cfg.stt) setLog((l) => [...l, { who: "you", text: "…", pending: true }]);
      if (cfg.partner === "claude") {
        setPhase({ k: "waiting", why: "Transcribing what you said…" });
        const t = await tP;
        check();
        turns.push({ who: "you", text: t });
        setLog((l) => l.map((x) => (x.pending ? { who: "you", text: t || "(couldn't make that out)" } : x)));
      } else {
        turns.push({ who: "you", text: "" });
        if (cfg.stt)
          tP.then((t) =>
            setLog((l) => {
              const j = l.findIndex((x) => x.pending);
              return j < 0 ? l : l.map((x, k) => (k === j ? { who: "you", text: t || "(couldn't make that out)" } : x));
            }),
          );
      }
    }

    // closing line
    check();
    let closing = "That's it for this one. Nice work. Let's see how your voice held up.";
    if (cfg.partner === "claude") {
      setPhase({ k: "waiting", why: "Claude is wrapping up…" });
      try {
        closing = (await api.convoReply({ scenario: scenarioForClaude, turns, final: true })).text;
      } catch {
        /* keep the default */
      }
    } else if (src.kind === "scenario") {
      closing = src.scenario.lines[src.scenario.lines.length - 1];
    }
    setLog((l) => [...l, { who: "partner", text: closing }]);
    setPhase({ k: "closing", text: closing });
    await say(closing);
    micRef.current?.close();

    let done = 0;
    setPhase({ k: "saving", done, total: jobs.length });
    await Promise.all(
      jobs.map((j) =>
        j
          .catch(() => null)
          .finally(() => {
            done++;
            setPhase({ k: "saving", done, total: jobs.length });
          }),
      ),
    );
    check();
    onDone(sid);
  }

  const total =
    config.source.kind === "scenario" && config.partner === "cards" ? config.source.scenario.lines.length - 1 : config.turns;
  const left = Math.max(0, config.answerS - elapsed);
  const AvatarIcon =
    config.partner === "claude" ? Bot : config.source.kind === "scenario" ? config.source.scenario.icon : MessageCircle;
  const avatar = <AvatarIcon size={18} aria-hidden />;
  const showLine = (t: string) => config.showText || peek || phase.k === "closing" ? t : null;

  return (
    <div className="cv-session">
      <div className="cv-top">
        <span className={`cv-mode ${config.mode}`}>{config.mode === "practice" ? "practice" : "test"}</span>
        <span className="cv-progress">
          {phase.k === "saving" || phase.k === "closing" ? "wrapping up" : `answer ${Math.min(turn + 1, total)} of ${total}`}
        </span>
        <button
          className="chip-btn"
          onClick={() => {
            abort.current = true;
            stopSpeaking();
            doneRef.current?.();
            skipThinkRef.current?.();
            micRef.current?.close();
            onCancel();
          }}
        >
          end session
        </button>
      </div>

      <div className="cv-stage">
        {(phase.k === "partner" || phase.k === "think" || phase.k === "answer" || phase.k === "closing") && (
          <div className="cv-partner">
            <span className="cv-avatar" aria-hidden>
              {avatar}
            </span>
            <div className="cv-bubble">
              {(() => {
                const text =
                  phase.k === "closing" ? phase.text : [...log].reverse().find((l) => l.who === "partner")?.text ?? "";
                const shown = showLine(text);
                return shown ? (
                  <p>{shown}</p>
                ) : (
                  <p className="cv-hidden">
                    <Volume2 size={15} aria-hidden className="inline-icon" /> listen… <button className="chip-btn" onClick={() => setPeek(true)}>show text</button>
                  </p>
                );
              })()}
            </div>
          </div>
        )}

        {phase.k === "starting" && <p className="cv-status">opening the microphone…</p>}
        {phase.k === "waiting" && (
          <p className="cv-status">
            <span className="cl-dots" aria-hidden>
              <i />
              <i />
              <i />
            </span>{" "}
            {phase.why}
          </p>
        )}
        {phase.k === "think" && (
          <div className="cv-think">
            <span className="cv-think-n" key={phase.left}>
              {phase.left}
            </span>
            <span>think…</span>
            <button className="ntm-go" onClick={() => skipThinkRef.current?.()}>
              start answering now <small>(space)</small>
            </button>
          </div>
        )}
        {phase.k === "answer" && (
          <div className="cv-answer">
            <div className="cv-rec-row">
              <span className="mg-dot" /> <b>your turn</b>
              <div className="mg-progress">
                <div style={{ width: `${Math.min(100, (elapsed / config.answerS) * 100)}%` }} />
              </div>
              <span className="cv-left">{Math.ceil(left)} s</span>
              <div className="ntm-meter mg-meter" aria-hidden>
                <div style={{ width: `${Math.round(frame.level * 100)}%` }} />
              </div>
              <button className="ntm-go sm" onClick={() => doneRef.current?.()}>
                done <small>(space)</small>
              </button>
            </div>
            {config.mode === "practice" && <PitchLight hz={frame.hz} floor={config.floor} pct={inPct} />}
            {config.endOnQuiet && <p className="cl-fine">ends by itself when you stop talking for {QUIET_S} seconds</p>}
            {interjection && <p className="cv-interject">“{interjection}”</p>}
          </div>
        )}
        {phase.k === "saving" && (
          <p className="cv-status">
            measuring your answers… {phase.done} / {phase.total}
          </p>
        )}
        {phase.k === "error" && (
          <div>
            <p className="ntm-err">{phase.msg}</p>
            <button className="ntm-cancel" onClick={onCancel}>
              back
            </button>
          </div>
        )}
        {warn && <p className="ntm-hint">{warn}</p>}
      </div>

      {(config.partner === "claude" || config.stt) && log.length > 0 && (
        <div className="cv-log">
          {log.map((l, i) => (
            <div key={i} className={`cv-line ${l.who}${l.pending ? " pending" : ""}`}>
              <span>{l.who === "partner" ? avatar : <Mic size={18} aria-hidden />}</span>
              <p>{l.who === "partner" && !config.showText && !peek && i === log.length - 1 && phase.k !== "closing" ? <Volume2 size={16} aria-label="spoken" /> : l.text}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
