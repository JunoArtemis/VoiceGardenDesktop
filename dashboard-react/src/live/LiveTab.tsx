import { Anchor, AudioLines, Gauge, Mic, MicOff, Music } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Help } from "../components/Help";
import { micErrorText } from "../mic";
import type { Recording, ReferenceVoice, TargetVoice } from "../types";
import { LiveEngine } from "./engine";
import { Float } from "./Float";
import { Habits } from "./Habits";
import { Intonation } from "./Intonation";
import { Meters } from "./Meters";
import { makeBaseline } from "./shared";

type Mode = "meters" | "float" | "drills" | "habits";
const MODES: { key: Mode; label: string; Icon: typeof Gauge }[] = [
  { key: "meters", label: "Meters", Icon: Gauge },
  { key: "float", label: "Float", Icon: Anchor },
  { key: "drills", label: "Intonation", Icon: Music },
  { key: "habits", label: "Habits", Icon: AudioLines },
];
const MODE_KEY = "vg-live-mode";

export function LiveTab({
  apiOk,
  takes,
  references,
  targets,
  floor,
}: {
  apiOk: boolean;
  takes: Recording[];
  references: ReferenceVoice[];
  targets: TargetVoice[];
  floor: number;
}) {
  const [mode, setMode] = useState<Mode>(() => {
    try {
      const m = localStorage.getItem(MODE_KEY);
      if (m === "meters" || m === "float" || m === "drills" || m === "habits") return m;
    } catch {
      /* no storage */
    }
    return "meters";
  });
  const [engine, setEngine] = useState<LiveEngine | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const engRef = useRef<LiveEngine | null>(null);
  const base = useMemo(() => makeBaseline(takes, references, targets), [takes, references, targets]);

  useEffect(() => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* no storage */
    }
  }, [mode]);

  const start = useCallback(async (): Promise<LiveEngine | null> => {
    if (engRef.current) return engRef.current;
    setStarting(true);
    setErr(null);
    const e = new LiveEngine();
    try {
      await e.open();
      engRef.current = e;
      setEngine(e);
      return e;
    } catch (x) {
      e.close();
      setErr(micErrorText(x));
      return null;
    } finally {
      setStarting(false);
    }
  }, []);
  const stop = useCallback(() => {
    engRef.current?.close();
    engRef.current = null;
    setEngine(null);
  }, []);
  useEffect(() => stop, [stop]);
  // surface a server that stopped answering
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!engine) return;
    const t = window.setInterval(() => setTick((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, [engine]);

  if (!apiOk)
    return (
      <div className="tab-intro">
        <div>
          <h2 className="section-title">Live</h2>
          <p>Live needs the Voice Garden app (its local analysis server). It isn't available in the plain web view.</p>
        </div>
      </div>
    );

  return (
    <div className="lv">
      <div className="tab-intro has-help">
        <Help>
          Live numbers while you talk. They come from the same analysis as your saved takes, run on the last half
          second of audio, so the two agree. Nothing is saved here except intonation attempts. Use headphones if you
          play examples out loud.
        </Help>
        <div className="lv-modes" role="tablist" aria-label="Live views">
          {MODES.map(({ key, label, Icon }) => (
            <button key={key} role="tab" aria-selected={mode === key} className={mode === key ? "on" : ""} onClick={() => setMode(key)}>
              <Icon size={17} aria-hidden /> {label}
            </button>
          ))}
        </div>
        {engine ? (
          <button className="ntm-cancel dp-small lv-mic on" onClick={stop}>
            <MicOff size={16} aria-hidden /> Stop mic
          </button>
        ) : (
          <button className="ntm-go dp-small lv-mic" onClick={start} disabled={starting}>
            <Mic size={16} aria-hidden /> {starting ? "Starting…" : "Start mic"}
          </button>
        )}
      </div>
      {err && <p className="ntm-err">{err}</p>}
      {engine?.error && <p className="ntm-err">Live analysis isn't answering ({engine.error}).</p>}
      {!engine && mode !== "drills" && mode !== "float" && <p className="lv-hint">Start the mic and talk, read or hold a vowel.</p>}

      {mode === "meters" && <Meters engine={engine} base={base} floor={floor} />}
      {mode === "float" && <Float engine={engine} ensureMic={start} base={base} apiOk={apiOk} />}
      {mode === "drills" && <Intonation engine={engine} ensureMic={start} base={base} apiOk={apiOk} />}
      {mode === "habits" && <Habits engine={engine} base={base} floor={floor} />}
    </div>
  );
}
