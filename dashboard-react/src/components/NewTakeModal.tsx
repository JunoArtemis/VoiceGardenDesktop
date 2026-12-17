import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { uploadLab, uploadTake, uploadTarget } from "../api";
import type { LabEntry, Passage, Recording, TargetVoice } from "../types";
import { PassagePicker } from "./PassagePicker";
import { Mic, Upload } from "lucide-react";
import { AUDIO_ACCEPT as ACCEPT, extFor, micErrorText, openMic, pickMime } from "../mic";

// "Plant a new take" — record straight from the mic or upload a file, then the
// local server analyzes it. The same dialog adds a TARGET voice (mode="target")
// and a one-off clip for the Analyze tab (mode="lab").

type Mode = "take" | "target" | "lab";
type Tab = "record" | "upload";

export function NewTakeModal({
  mode,
  onClose,
  onDone,
  suggestedLabel,
}: {
  mode: Mode;
  onClose: () => void;
  onDone: (entry: Recording | TargetVoice | LabEntry) => void;
  suggestedLabel?: string;
}) {
  const [tab, setTab] = useState<Tab>(mode === "take" ? "record" : "upload");
  const [label, setLabel] = useState(suggestedLabel ?? "");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [passage, setPassage] = useState<Passage | null>(null);

  // ---- recorder state
  const [recState, setRecState] = useState<"idle" | "recording" | "done">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  // mic warnings, debounced so they don't flicker on every pause or loud syllable
  const [micHint, setMicHint] = useState<"quiet" | "clip" | null>(null);
  const quietSince = useRef<number | null>(null);
  const clipUntil = useRef(0);
  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const raf = useRef<number>(0);
  const ctxRef = useRef<AudioContext | null>(null);
  const t0 = useRef(0);
  const mimeRef = useRef("");

  const previewSrc = tab === "record" ? blob : file;
  const previewUrl = useMemo(() => (previewSrc ? URL.createObjectURL(previewSrc) : null), [previewSrc]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const stopStream = () => {
    cancelAnimationFrame(raf.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    ctxRef.current?.close().catch(() => {});
    ctxRef.current = null;
  };
  useEffect(() => () => stopStream(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && recState !== "recording" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, recState, onClose]);

  async function startRecording() {
    setError(null);
    try {
      const stream = await openMic();
      streamRef.current = stream;
      const mime = pickMime();
      mimeRef.current = mime;
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      rec.onstop = () => {
        setBlob(new Blob(chunks.current, { type: mime || "audio/webm" }));
        setRecState("done");
        stopStream();
      };
      recRef.current = rec;
      rec.start(250);
      t0.current = performance.now();
      quietSince.current = null;
      clipUntil.current = 0;
      setMicHint(null);
      setRecState("recording");
      setBlob(null);

      const ctx = new AudioContext();
      ctxRef.current = ctx;
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      const tick = () => {
        an.getFloatTimeDomainData(buf);
        let s = 0;
        for (const v of buf) s += v * v;
        const lv = Math.min(1, Math.sqrt(s / buf.length) * 6);
        const now = performance.now();
        setLevel(lv);
        setElapsed((now - t0.current) / 1000);
        // clipping: show for 3 s after the last clip; quiet: only after 2.5 s of real quiet
        if (lv > 0.95) clipUntil.current = now + 3000;
        if (lv < 0.04) quietSince.current ??= now;
        else quietSince.current = null;
        const quiet = quietSince.current !== null && now - quietSince.current > 2500 && now - t0.current > 3000;
        const hint = now < clipUntil.current ? "clip" : quiet ? "quiet" : null;
        setMicHint((h) => (h === hint ? h : hint));
        raf.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) {
      setError(micErrorText(e));
      stopStream();
    }
  }

  const stopRecording = () => recRef.current?.state === "recording" && recRef.current.stop();

  const audioToSend: { data: Blob; name: string } | null =
    tab === "record"
      ? blob && { data: blob, name: `recording-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${extFor(mimeRef.current)}` }
      : file && { data: file, name: file.name };

  async function submit() {
    if (!audioToSend) return;
    if (!label.trim()) {
      setError(mode === "take" ? "Add a few words about what you were practicing." : mode === "lab" ? "Give this clip a name." : "Give this voice a name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const entry =
        mode === "take"
          ? await uploadTake(audioToSend.data, audioToSend.name, label.trim(), note.trim(), passage)
          : mode === "lab"
            ? await uploadLab(audioToSend.data, audioToSend.name, label.trim(), note.trim())
            : await uploadTarget(audioToSend.data, audioToSend.name, label.trim(), note.trim());
      onDone(entry);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <div className="ntm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && recState !== "recording" && onClose()}>
      <div className="ntm" role="dialog" aria-modal="true" aria-label={mode === "take" ? "New take" : mode === "lab" ? "Analyze a clip" : "Add a target voice"}>
        <button className="ntm-x" onClick={onClose} disabled={busy || recState === "recording"} aria-label="Close">
          <X size={18} aria-hidden />
        </button>
        <h3>{mode === "take" ? "New take" : mode === "lab" ? "Analyze a clip" : "Add a target"}</h3>
        <p className="ntm-sub">
          {mode === "take"
            ? "Same passage, same mic, every time. That's what makes takes comparable."
            : mode === "lab"
              ? "Any voice clip. It only goes into Analyze: no trends, no coaching."
              : "A voice you'd like to sound more like: a friend, a creator, you on a good day. Clean speech, 10+ seconds, not much background."}
        </p>

        {mode === "take" && <PassagePicker onChange={setPassage} disabled={busy || recState === "recording"} />}

        <div className="ntm-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "record"} className={tab === "record" ? "on" : ""} onClick={() => setTab("record")} disabled={busy || recState === "recording"}>
            <Mic size={15} aria-hidden className="inline-icon" /> Record
          </button>
          <button role="tab" aria-selected={tab === "upload"} className={tab === "upload" ? "on" : ""} onClick={() => setTab("upload")} disabled={busy || recState === "recording"}>
            <Upload size={15} aria-hidden className="inline-icon" /> Upload
          </button>
        </div>

        {tab === "record" ? (
          <div className="ntm-rec">
            <div className="ntm-rec-row">
              {recState !== "recording" ? (
                <button className="ntm-recbtn" onClick={startRecording} disabled={busy}>
                  <span className="dot" /> {recState === "done" ? "Record again" : "Start recording"}
                </button>
              ) : (
                <button className="ntm-recbtn live" onClick={stopRecording}>
                  <span className="sq" /> Stop
                </button>
              )}
              <div className="ntm-meter" aria-hidden>
                <div style={{ width: `${Math.round(level * 100)}%` }} />
              </div>
              <span className="ntm-time">{recState === "idle" ? "0:00" : mmss(elapsed)}</span>
            </div>
            {/* always present with a fixed height, so the dialog never resizes while you read */}
            <p className="ntm-hint ntm-mic-hint" aria-live="polite">
              {recState === "recording" && micHint === "quiet"
                ? "Very quiet. Check the right mic is picked and get a bit closer."
                : recState === "recording" && micHint === "clip"
                  ? "That's clipping. Back off the mic a little."
                  : "\u00a0"}
            </p>
          </div>
        ) : (
          <label
            className={`ntm-drop${drag ? " drag" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              const f = e.dataTransfer.files?.[0];
              if (f) setFile(f);
            }}
          >
            <input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} hidden />
            {file ? (
              <>
                <b>{file.name}</b>
                <span>{(file.size / 1e6).toFixed(1)} MB · click to choose a different file</span>
              </>
            ) : (
              <>
                <b>Drop an audio file here, or click to choose</b>
                <span>mp3 · m4a (Voice Memos) · wav · flac · ogg · opus · webm · aac · aiff · and more</span>
              </>
            )}
          </label>
        )}

        {previewUrl && (tab === "upload" || recState === "done") && (
          <audio className="ntm-preview" src={previewUrl} controls />
        )}

        <div className="ntm-fields">
          <label>
            <span>{mode === "take" ? "What were you practicing?" : "Name"}</span>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={mode === "take" ? "e.g. brighter resonance, lifting phrase endings" : mode === "lab" ? "e.g. Sam reading the rainbow passage" : "e.g. Maya's podcast voice"}
              disabled={busy}
            />
          </label>
          <label>
            <span>
              Note <span className="ntm-opt">(optional)</span>
            </span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={mode === "take" ? "how it felt, mic used…" : "where it's from"}
              disabled={busy}
            />
          </label>
        </div>

        {error && <p className="ntm-err">{error}</p>}

        <div className="ntm-actions">
          <button className="ntm-cancel" onClick={onClose} disabled={busy || recState === "recording"}>
            Cancel
          </button>
          <button className="ntm-go" onClick={submit} disabled={!audioToSend || busy || recState === "recording"}>
            {busy ? "Listening…" : mode === "take" ? "Analyze my take" : mode === "lab" ? "Analyze" : "Analyze this voice"}
          </button>
        </div>
        {busy && <p className="ntm-hint">This usually takes a few seconds.</p>}
      </div>
    </div>
  );
}
