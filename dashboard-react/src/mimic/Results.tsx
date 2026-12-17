import { RotateCcw, SkipForward, Star, Trophy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MimicAttempt, MimicClip, RecordingDetail } from "../types";
import { audioUrl } from "../mic";
import { stToHz, type ScorePart, type ScoreResult } from "./score";
import { SAMPLE_WAVE, YOU_WAVE, secs, useWave } from "./useWave";

// Score card for one attempt: overall + stars, the eight equally-weighted
// parts, the two pitch contours on top of each other, and a player that plays
// the sample, your attempt, or both together.

export function Stars({ n, size = 18 }: { n: number; size?: number }) {
  return (
    <span className="mg-stars" style={{ fontSize: size }} aria-label={`${n} of 3 stars`}>
      {[0, 1, 2].map((i) => (
        <Star key={i} size={size} className={i < n ? "on" : ""} aria-hidden />
      ))}
    </span>
  );
}

const CHEER = [
  "Keep going. Listen again and match one thing at a time.",
  "Getting there.",
  "Really close!",
  "Spot on!",
];

function fmtPart(p: ScorePart, v: number | null): string {
  if (v == null) return "—";
  if (p.key === "pitch") return `${Math.round(stToHz(v))} Hz`;
  return `${v}${p.unit}`;
}

function PartRow({ p }: { p: ScorePart }) {
  const sc = p.score;
  return (
    <div className="mg-part" title={p.explain}>
      <div className="mg-part-name">
        <b>{p.label}</b>
        <span>{p.explain}</span>
      </div>
      <div className="mg-part-vals">
        {p.key === "shape" ? (
          <span>
            {p.you == null ? "not enough voicing to compare" : <>off by ~{p.you} st on average</>}
          </span>
        ) : (
          <>
            <span className="s">sample {fmtPart(p, p.sample)}</span>
            <span className="y">
              you {fmtPart(p, p.you)}
              {p.deltaUnit && p.delta != null && (
                <i className="mg-pct">
                  {" "}
                  ({p.delta > 0 ? "+" : ""}
                  {p.delta}
                  {p.deltaUnit})
                </i>
              )}
            </span>
          </>
        )}
      </div>
      <div className="mg-part-score">
        {sc == null ? (
          <span className="mg-na">not scored</span>
        ) : (
          <>
            <div className="mg-bar">
              <div className={sc >= 80 ? "good" : sc >= 50 ? "mid" : "low"} style={{ width: `${Math.max(3, sc)}%` }} />
            </div>
            <b>{sc}</b>
          </>
        )}
      </div>
      {p.hint && <div className="mg-part-hint">→ {p.hint}</div>}
    </div>
  );
}

/** Both pitch contours on one time axis (log-Hz). */
export function ContourOverlay({ a, b, dur }: { a: RecordingDetail | null; b: RecordingDetail | null; dur: number }) {
  const W = 640;
  const H = 170;
  const P = { l: 40, r: 8, t: 8, b: 20 };
  const vals = [...(a?.frames.hz ?? []), ...(b?.frames.hz ?? [])].filter((h): h is number => !!h && h > 0);
  if (!vals.length) return <p className="cap">No pitch to draw.</p>;
  const sorted = [...vals].sort((x, y) => x - y);
  const lo = Math.max(50, sorted[Math.floor(sorted.length * 0.01)] * 0.85);
  const hi = sorted[Math.floor(sorted.length * 0.99)] * 1.15;
  const x = (t: number) => P.l + (t / (dur || 1)) * (W - P.l - P.r);
  const y = (hz: number) =>
    P.t + (1 - (Math.log(hz) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (H - P.t - P.b);
  const path = (d: RecordingDetail | null) => {
    if (!d) return "";
    let s = "";
    let pen = false;
    let lastT = -1;
    d.frames.t.forEach((t, i) => {
      const h = d.frames.hz[i];
      if (!h || h <= 0 || h < lo || h > hi * 1.2) {
        pen = false;
        return;
      }
      if (pen && t - lastT > 0.06) pen = false;
      s += `${pen ? "L" : "M"}${x(t).toFixed(1)},${y(h).toFixed(1)}`;
      pen = true;
      lastT = t;
    });
    return s;
  };
  const ticks = [80, 100, 120, 150, 180, 220, 260, 320, 400, 500].filter((h) => h >= lo && h <= hi);
  const tStep = dur > 12 ? 5 : dur > 5 ? 2 : 1;
  return (
    <svg className="mg-contour" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Pitch contours: sample and you">
      {ticks.map((h) => (
        <g key={h}>
          <line x1={P.l} x2={W - P.r} y1={y(h)} y2={y(h)} stroke="#efe6f7" />
          <text x={P.l - 6} y={y(h) + 3} textAnchor="end" fontSize="10" fill="#9d8ba8">
            {h}
          </text>
        </g>
      ))}
      {Array.from({ length: Math.floor(dur / tStep) + 1 }, (_, i) => i * tStep).map((t) => (
        <text key={t} x={x(t)} y={H - 5} textAnchor="middle" fontSize="10" fill="#9d8ba8">
          {t}s
        </text>
      ))}
      <path d={path(a)} fill="none" stroke="#9b82db" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity="0.85" />
      <path d={path(b)} fill="none" stroke="#ff7fb2" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Sample + attempt waveforms with play sample / you / both. */
export function DualPlayer({ clip, attempt }: { clip: MimicClip; attempt: MimicAttempt }) {
  const boxA = useRef<HTMLDivElement>(null);
  const boxB = useRef<HTMLDivElement>(null);
  const A = useWave(boxA, clip.audio ? audioUrl(clip.audio) : null, { ...SAMPLE_WAVE, height: 54 });
  const B = useWave(boxB, attempt.audio ? audioUrl(attempt.audio) : null, { ...YOU_WAVE, height: 54 });
  const [mode, setMode] = useState<"none" | "sample" | "you" | "both">("none");
  const [mix, setMix] = useState(0.5); // 0 = all sample, 1 = all you (when playing both)
  const [t, setT] = useState(0);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    const a = A.ws;
    const b = B.ws;
    if (!a || !b) return;
    const ended = () => {
      if (!a.isPlaying() && !b.isPlaying()) setMode("none");
    };
    const offs = [
      a.on("finish", ended),
      b.on("finish", ended),
      a.on("timeupdate", (x) => modeRef.current !== "you" && setT(x)),
      b.on("timeupdate", (x) => modeRef.current === "you" && setT(x)),
      // clicking either waveform moves both playheads together
      a.on("interaction", (x) => b.setTime(Math.min(x, b.getDuration()))),
      b.on("interaction", (x) => a.setTime(Math.min(x, a.getDuration()))),
    ];
    return () => offs.forEach((o) => o());
  }, [A.ws, B.ws]);

  useEffect(() => {
    if (!A.ws || !B.ws) return;
    if (mode === "both") {
      A.ws.setVolume(Math.min(1, 2 * (1 - mix)));
      B.ws.setVolume(Math.min(1, 2 * mix));
    } else {
      A.ws.setVolume(1);
      B.ws.setVolume(1);
    }
  }, [mode, mix, A.ws, B.ws]);

  const stop = () => {
    A.ws?.pause();
    B.ws?.pause();
    setMode("none");
  };
  const play = (m: "sample" | "you" | "both") => {
    const a = A.ws;
    const b = B.ws;
    if (!a || !b) return;
    if (mode === m) return stop();
    a.pause();
    b.pause();
    const from = m === "you" ? b.getCurrentTime() : a.getCurrentTime();
    const start = from >= (m === "you" ? b : a).getDuration() - 0.05 ? 0 : from;
    a.setTime(start);
    b.setTime(Math.min(start, b.getDuration()));
    setMode(m);
    if (m !== "you") a.play();
    if (m !== "sample") b.play();
  };
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = A.ready && B.ready;
  return (
    <div className="mg-dual">
      <div className="mg-dual-row">
        <span className="mg-tag s">sample</span>
        <div ref={boxA} className="mg-dual-wave" />
      </div>
      <div className="mg-dual-row">
        <span className="mg-tag y">you</span>
        <div ref={boxB} className="mg-dual-wave" />
      </div>
      <div className="mg-dual-ctl">
        <button className={`chip-btn${mode === "sample" ? " on" : ""}`} onClick={() => play("sample")} disabled={!ready}>
          {mode === "sample" ? "⏸" : "▶"} sample
        </button>
        <button className={`chip-btn${mode === "you" ? " on" : ""}`} onClick={() => play("you")} disabled={!ready}>
          {mode === "you" ? "⏸" : "▶"} you
        </button>
        <button className={`chip-btn${mode === "both" ? " on" : ""}`} onClick={() => play("both")} disabled={!ready}>
          {mode === "both" ? "⏸" : "▶"} both together
        </button>
        <label className="mg-mix" title="Balance when playing both">
          sample
          <input type="range" min={0} max={1} step={0.05} value={mix} onChange={(e) => setMix(Number(e.target.value))} />
          you
        </label>
        <span className="ce-time">{secs(t)}</span>
      </div>
    </div>
  );
}

export function Results({
  clip,
  attempt,
  score,
  details,
  best,
  onRetry,
  onNext,
}: {
  clip: MimicClip;
  attempt: MimicAttempt;
  score: ScoreResult | null;
  details: { sample: RecordingDetail | null; you: RecordingDetail | null } | null;
  best: boolean;
  onRetry: () => void;
  onNext: (() => void) | null;
}) {
  if (!score)
    return (
      <div className="stat mg-results">
        <p className="cap">scoring…</p>
      </div>
    );
  const scored = score.parts.filter((p) => p.score != null);
  const focus = [...scored].sort((a, b) => (a.score ?? 0) - (b.score ?? 0))[0];
  return (
    <div className="stat mg-results">
      <div className="mg-res-head">
        <div className="mg-big">
          {score.overall ?? "—"}
          <small>/100</small>
        </div>
        <div>
          <Stars n={score.stars} size={26} />
          <p className="mg-cheer">
            {score.overall == null ? "Not enough voice to score that one. Try again a little louder." : CHEER[score.stars]}
            {best && score.overall != null && (
              <span className="mg-best">
                {" "}
                <Trophy size={13} aria-hidden className="inline-icon" /> your best on this clip
              </span>
            )}
          </p>
          {focus && focus.hint && (focus.score ?? 100) < 80 && (
            <p className="mg-focus">
              Biggest win next time: <b>{focus.label.toLowerCase()}</b>. {focus.hint}.
            </p>
          )}
        </div>
        <div className="mg-res-actions">
          <button className="ntm-go" onClick={onRetry}>
            <RotateCcw size={16} aria-hidden /> Try again
          </button>
          {onNext && (
            <button className="ntm-cancel" onClick={onNext}>
              <SkipForward size={16} aria-hidden /> Next clip
            </button>
          )}
        </div>
      </div>

      <DualPlayer clip={clip} attempt={attempt} />

      <div className="mg-contour-card">
        <div className="mg-legend">
          <span className="s">━ sample</span> <span className="y">━ you</span>
          <span className="cap"> pitch over time (Hz)</span>
        </div>
        <ContourOverlay a={details?.sample ?? null} b={details?.you ?? null} dur={clip.duration_s ?? 0} />
      </div>

      <div className="mg-parts">
        {score.parts.map((p) => (
          <PartRow key={p.key} p={p} />
        ))}
        <div className="mg-part muted" title="Loudness depends mostly on mic distance and gain">
          <div className="mg-part-name">
            <b>Loudness</b>
            <span>just for interest, mostly mic distance</span>
          </div>
          <div className="mg-part-vals">
            <span className="s">sample {score.loudness.sample ?? "—"} dB</span>
            <span className="y">you {score.loudness.you ?? "—"} dB</span>
          </div>
          <div className="mg-part-score">
            <span className="mg-na">not scored</span>
          </div>
        </div>
      </div>
      <p className="cap" style={{ marginTop: 10 }}>
        Every part counts the same: 100 is a perfect match, 50 is about one noticeable step off. Parts that can't be
        measured on a clip are left out, not counted as zero.
      </p>
    </div>
  );
}
