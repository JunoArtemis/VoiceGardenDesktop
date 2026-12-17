import { ChartColumn, Film, History, Mic, Plus, Repeat2, Shuffle, Trophy } from "lucide-react";
import { Help } from "../components/Help";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MimicAttempt, MimicClip, RecordingDetail } from "../types";
import * as api from "../api";
import { fmt } from "../zones";
import { scoreAttempt, type ScoreResult } from "./score";
import { ClipEditor } from "./ClipEditor";
import { GameStage } from "./GameStage";
import { Results, Stars } from "./Results";

// Mimic: upload clips of voices you like, then try to say each one exactly
// like it. Every attempt is scored on eight voice parameters, weighted equally.

interface Scored {
  score: ScoreResult;
  sample: RecordingDetail | null;
  you: RecordingDetail | null;
}

/** Score every attempt (client-side; detail JSONs are cached). */
function useScores(clips: MimicClip[], attempts: MimicAttempt[]) {
  const [scores, setScores] = useState<Record<number, Scored>>({});
  useEffect(() => {
    let alive = true;
    const byId = new Map(clips.map((c) => [c.id, c]));
    Promise.all(
      attempts.map(async (a) => {
        const c = byId.get(a.clip_id);
        if (!c) return null;
        const [sd, yd] = await Promise.all([api.fetchDetail(c.detail), api.fetchDetail(a.detail)]);
        return [a.id, { score: scoreAttempt({ rec: c, detail: sd }, { rec: a, detail: yd }), sample: sd, you: yd }] as const;
      }),
    ).then((rows) => {
      if (!alive) return;
      const out: Record<number, Scored> = {};
      for (const r of rows) if (r) out[r[0]] = r[1];
      setScores(out);
    });
    return () => {
      alive = false;
    };
  }, [clips, attempts]);
  return scores;
}

const timeOf = (a: MimicAttempt) =>
  a.created_at ? new Date(a.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : a.date;

export function MimicTab({ apiOk, version, onDataChanged }: { apiOk: boolean; version: number; onDataChanged: () => void }) {
  const [clips, setClips] = useState<MimicClip[] | null>(null);
  const [attempts, setAttempts] = useState<MimicAttempt[]>([]);
  const [clipId, setClipId] = useState<number | null>(null);
  const [viewAttempt, setViewAttempt] = useState<number | null>(null);
  const [editor, setEditor] = useState<{ clip?: MimicClip } | null>(null);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);
  const [confirmDelAttempt, setConfirmDelAttempt] = useState<number | null>(null);
  const [shuffle, setShuffle] = useState(false);
  const [order, setOrder] = useState<number[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    () =>
      Promise.all([api.listClips(), api.listAttempts()])
        .then(([c, a]) => {
          setClips([...c].sort((x, y) => x.id - y.id));
          setAttempts(a);
        })
        .catch(() => setClips([])),
    [],
  );
  useEffect(() => {
    if (apiOk) load();
    else setClips([]);
  }, [apiOk, load, version]);

  const C = useMemo(() => clips ?? [], [clips]);
  const scores = useScores(C, attempts);
  const clip = C.find((c) => c.id === clipId) ?? null;

  // play order: as added, or a shuffled deck (reshuffled when turned on / clips change)
  useEffect(() => {
    const ids = C.map((c) => c.id);
    if (!shuffle) return setOrder(ids);
    const d = [...ids];
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    setOrder(d);
  }, [shuffle, clips]); // eslint-disable-line react-hooks/exhaustive-deps

  const nextId = useMemo(() => {
    if (order.length < 2 || clipId == null) return null;
    const i = order.indexOf(clipId);
    return order[(i + 1) % order.length];
  }, [order, clipId]);

  const mine = useMemo(
    () => attempts.filter((a) => a.clip_id === clipId).sort((a, b) => b.id - a.id),
    [attempts, clipId],
  );
  const bestOf = (id: number) => {
    let best: number | null = null;
    for (const a of attempts)
      if (a.clip_id === id) {
        const o = scores[a.id]?.score.overall;
        if (o != null && (best == null || o > best)) best = o;
      }
    return best;
  };
  const bestHere = clipId != null ? bestOf(clipId) : null;

  const pick = (id: number) => {
    setClipId(id);
    setViewAttempt(null);
    requestAnimationFrame(() => stageRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const onAttempt = (a: MimicAttempt) => {
    setAttempts((xs) => [...xs, a]);
    setViewAttempt(a.id);
    onDataChanged();
    setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
  };

  const removeClip = (id: number) =>
    api.deleteClip(id).then(() => {
      setConfirmDel(null);
      if (clipId === id) setClipId(null);
      load();
      onDataChanged();
    });
  const removeAttempt = (id: number) =>
    api.deleteAttempt(id).then(() => {
      setConfirmDelAttempt(null);
      if (viewAttempt === id) setViewAttempt(null);
      setAttempts((xs) => xs.filter((a) => a.id !== id));
      onDataChanged();
    });

  if (!apiOk)
    return (
      <div className="empty">
        Open the Voice Garden app (or run <code>uv run server.py</code>) to play Mimic.
      </div>
    );

  const shown = viewAttempt != null ? attempts.find((a) => a.id === viewAttempt) ?? null : null;
  const shownScore = shown ? scores[shown.id] : undefined;

  return (
    <>
      <section className="tab-intro has-help">
        <Help>
          Add short clips of voices you love, then try to say each one <i>exactly</i> like it: same pitch, melody,
          resonance, weight and phrasing. Each attempt records for exactly as long as the clip and gets scored on eight
          parts, all weighted the same.
        </Help>
        <div>
          <h2 className="section-title" style={{ margin: 0 }}>
            <Repeat2 size={22} aria-hidden className="section-icon" /> Mimic
          </h2>
          <p>Copy a voice you love, line by line.</p>
        </div>
        <button className="ntm-go" onClick={() => setEditor({})}>
          <Plus size={17} aria-hidden /> Add a clip
        </button>
      </section>

      {clips && C.length === 0 && (
        <section className="welcome">
          <h2>How it works</h2>
          <ul>
            <li>Upload a clip and drag the window over one short line (3–10 seconds is best, 30 max).</li>
            <li>Type what's said if you want. It shows as your script while you record.</li>
            <li>Listen as much as you like, then hit Start: 3 · 2 · 1, and speak along with the playhead.</li>
            <li>It stops by itself at the clip's length. Compare by ear (play both together!) and by score.</li>
          </ul>
          <button className="ntm-go" onClick={() => setEditor({})}>
            <Plus size={17} aria-hidden /> Add your first clip
          </button>
        </section>
      )}

      {C.length > 0 && (
        <section>
          <div className="mg-lib-head">
            <h2 className="section-title" style={{ margin: 0 }}>
              <Film size={22} aria-hidden className="section-icon" /> Clips
            </h2>
            <div className="mg-order" role="group" aria-label="Play order">
              <button className={!shuffle ? "on" : ""} onClick={() => setShuffle(false)}>
                in order
              </button>
              <button className={shuffle ? "on" : ""} onClick={() => setShuffle(true)}>
                <Shuffle size={14} aria-hidden className="inline-icon" /> shuffle
              </button>
            </div>
          </div>
          <div className="mg-lib">
            {order
              .map((id) => C.find((c) => c.id === id))
              .filter((c): c is MimicClip => !!c)
              .map((c) => {
                const n = attempts.filter((a) => a.clip_id === c.id).length;
                const b = bestOf(c.id);
                const st = b == null ? 0 : b >= 85 ? 3 : b >= 70 ? 2 : b >= 50 ? 1 : 0;
                return (
                  <div
                    key={c.id}
                    className={`mg-card${c.id === clipId ? " on" : ""}`}
                    onClick={() => pick(c.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => e.key === "Enter" && pick(c.id)}
                  >
                    <b className="mg-card-name">{c.name}</b>
                    <span className="mg-card-meta">
                      {fmt(c.duration_s, "s")} · {n} attempt{n === 1 ? "" : "s"}
                    </span>
                    {c.transcript && <span className="mg-card-tx">“{c.transcript}”</span>}
                    <span className="mg-card-best">
                      <Stars n={st} size={14} /> {b != null ? `best ${b}` : "not played yet"}
                    </span>
                    <div className="mg-card-tools" onClick={(e) => e.stopPropagation()}>
                      {confirmDel === c.id ? (
                        <>
                          remove clip{n ? ` and its ${n} attempt${n === 1 ? "" : "s"}` : ""}?{" "}
                          <button onClick={() => removeClip(c.id)}>yes</button>
                          <button onClick={() => setConfirmDel(null)}>keep</button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => setEditor({ clip: c })}>edit</button>
                          <button onClick={() => setConfirmDel(c.id)}>remove</button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
          {!clip && <p className="take-hint">pick a clip to play</p>}
        </section>
      )}

      {clip && (
        <section ref={stageRef} className="mg-section">
          <h2 className="section-title">
            <Mic size={22} aria-hidden className="section-icon" /> {clip.name}
            {bestHere != null && <span className="lab-date">best {bestHere}</span>}
          </h2>
          <GameStage key={clip.id} clip={clip} onAttempt={onAttempt} />
        </section>
      )}

      {clip && shown && (
        <section ref={resultsRef}>
          <h2 className="section-title">
            <ChartColumn size={22} aria-hidden className="section-icon" /> Score{" "}
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>· {timeOf(shown)}</span>
          </h2>
          <Results
            key={shown.id}
            clip={clip}
            attempt={shown}
            score={shownScore?.score ?? null}
            details={shownScore ? { sample: shownScore.sample, you: shownScore.you } : null}
            best={shownScore?.score.overall != null && shownScore.score.overall === bestHere && mine.length > 1}
            onRetry={() => stageRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
            onNext={nextId != null && nextId !== clip.id ? () => pick(nextId) : null}
          />
        </section>
      )}

      {clip && mine.length > 0 && (
        <section>
          <h2 className="section-title">
            <History size={22} aria-hidden className="section-icon" /> Attempts
          </h2>
          <div className="mg-attempts">
            {mine.map((a) => {
              const s = scores[a.id]?.score;
              const isBest = s?.overall != null && s.overall === bestHere;
              return (
                <div
                  key={a.id}
                  className={`mg-att${a.id === viewAttempt ? " on" : ""}`}
                  onClick={() => {
                    setViewAttempt(a.id);
                    setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <span className="mg-att-score">{s?.overall ?? "—"}</span>
                  <Stars n={s?.stars ?? 0} size={14} />
                  <span className="mg-att-time">{timeOf(a)}</span>
                  {isBest && (
                    <span className="mg-best">
                      <Trophy size={13} aria-hidden className="inline-icon" /> best
                    </span>
                  )}
                  <span className="rec-del" onClick={(e) => e.stopPropagation()}>
                    {confirmDelAttempt === a.id ? (
                      <>
                        remove? <button onClick={() => removeAttempt(a.id)}>yes</button>
                        <button onClick={() => setConfirmDelAttempt(null)}>keep</button>
                      </>
                    ) : (
                      <button onClick={() => setConfirmDelAttempt(a.id)}>remove</button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {editor && (
        <ClipEditor
          clip={editor.clip}
          onClose={() => setEditor(null)}
          onSaved={(c) => {
            setEditor(null);
            load().then(() => pick(c.id));
            onDataChanged();
          }}
        />
      )}
    </>
  );
}
