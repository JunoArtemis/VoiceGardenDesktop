import { Anchor, AudioLines, Crosshair, Gauge, Mic, MicOff, Music } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Help } from "../components/Help";
import type { Recording, ReferenceVoice, TargetVoice } from "../types";
import { useLiveMic } from "./useLiveMic";
import { Targets } from "./Targets";
import { Float } from "./Float";
import { Habits } from "./Habits";
import { Intonation } from "./Intonation";
import { Meters } from "./Meters";
import { makeBaseline } from "./shared";

type Mode = "meters" | "float" | "targets" | "drills" | "habits";
const MODES: { key: Mode; label: string; Icon: typeof Gauge }[] = [
  { key: "meters", label: "Meters", Icon: Gauge },
  { key: "float", label: "Float", Icon: Anchor },
  { key: "targets", label: "Targets", Icon: Crosshair },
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
      if (MODES.some((x) => x.key === m)) return m as Mode;
    } catch {
      /* no storage */
    }
    return "meters";
  });
  const { engine, err, starting, start, stop } = useLiveMic();
  const base = useMemo(() => makeBaseline(takes, references, targets), [takes, references, targets]);

  useEffect(() => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* no storage */
    }
  }, [mode]);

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
      {!engine && (mode === "meters" || mode === "habits") && <p className="lv-hint">Start the mic and talk, read or hold a vowel.</p>}

      {mode === "meters" && <Meters engine={engine} base={base} floor={floor} />}
      {mode === "float" && <Float engine={engine} ensureMic={start} base={base} apiOk={apiOk} />}
      {mode === "targets" && <Targets engine={engine} ensureMic={start} base={base} apiOk={apiOk} />}
      {mode === "drills" && <Intonation engine={engine} ensureMic={start} base={base} apiOk={apiOk} />}
      {mode === "habits" && <Habits engine={engine} base={base} floor={floor} />}
    </div>
  );
}
