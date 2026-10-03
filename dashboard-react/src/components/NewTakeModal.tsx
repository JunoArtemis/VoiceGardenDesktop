import { useEffect, useMemo, useRef, useState } from "react";
import { uploadTake, uploadTarget } from "../api";
import type { Recording, TargetVoice } from "../types";

// "Plant a new take" — record straight from the mic or upload a file, then the
// local server analyzes it. The same dialog adds a TARGET voice (mode="target").

type Mode = "take" | "target";
type Tab = "record" | "upload";

const ACCEPT =
  "audio/*,video/mp4,video/quicktime,.m4a,.mp3,.wav,.flac,.ogg,.oga,.opus,.webm,.aac,.aiff,.aif,.caf,.wma,.mp4,.mov,.3gp,.amr";

// Public-domain reading passage (Aesop, as used by the IPA). Reading the same
// text every time keeps takes comparable.
const PASSAGE =
  "The North Wind and the Sun were disputing which was the stronger, when a traveler came along wrapped in a warm cloak. They agreed that the one who first succeeded in making the traveler take his cloak off should be considered stronger than the other. Then the North Wind blew as hard as he could, but the more he blew the more closely did the traveler fold his cloak around him; and at last the North Wind gave up the attempt. Then the Sun shined out warmly, and immediately the traveler took off his cloak. And so the North Wind was obliged to confess that the Sun was the stronger of the two.";

function pickMime(): string {
  const prefs = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const m of prefs) if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  return "";
}
const extFor = (mime: string) => (mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm");

export function NewTakeModal({
  mode,
  onClose,
  onDone,
  suggestedLabel,
}: {
  mode: Mode;
  onClose: () => void;
  onDone: (entry: Recording | TargetVoice) => void;
  suggestedLabel?: string;
}) {
  const [tab, setTab] = useState<Tab>(mode === "target" ? "upload" : "record");
  const [label, setLabel] = useState(suggestedLabel ?? "");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [showPassage, setShowPassage] = useState(mode === "take");

  // ---- recorder state
  const [recState, setRecState] = useState<"idle" | "recording" | "done">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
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
      // Turn OFF the browser's voice processing — noise suppression and auto
      // gain reshape the spectrum and would skew resonance/weight numbers.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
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
        setLevel(Math.min(1, Math.sqrt(s / buf.length) * 6));
        setElapsed((performance.now() - t0.current) / 1000);
        raf.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) {
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Microphone access was blocked. Allow it in System Settings → Privacy & Security → Microphone, then try again."
          : `Couldn't start the microphone (${String(e)})`,
      );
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
      setError(mode === "take" ? "Add a few words about what you were practicing." : "Give this voice a name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const entry =
        mode === "take"
          ? await uploadTake(audioToSend.data, audioToSend.name, label.trim(), note.trim())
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
      <div className="ntm" role="dialog" aria-modal="true" aria-label={mode === "take" ? "New take" : "Add a target voice"}>
        <button className="ntm-x" onClick={onClose} disabled={busy || recState === "recording"} aria-label="Close">
          ✕
        </button>
        <h3>{mode === "take" ? "🌱 Plant a new take" : "🎯 Add a target voice"}</h3>
        <p className="ntm-sub">
          {mode === "take"
            ? "Record the same passage each time, on the same mic, for the fairest comparisons."
            : "A clip of a voice you'd like to sound more like — a friend, a creator, a recording of yourself on a good day. Clean speech, little music or background noise, 10+ seconds."}
        </p>

        <div className="ntm-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "record"} className={tab === "record" ? "on" : ""} onClick={() => setTab("record")} disabled={busy || recState === "recording"}>
            🎙️ Record
          </button>
          <button role="tab" aria-selected={tab === "upload"} className={tab === "upload" ? "on" : ""} onClick={() => setTab("upload")} disabled={busy || recState === "recording"}>
            📁 Upload a file
          </button>
        </div>

        {tab === "record" ? (
          <div className="ntm-rec">
            {mode === "take" && (
              <button className="coach-link" onClick={() => setShowPassage((s) => !s)}>
                {showPassage ? "hide reading passage" : "show a reading passage"}
              </button>
            )}
            {showPassage && <p className="ntm-passage">{PASSAGE}</p>}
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
            {recState === "recording" && elapsed > 3 && level < 0.04 && (
              <p className="ntm-hint">Very quiet — check the right microphone is selected and move a little closer.</p>
            )}
            {recState === "recording" && level > 0.95 && <p className="ntm-hint">That's clipping — back off the mic a little.</p>}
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
              placeholder={mode === "take" ? "e.g. brighter resonance, lifting phrase endings" : "e.g. Maya's podcast voice"}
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
            {busy ? "Listening closely…" : mode === "take" ? "Analyze my take 🌸" : "Analyze this voice 🎯"}
          </button>
        </div>
        {busy && <p className="ntm-hint">This usually takes a few seconds.</p>}
      </div>
    </div>
  );
}
