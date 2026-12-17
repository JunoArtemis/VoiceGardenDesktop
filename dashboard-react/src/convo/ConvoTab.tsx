import { Bot, ChartColumn, History, Mic, MessagesSquare, PenLine, Plus, Volume2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Help, SectionTitle } from "../components/Help";
import type { ConvoAnswer, Recording } from "../types";
import * as api from "../api";
import { ClaudeSetup } from "../coach/ClaudePanel";
import { LineChart } from "../components/LineChart";
import { CUSTOM_DECK_ID, DECKS, SCENARIOS } from "./decks";
import { listVoices, speak, ttsAvailable } from "./live";
import { Session, type SessionConfig } from "./Session";
import { gapRows, readingBaseline, SessionResults } from "./Results";

// Conversation: answer spoken questions out loud without a script, so your
// voice has to hold while you're thinking. Prompt cards, scripted phone
// role-plays, or (optionally) Claude as a real conversation partner.

interface Prefs {
  mode: "practice" | "test";
  pick: string; // deck id, "scenario:<id>" or "custom"
  partner: "cards" | "claude";
  turns: number;
  thinkS: number;
  answerS: number;
  endOnQuiet: boolean;
  interruptions: boolean;
  followups: boolean;
  showText: boolean;
  voice: string;
  rate: number;
}
const DEFAULT_PREFS: Prefs = {
  mode: "practice",
  pick: "warmup",
  partner: "cards",
  turns: 5,
  thinkS: 5,
  answerS: 60,
  endOnQuiet: true,
  interruptions: false,
  followups: true,
  showText: true,
  voice: "",
  rate: 1,
};
const PREFS_KEY = "vg.convo.prefs";
function loadPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return DEFAULT_PREFS;
  }
}

function SpeechSetup({ stt, onStt }: { stt: api.SttStatus | null; onStt: (s: api.SttStatus) => void }) {
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!stt?.downloading) return;
    const t = window.setInterval(() => api.sttStatus().then(onStt).catch(() => {}), 1000);
    return () => window.clearInterval(t);
  }, [stt?.downloading, onStt]);
  if (!stt) return null;
  const toggle = (on: boolean) =>
    api
      .putSettings({ stt_enabled: on })
      .then(() => api.sttStatus())
      .then(onStt)
      .catch((e) => setErr(String(e)));
  return (
    <div className="cv-card has-help">
      <Help>
        Writes down what you say in each answer, so you can read it back, and so Claude can reply to it. Uses{" "}
        {stt.model}. Your audio never leaves this computer.
      </Help>
      <div className="cv-card-h">
        <b>
          <Mic size={16} aria-hidden className="inline-icon" /> Transcripts
        </b>{" "}
        <span className="ntm-opt">(optional, on this computer)</span>
      </div>
      {!stt.engine ? (
        <p className="ntm-err">
          The speech engine couldn't load in this build{stt.engine_error ? ` (${stt.engine_error})` : ""}. Rebuilding the
          app fixes this.
        </p>
      ) : stt.installed ? (
        <div className="cv-row">
          <label className="cv-check">
            <input type="checkbox" checked={stt.enabled} onChange={(e) => toggle(e.target.checked)} /> transcribe my answers
          </label>
          <span className="cl-fine">model installed</span>
          <button className="chip-btn" onClick={() => api.sttRemove().then(onStt)}>
            remove model
          </button>
        </div>
      ) : stt.downloading ? (
        <div className="cv-row">
          <div className="mg-progress cv-dl">
            <div style={{ width: `${Math.round((100 * stt.done) / stt.total)}%` }} />
          </div>
          <span className="cl-fine">
            {stt.phase === "unpacking" ? "unpacking…" : `${Math.round(stt.done / 1e6)} / ${Math.round(stt.total / 1e6)} MB`}
          </span>
        </div>
      ) : (
        <div className="cv-row">
          <button
            className="ntm-go sm"
            onClick={() =>
              api
                .sttInstall()
                .then((s) => {
                  onStt(s);
                  return api.putSettings({ stt_enabled: true });
                })
                .catch((e) => setErr(String(e)))
            }
          >
            Download the model ({stt.download_mb} MB)
          </button>
          <span className="cl-fine">one-time download · {stt.license}</span>
        </div>
      )}
      {(stt.error || err) && <p className="ntm-err">{stt.error || err}</p>}
    </div>
  );
}

function Seg<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { v: T; label: string; disabled?: boolean; title?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="mg-order cv-seg" role="group">
      {options.map((o) => (
        <button
          key={String(o.v)}
          className={value === o.v ? "on" : ""}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.v)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ConvoTab({
  apiOk,
  takes,
  floor,
  claude,
  onClaude,
  version,
  onDataChanged,
}: {
  apiOk: boolean;
  takes: Recording[];
  floor: number;
  claude: api.ClaudeStatus | null;
  onClaude: (s: api.ClaudeStatus) => void;
  version: number;
  onDataChanged: () => void;
}) {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [answers, setAnswers] = useState<ConvoAnswer[]>([]);
  const [stt, setStt] = useState<api.SttStatus | null>(null);
  const [custom, setCustom] = useState<string[]>([]);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [running, setRunning] = useState<SessionConfig | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [claudeSetup, setClaudeSetup] = useState(false);

  const set = (p: Partial<Prefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });

  const load = useCallback(() => api.listAnswers().then(setAnswers).catch(() => {}), []);
  useEffect(() => {
    if (!apiOk) return;
    load();
    api.sttStatus().then(setStt).catch(() => {});
    api
      .getSettings()
      .then((s) => setCustom(s.convo_custom_prompts ?? []))
      .catch(() => {});
  }, [apiOk, load, version]);
  useEffect(() => {
    listVoices().then((vs) => setVoices(vs.filter((v) => v.lang?.toLowerCase().startsWith("en"))));
  }, []);

  const sessions = useMemo(() => {
    const by = new Map<string, ConvoAnswer[]>();
    for (const a of answers) by.set(a.session_id, [...(by.get(a.session_id) ?? []), a]);
    return [...by.entries()]
      .map(([id, list]) => ({
        id,
        list,
        started: list[0].session_started || list[0].created_at || list[0].date,
        deck: list[0].deck,
        mode: list[0].mode,
        claude: list.some((a) => a.prompt_by === "claude"),
      }))
      .sort((a, b) => (a.started < b.started ? 1 : -1));
  }, [answers]);

  const base = useMemo(() => readingBaseline(takes), [takes]);
  const trend = useMemo(() => {
    const chrono = [...sessions].reverse();
    return chrono.map((s, i) => {
      const rows = gapRows(s.list, base);
      const g = (k: string) => rows.find((r) => r.def.key === k)?.gap ?? null;
      return { i: i + 1, title: `${new Date(s.started).toLocaleDateString()} · ${s.deck} · ${s.mode}`, pitch: g("pitch"), landing: g("landing") };
    });
  }, [sessions, base]);

  const sttReady = !!(stt?.installed && stt.enabled);
  const claudeReady = !!claude?.route;
  const scenario = prefs.pick.startsWith("scenario:") ? SCENARIOS.find((s) => `scenario:${s.id}` === prefs.pick) : null;
  const deck = DECKS.find((d) => d.id === prefs.pick) ?? null;
  const partner = prefs.partner === "claude" && sttReady && claudeReady ? "claude" : "cards";
  const canStart = !!(scenario || deck || (prefs.pick === CUSTOM_DECK_ID && custom.length));

  const start = () => {
    const source: SessionConfig["source"] = scenario
      ? { kind: "scenario", scenario }
      : deck
        ? { kind: "deck", deck }
        : { kind: "custom", prompts: custom };
    setViewing(null);
    setRunning({
      mode: prefs.mode,
      partner,
      source,
      turns: prefs.turns,
      thinkS: prefs.thinkS,
      answerS: prefs.answerS,
      endOnQuiet: prefs.endOnQuiet,
      interruptions: prefs.interruptions,
      followups: prefs.followups,
      showText: prefs.showText,
      voice: prefs.voice,
      rate: prefs.rate,
      stt: sttReady,
      floor,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  if (!apiOk)
    return (
      <div className="empty">
        Open the Voice Garden app (or run <code>uv run server.py</code>) to practice talking.
      </div>
    );

  if (running)
    return (
      <section>
        <Session
          config={running}
          onCancel={() => {
            setRunning(null);
            load();
          }}
          onDone={(sid) => {
            setRunning(null);
            load().then(() => setViewing(sid));
            onDataChanged();
          }}
        />
      </section>
    );

  const viewed = sessions.find((s) => s.id === viewing);

  return (
    <>
      <section className="tab-intro has-help">
        <Help>
          Reading is the easy part. Talking is where voices slip, because you're busy thinking. Answer spoken questions
          with no script, then see how your voice held up compared with your reading takes.
        </Help>
        <div>
          <h2 className="section-title" style={{ margin: 0 }}>
            <MessagesSquare size={22} aria-hidden className="section-icon" /> Talk
          </h2>
          <p>Answer out loud, no script.</p>
        </div>
      </section>

      {viewed && (
        <section>
          <h2 className="section-title">
            <ChartColumn size={22} aria-hidden className="section-icon" /> {viewed.deck}{" "}
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>
              · {new Date(viewed.started).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            </span>
            <button className="chip-btn" style={{ marginLeft: "auto" }} onClick={() => setViewing(null)}>
              close
            </button>
          </h2>
          <SessionResults
            answers={viewed.list}
            takes={takes}
            onDeleteAnswer={(id) =>
              api.deleteAnswer(id).then(() => {
                load();
                onDataChanged();
              })
            }
          />
        </section>
      )}

      <section>
        <SectionTitle icon={Plus} title="New" />
        <div className="cv-card">
          <div className="cv-row">
            <span className="cv-label">Mode</span>
            <Seg
              value={prefs.mode}
              onChange={(v) => set({ mode: v })}
              options={[
                { v: "practice", label: "Practice · live pitch light" },
                { v: "test", label: "Test · feedback at the end" },
              ]}
            />
          </div>

          <span className="cv-label">Talk about</span>
          <div className="cv-picks">
            {DECKS.map((d) => (
              <button key={d.id} className={`cv-pick${prefs.pick === d.id ? " on" : ""}`} onClick={() => set({ pick: d.id })}>
                <span>
                  <d.icon size={20} aria-hidden />
                </span>
                <b>{d.title}</b>
                <small>{d.blurb}</small>
              </button>
            ))}
            <button
              className={`cv-pick${prefs.pick === CUSTOM_DECK_ID ? " on" : ""}`}
              onClick={() => set({ pick: CUSTOM_DECK_ID })}
            >
              <span>
                <PenLine size={20} aria-hidden />
              </span>
              <b>Yours</b>
              <small>{custom.length ? `${custom.length} saved` : "write your own questions"}</small>
            </button>
          </div>
          <span className="cv-label">Role-play</span>
          <div className="cv-picks">
            {SCENARIOS.map((s) => (
              <button
                key={s.id}
                className={`cv-pick small${prefs.pick === `scenario:${s.id}` ? " on" : ""}`}
                onClick={() => set({ pick: `scenario:${s.id}` })}
              >
                <span>
                  <s.icon size={18} aria-hidden />
                </span>
                <b>{s.title}</b>
              </button>
            ))}
          </div>
          {scenario && <p className="cv-goal">Goal: {scenario.goal}</p>}

          {prefs.pick === CUSTOM_DECK_ID && (
            <div className="cv-custom">
              <textarea
                rows={5}
                value={customDraft ?? custom.join("\n")}
                onChange={(e) => setCustomDraft(e.target.value)}
                placeholder="One question per line"
              />
              {customDraft != null && (
                <button
                  className="ntm-go sm"
                  onClick={() => {
                    const list = customDraft.split("\n").map((x) => x.trim()).filter(Boolean);
                    api.putSettings({ convo_custom_prompts: list }).then(() => {
                      setCustom(list);
                      setCustomDraft(null);
                    });
                  }}
                >
                  Save questions
                </button>
              )}
            </div>
          )}

          <div className="cv-row">
            <span className="cv-label">Partner</span>
            <Seg
              value={partner}
              onChange={(v) => {
                set({ partner: v });
                if (v === "claude" && !claudeReady) setClaudeSetup(true);
              }}
              options={[
                { v: "cards", label: scenario ? "Scripted lines" : "Prompt cards" },
                {
                  v: "claude",
                  label: "Claude · replies to you",
                  disabled: !sttReady || !claudeReady,
                  title: !sttReady
                    ? "Needs transcripts (below) so Claude can hear your answers"
                    : !claudeReady
                      ? "Needs a Claude connection"
                      : undefined,
                },
              ]}
            />
          </div>
          {(!sttReady || !claudeReady) && (
            <p className="cl-fine">
              For a real back-and-forth with Claude, turn on transcripts below
              {!claudeReady && (
                <>
                  {" "}and{" "}
                  <button className="cv-link" onClick={() => setClaudeSetup((v) => !v)}>
                    connect Claude
                  </button>
                </>
              )}
              . Claude only gets the text of your answers, never the audio.
            </p>
          )}
          {claudeSetup && claude && !claudeReady && (
            <ClaudeSetup status={claude} onStatus={onClaude} onClose={() => setClaudeSetup(false)} />
          )}

          <div className="cv-opts">
            {!(scenario && partner === "cards") && (
              <label>
                answers
                <select value={prefs.turns} onChange={(e) => set({ turns: Number(e.target.value) })}>
                  {[3, 5, 8, 12].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              think time
              <select value={prefs.thinkS} onChange={(e) => set({ thinkS: Number(e.target.value) })}>
                {[0, 3, 5, 10, 15].map((n) => (
                  <option key={n} value={n}>
                    {n ? `${n} s` : "none"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              answers up to
              <select value={prefs.answerS} onChange={(e) => set({ answerS: Number(e.target.value) })}>
                {[30, 60, 90, 120].map((n) => (
                  <option key={n} value={n}>
                    {n} s
                  </option>
                ))}
              </select>
            </label>
            <label className="cv-check">
              <input type="checkbox" checked={prefs.endOnQuiet} onChange={(e) => set({ endOnQuiet: e.target.checked })} />
              end my turn when I stop talking
            </label>
            <label className="cv-check">
              <input type="checkbox" checked={prefs.showText} onChange={(e) => set({ showText: e.target.checked })} />
              show the question on screen
            </label>
            {deck && partner === "cards" && (
              <label className="cv-check">
                <input type="checkbox" checked={prefs.followups} onChange={(e) => set({ followups: e.target.checked })} />
                sometimes ask a follow-up
              </label>
            )}
            <label className="cv-check" title="Short reactions like “oh, really?” while you talk. Use headphones.">
              <input
                type="checkbox"
                checked={prefs.interruptions}
                onChange={(e) => set({ interruptions: e.target.checked })}
              />
              interrupt me now and then <span className="ntm-opt">(headphones)</span>
            </label>
          </div>
          <div className="cv-opts">
            {ttsAvailable() ? (
              <>
                <label>
                  voice
                  <select value={prefs.voice} onChange={(e) => set({ voice: e.target.value })}>
                    <option value="">system default</option>
                    {voices.map((v) => (
                      <option key={v.voiceURI} value={v.voiceURI}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  speed
                  <select value={prefs.rate} onChange={(e) => set({ rate: Number(e.target.value) })}>
                    {[0.85, 1, 1.15].map((n) => (
                      <option key={n} value={n}>
                        {n}×
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="chip-btn"
                  onClick={() => speak("Hi! How has your day been so far?", { voice: prefs.voice, rate: prefs.rate })}
                >
                  <Volume2 size={14} aria-hidden className="inline-icon" /> test voice
                </button>
              </>
            ) : (
              <span className="cl-fine">Speech output isn't available here, so questions show on screen.</span>
            )}
          </div>
          <div className="cv-row">
            <button className="ntm-go" disabled={!canStart} onClick={start}>
              <MessagesSquare size={17} aria-hidden /> Start {partner === "claude" ? "talking with Claude" : ""}
            </button>
            <span className="cl-fine">
              {prefs.mode === "practice"
                ? "A light shows your pitch while you talk."
                : "No feedback while you talk, results at the end."}{" "}
              Space ends your answer early.
            </span>
          </div>
        </div>
        <SpeechSetup stt={stt} onStt={setStt} />
      </section>

      {sessions.length > 0 && (
        <section>
          <SectionTitle
            icon={History}
            title="Sessions"
            help={`Each gap compares your talking with your last ${base.length || "few"} reading take${base.length === 1 ? "" : "s"}.`}
          />
          {trend.length >= 2 && base.length > 0 && (
            <div className="chart-grid">
              <div className="chart-card">
                <h3>Pitch gap vs reading</h3>
                <p className="cap">0 = same as reading, above is fine</p>
                <LineChart points={trend.map((t) => ({ label: t.i, y: t.pitch, title: t.title }))} target={0} />
              </div>
              <div className="chart-card">
                <h3>Landing gap vs reading</h3>
                <p className="cap">how much lower phrases land while you're thinking</p>
                <LineChart points={trend.map((t) => ({ label: t.i, y: t.landing, title: t.title }))} color="#d46aa0" target={0} />
              </div>
            </div>
          )}
          <div className="lab-list">
            {sessions.map((s) => {
              const rows = gapRows(s.list, base);
              const pg = rows.find((r) => r.def.key === "pitch")?.gap;
              const lg = rows.find((r) => r.def.key === "landing")?.gap;
              return (
                <div
                  key={s.id}
                  className={`lab-item${viewing === s.id ? " on" : ""}`}
                  onClick={() => {
                    setViewing(s.id);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <div className="lab-item-main">
                    <b>
                      {s.claude && <Bot size={15} aria-hidden className="inline-icon" />} 
                      {s.deck}
                    </b>
                    <span>
                      {new Date(s.started).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · {s.mode} ·{" "}
                      {s.list.length} answer{s.list.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="lab-item-chips">
                    {pg != null && (
                      <span>
                        pitch {pg > 0 ? "+" : ""}
                        {Math.round(pg)} Hz
                      </span>
                    )}
                    {lg != null && (
                      <span>
                        landing {lg > 0 ? "+" : ""}
                        {Math.round(lg)} Hz
                      </span>
                    )}
                  </div>
                  <div className="rec-del" onClick={(e) => e.stopPropagation()}>
                    {confirmDel === s.id ? (
                      <>
                        remove session? <button onClick={() => api.deleteSession(s.id).then(() => { setConfirmDel(null); if (viewing === s.id) setViewing(null); load(); onDataChanged(); })}>yes, remove</button>
                        <button onClick={() => setConfirmDel(null)}>keep</button>
                      </>
                    ) : (
                      <button onClick={() => setConfirmDel(s.id)}>remove</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
