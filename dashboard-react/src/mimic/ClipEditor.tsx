import { useEffect, useMemo, useRef, useState } from "react";
import RegionsPlugin, { type Region } from "wavesurfer.js/dist/plugins/regions.esm.js";
import type { MimicClip } from "../types";
import { AUDIO_ACCEPT, audioUrl } from "../mic";
import * as api from "../api";
import { SAMPLE_WAVE, secs, useWave } from "./useWave";

// Add a Mimic clip (choose a file → drag the pink window over the bit to
// imitate, ≤ 30 s → name + transcript) or edit an existing clip's name and
// transcript. The transcript box sits under the player so you can listen while
// you type: Ctrl+Space (or Alt+Space) plays / pauses without leaving the box.
//
// Speech-to-text isn't built in yet: the offline models are a separate
// download this build doesn't ship. The transcript is optional — scoring
// doesn't need it; it's shown as a script while you record.

export const MAX_CLIP_S = 30;
const MIN_CLIP_S = 1;

export function ClipEditor({
  clip,
  onClose,
  onSaved,
}: {
  /** edit this clip; omit to add a new one */
  clip?: MimicClip;
  onClose: () => void;
  onSaved: (c: MimicClip) => void;
}) {
  const editing = !!clip;
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [name, setName] = useState(clip?.name ?? "");
  const [transcript, setTranscript] = useState(clip?.transcript ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<{ start: number; end: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [rate, setRate] = useState(1);
  const [now, setNow] = useState(0);

  const fileUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (fileUrl) URL.revokeObjectURL(fileUrl); }, [fileUrl]);
  const url = editing ? (clip.audio ? audioUrl(clip.audio) : null) : fileUrl;

  const box = useRef<HTMLDivElement>(null);
  const regions = useMemo(() => RegionsPlugin.create(), [url]); // eslint-disable-line react-hooks/exhaustive-deps
  const { ws, ready, error: waveErr, duration } = useWave(box, url, {
    ...SAMPLE_WAVE,
    height: 80,
    plugins: editing ? [] : [regions],
  });
  const regionRef = useRef<Region | null>(null);
  const selRef = useRef(sel);
  selRef.current = sel;
  const loopRef = useRef(loop);
  loopRef.current = loop;

  // initial trim window: the first ≤ 30 s
  useEffect(() => {
    if (!ws || !ready) return;
    if (editing) {
      setSel({ start: 0, end: duration });
      return;
    }
    regions.clearRegions();
    const r = regions.addRegion({
      start: 0,
      end: Math.min(duration, MAX_CLIP_S),
      color: "rgba(255, 158, 197, 0.28)",
      drag: true,
      resize: true,
      minLength: MIN_CLIP_S,
      maxLength: MAX_CLIP_S,
    });
    regionRef.current = r;
    setSel({ start: r.start, end: r.end });
    const upd = (rg: Region) => setSel({ start: rg.start, end: rg.end });
    const offs = [regions.on("region-updated", upd), regions.on("region-update", upd)];
    return () => offs.forEach((o) => o());
  }, [ws, ready, duration, editing, regions]);

  useEffect(() => {
    if (!ws) return;
    const offs = [
      ws.on("play", () => setPlaying(true)),
      ws.on("pause", () => setPlaying(false)),
      ws.on("finish", () => setPlaying(false)),
      ws.on("timeupdate", (t) => {
        setNow(t);
        const s = selRef.current;
        if (s && t >= s.end - 0.01) {
          if (loopRef.current) ws.setTime(s.start);
          else {
            ws.pause();
            ws.setTime(s.start);
          }
        }
      }),
    ];
    return () => offs.forEach((o) => o());
  }, [ws]);

  useEffect(() => {
    ws?.setPlaybackRate(rate, true);
  }, [ws, rate, ready]);

  const toggle = () => {
    if (!ws || !sel) return;
    if (ws.isPlaying()) return ws.pause();
    const t = ws.getCurrentTime();
    if (t < sel.start || t >= sel.end - 0.05) ws.setTime(sel.start);
    ws.play();
  };
  const back = (s: number) => {
    if (!ws || !sel) return;
    ws.setTime(Math.max(sel.start, ws.getCurrentTime() - s));
  };

  const onKeyInText = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.altKey) && e.code === "Space") {
      e.preventDefault();
      toggle();
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function save() {
    setErr(null);
    if (!name.trim()) return setErr("Give this clip a name.");
    setBusy(true);
    try {
      if (editing) {
        onSaved(await api.editClip(clip.id, { name: name.trim(), transcript: transcript.trim() }));
      } else {
        if (!file) return setErr("Choose an audio file first.");
        // preview couldn't decode the format: let the server take the first 30 s
        const s = sel ?? { start: 0, end: MAX_CLIP_S };
        onSaved(
          await api.uploadClip(file, file.name, {
            name: name.trim(),
            transcript: transcript.trim(),
            start: s.start,
            end: Math.min(s.end, s.start + MAX_CLIP_S),
          }),
        );
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const len = sel ? sel.end - sel.start : 0;

  return (
    <div className="ntm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="ntm ntm-wide" role="dialog" aria-modal="true" aria-label={editing ? "Edit clip" : "Add a clip"}>
        <button className="ntm-x" onClick={onClose} disabled={busy} aria-label="Close">
          ✕
        </button>
        <h3>{editing ? "✏️ Edit clip" : "🎭 Add a clip to imitate"}</h3>
        <p className="ntm-sub">
          {editing
            ? "Rename the clip or fix its transcript. Listen while you type."
            : "Pick a voice you'd like to mimic — a creator, a friend, a line from a show. Then drag the pink window over the part to practise (up to 30 seconds; 3–10 s works best)."}
        </p>

        {!editing && (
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
              if (f) {
                setFile(f);
                if (!name) setName(f.name.replace(/\.[^.]+$/, ""));
              }
            }}
          >
            <input
              type="file"
              accept={AUDIO_ACCEPT}
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setFile(f);
                if (f && !name) setName(f.name.replace(/\.[^.]+$/, ""));
              }}
            />
            {file ? (
              <>
                <b>{file.name}</b>
                <span>click to choose a different file</span>
              </>
            ) : (
              <>
                <b>Drop an audio file here, or click to choose</b>
                <span>mp3 · m4a · wav · flac · ogg · opus · webm · aac · aiff · video files too</span>
              </>
            )}
          </label>
        )}

        {url && (
          <div className="ce-wave">
            <div ref={box} className="ce-wave-box" />
            {!ready && !waveErr && <p className="ntm-hint">loading the waveform…</p>}
            {waveErr && (
              <p className="ntm-hint">
                This format can't be previewed here — the first {MAX_CLIP_S} seconds will be used.
              </p>
            )}
            {ready && sel && (
              <div className="ce-controls">
                <button className="ce-play" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
                  {playing ? "⏸" : "▶"}
                </button>
                <button className="chip-btn" onClick={() => back(2)} title="back 2 seconds">
                  ⟲ 2 s
                </button>
                <label className="ce-opt">
                  <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> loop
                </label>
                <label className="ce-opt">
                  speed{" "}
                  <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
                    <option value={0.5}>0.5×</option>
                    <option value={0.75}>0.75×</option>
                    <option value={1}>1×</option>
                  </select>
                </label>
                <span className="ce-time">
                  {secs(now)}
                  {!editing && (
                    <>
                      {" "}
                      · clip {secs(sel.start)}–{secs(sel.end)} (<b className={len > MAX_CLIP_S ? "bad" : ""}>{len.toFixed(1)} s</b>)
                    </>
                  )}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="ntm-fields">
          <label>
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Maya — “honestly, no idea”" disabled={busy} />
          </label>
        </div>
        <label className="ce-transcript">
          <span>
            Transcript <span className="ntm-opt">(optional — shown as your script while you record)</span>
          </span>
          <textarea
            rows={3}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            onKeyDown={onKeyInText}
            placeholder="Type what's said in the clip. Ctrl+Space plays / pauses while you type."
            disabled={busy}
          />
        </label>

        {err && <p className="ntm-err">{err}</p>}
        <div className="ntm-actions">
          <button className="ntm-cancel" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="ntm-go" onClick={save} disabled={busy || (!editing && !file)}>
            {busy ? (editing ? "Saving…" : "Measuring the clip…") : editing ? "Save" : "Add clip 🎭"}
          </button>
        </div>
      </div>
    </div>
  );
}
