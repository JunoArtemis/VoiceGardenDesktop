import { Mic, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MimicAttempt, MimicClip } from "../types";
import { audioUrl, beep, extFor, micErrorText, openMic, pickMime, watchLevel } from "../mic";
import * as api from "../api";
import { SAMPLE_WAVE, secs, useWave } from "./useWave";

// The round: listen → 3-2-1 count-in → record for EXACTLY the clip's length
// while a playhead runs along the sample's waveform → a count-down to the end
// → stop automatically → upload (the server pads / trims to the exact length).

type Phase = "idle" | "arming" | "countin" | "recording" | "uploading";
const COUNT_IN = 3;

function readOpt(key: string, dflt: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v == null ? dflt : v === "1";
  } catch {
    return dflt;
  }
}
function saveOpt(key: string, v: boolean) {
  try {
    localStorage.setItem(key, v ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}

export function GameStage({
  clip,
  onAttempt,
}: {
  clip: MimicClip;
  onAttempt: (a: MimicAttempt) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { ws, ready, duration } = useWave(box, clip.audio ? audioUrl(clip.audio) : null, {
    ...SAMPLE_WAVE,
    height: 96,
  });
  const dur = clip.duration_s || duration;

  const [phase, setPhase] = useState<Phase>("idle");
  const [count, setCount] = useState(COUNT_IN);
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [listening, setListening] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [beeps, setBeeps] = useState(() => readOpt("vg.mimic.beeps", true));
  const [playAlong, setPlayAlong] = useState(() => readOpt("vg.mimic.playAlong", false));
  const [rate, setRate] = useState(1);

  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const stopLevel = useRef<(() => void) | null>(null);
  const timers = useRef<number[]>([]);
  const raf = useRef(0);
  const cancelled = useRef(false);

  const cleanup = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
    cancelAnimationFrame(raf.current);
    stopLevel.current?.();
    stopLevel.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (ws) {
      ws.pause();
      ws.setMuted(false);
      ws.setTime(0);
      ws.setOptions({ interact: true });
    }
  };
  // leaving the clip / tab mid-round discards it
  useEffect(
    () => () => {
      cancelled.current = true;
      if (recRef.current?.state === "recording") recRef.current.stop();
      cleanup();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clip.id, ws],
  );

  useEffect(() => {
    if (!ws) return;
    const offs = [
      ws.on("play", () => setListening(true)),
      ws.on("pause", () => setListening(false)),
      ws.on("finish", () => setListening(false)),
    ];
    return () => offs.forEach((o) => o());
  }, [ws]);

  useEffect(() => {
    ws?.setPlaybackRate(phase === "idle" ? rate : 1, true);
  }, [ws, rate, phase, ready]);

  const listen = () => {
    if (!ws) return;
    if (ws.isPlaying()) ws.pause();
    else {
      if (ws.getCurrentTime() >= ws.getDuration() - 0.05) ws.setTime(0);
      ws.play();
    }
  };

  async function start() {
    if (!ws || !ready) return;
    setErr(null);
    cancelled.current = false;
    ws.pause();
    ws.setTime(0);
    ws.setOptions({ interact: false });
    setPhase("arming");
    let stream: MediaStream;
    try {
      stream = await openMic();
    } catch (e) {
      setErr(micErrorText(e));
      setPhase("idle");
      cleanup();
      return;
    }
    if (cancelled.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    streamRef.current = stream;
    stopLevel.current = watchLevel(stream, setLevel);

    // count-in: 3 · 2 · 1 · go
    setPhase("countin");
    for (let i = 0; i < COUNT_IN; i++) {
      timers.current.push(
        window.setTimeout(() => {
          setCount(COUNT_IN - i);
          if (beeps) beep(660, 110);
        }, i * 1000),
      );
    }
    timers.current.push(window.setTimeout(() => go(stream), COUNT_IN * 1000));
  }

  function go(stream: MediaStream) {
    if (cancelled.current || !ws) return;
    if (beeps) beep(990, 160);
    const mime = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: mime || "audio/webm" });
      cleanup();
      if (cancelled.current) {
        setPhase("idle");
        return;
      }
      setPhase("uploading");
      api
        .uploadAttempt(clip.id, blob, `attempt.${extFor(mime)}`)
        .then((a) => {
          setPhase("idle");
          onAttempt(a);
        })
        .catch((e) => {
          setErr(e instanceof Error ? e.message : String(e));
          setPhase("idle");
        });
    };
    recRef.current = rec;
    rec.start(100);
    const t0 = performance.now();
    setPhase("recording");
    setElapsed(0);
    // the playhead: the sample plays (muted unless "play along" is on) so its
    // cursor runs across the waveform in real time
    ws.setTime(0);
    ws.setMuted(!playAlong);
    ws.play();
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      setElapsed(t);
      // a little extra tail covers recorder start-up latency; the server cuts
      // the attempt to exactly the clip's length
      if (t >= dur + 0.25) {
        if (rec.state === "recording") rec.stop();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }

  const cancel = () => {
    cancelled.current = true;
    if (recRef.current?.state === "recording") recRef.current.stop();
    else {
      cleanup();
      setPhase("idle");
    }
  };

  const remaining = Math.max(0, dur - elapsed);
  const endCount = phase === "recording" && remaining <= 3 && remaining > 0 ? Math.ceil(remaining) : null;
  const busy = phase !== "idle";

  return (
    <div className={`stat mg-stage${phase === "recording" ? " is-rec" : ""}`}>
      <div className="mg-wave-wrap">
        <div ref={box} className="mg-wave" />
        {phase === "countin" && (
          <div className="mg-overlay" aria-live="assertive">
            <span className="mg-count" key={count}>
              {count}
            </span>
            <span className="mg-overlay-sub">get ready…</span>
          </div>
        )}
        {phase === "arming" && (
          <div className="mg-overlay">
            <span className="mg-overlay-sub">opening the microphone…</span>
          </div>
        )}
        {phase === "uploading" && (
          <div className="mg-overlay">
            <span className="mg-overlay-sub">listening to your attempt…</span>
          </div>
        )}
      </div>

      {phase === "recording" && (
        <div className="mg-rec-bar" aria-live="polite">
          <span className="mg-dot" /> recording
          <div className="mg-progress">
            <div style={{ width: `${Math.min(100, (elapsed / dur) * 100)}%` }} />
          </div>
          <span className={`mg-remaining${endCount ? " ending" : ""}`}>
            {endCount ? <b key={endCount}>ends in {endCount}</b> : <>{secs(remaining)} left</>}
          </span>
          <div className="ntm-meter mg-meter" aria-hidden>
            <div style={{ width: `${Math.round(level * 100)}%` }} />
          </div>
        </div>
      )}

      {clip.transcript && (
        <p className={`mg-script${phase === "recording" ? " live" : ""}`}>“{clip.transcript}”</p>
      )}

      <div className="mg-controls">
        {!busy ? (
          <>
            <button className="ntm-cancel" onClick={listen} disabled={!ready}>
              {listening ? "⏸ Pause" : "▶ Listen"}
            </button>
            <select
              className="mg-rate"
              value={rate}
              onChange={(e) => setRate(Number(e.target.value))}
              aria-label="Listening speed"
              title="Listening speed (attempts are always recorded at full speed)"
            >
              <option value={0.5}>0.5×</option>
              <option value={0.75}>0.75×</option>
              <option value={1}>1×</option>
            </select>
            <button className="ntm-go mg-go" onClick={start} disabled={!ready}>
              <Mic size={17} aria-hidden /> Start <small>({dur.toFixed(1)} s)</small>
            </button>
          </>
        ) : (
          <button className="ntm-cancel" onClick={cancel} disabled={phase === "uploading"}>
            <X size={16} aria-hidden /> Cancel
          </button>
        )}
      </div>

      <div className="mg-opts">
        <label>
          <input
            type="checkbox"
            checked={beeps}
            disabled={busy}
            onChange={(e) => {
              setBeeps(e.target.checked);
              saveOpt("vg.mimic.beeps", e.target.checked);
            }}
          />{" "}
          count-in beeps
        </label>
        <label>
          <input
            type="checkbox"
            checked={playAlong}
            disabled={busy}
            onChange={(e) => {
              setPlayAlong(e.target.checked);
              saveOpt("vg.mimic.playAlong", e.target.checked);
            }}
          />{" "}
          play the sample while I record <span className="ntm-opt">(headphones only, or the mic hears it)</span>
        </label>
      </div>
      {err && <p className="ntm-err">{err}</p>}
    </div>
  );
}
