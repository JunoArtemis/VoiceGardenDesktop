import { useEffect, useMemo, useRef, useState } from "react";
import type { CoachArea, Recording, TargetVoice } from "../types";
import { useAnnotations } from "../annotations/AnnotationsProvider";
import { InsightCard } from "../annotations/lib";
import { RichText } from "../components/RichText";
import { buildReport } from "./engine";
import { Bot, KeyRound, Settings2, Terminal } from "lucide-react";
import * as api from "../api";

// Claude's take — the original Voice Garden workflow (an AI reading the
// numbers and writing an insight), in-app and optional, shown next to the
// built-in rules coach so the two can be compared. Claude never sees the
// built-in coach's answer, so the two reads are independent.

const AREA_WORDS: Record<CoachArea, string> = {
  pitch: "pitch",
  resonance: "resonance",
  weight: "weight",
  register: "register & phrase endings",
  melody: "melody",
  clarity: "clarity",
  steadiness: "steadiness",
  loudness: "loudness",
};
const TONE: Record<string, { label: string; cls: string }> = {
  win: { label: "win", cls: "win" },
  focus: { label: "focus", cls: "focus" },
  note: { label: "note", cls: "note" },
};
const NOTE_LABEL = { pitch: "Pitch", resonance: "Resonance", register: "Register", weight: "Weight" } as const;

/** Small switch shown in the Coaching heading. */
export function ClaudeToggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="cl-toggle" title="Show an analysis written by Claude next to the built-in coach">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="cl-switch" aria-hidden />
      compare with Claude
    </label>
  );
}

export function ClaudeSetup({
  status,
  onStatus,
  onClose,
}: {
  status: api.ClaudeStatus;
  onStatus: (s: api.ClaudeStatus) => void;
  onClose?: () => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cli = status.cli;

  const saveKey = (k: string | null) => {
    setBusy(true);
    setErr(null);
    api
      .claudeSetKey(k)
      .then((s) => {
        onStatus(s);
        setKey("");
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  const setOpt = (patch: Partial<api.ClaudeStatus>) => {
    const body: Record<string, unknown> = {};
    if (patch.auto !== undefined) body.claude_auto = patch.auto;
    if (patch.api_model !== undefined) body.claude_api_model = patch.api_model;
    if (patch.cli_model !== undefined) body.claude_cli_model = patch.cli_model;
    api
      .putSettings(body)
      .then(() => api.claudeStatus())
      .then(onStatus)
      .catch(() => {});
  };

  return (
    <div className="cl-setup">
      <div className="cl-setup-h">
        <b>How the app reaches Claude</b>
        {onClose && (
          <button className="chip-btn" onClick={onClose}>
            done
          </button>
        )}
      </div>
      <div className="cl-route">
        <div className={`cl-route-row${status.route === "api" ? " on" : ""}`}>
          <span className="cl-route-name">
            <KeyRound size={15} aria-hidden className="inline-icon" /> API key
          </span>
          {status.key ? (
            <span>
              saved <code>{status.key}</code>
              {status.key_from_env ? " (from ANTHROPIC_API_KEY)" : ""}
              {!status.key_from_env && (
                <button className="chip-btn" onClick={() => saveKey(null)} disabled={busy}>
                  remove
                </button>
              )}
            </span>
          ) : (
            <span className="cl-key">
              <input
                type="password"
                placeholder="sk-ant-…"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                aria-label="Anthropic API key"
                autoComplete="off"
              />
              <button className="ntm-go sm" disabled={!key.trim() || busy} onClick={() => saveKey(key.trim())}>
                Save key
              </button>
            </span>
          )}
        </div>
        <p className="cl-fine">
          From the Claude Console (console.anthropic.com), billed per analysis to that account. Kept only on this
          computer and never put in exports or backups.
        </p>
        <div className={`cl-route-row${status.route === "claude-code" ? " on" : ""}`}>
          <span className="cl-route-name">
            <Terminal size={15} aria-hidden className="inline-icon" /> Claude Code
          </span>
          <span>
            {cli ? (
              <>
                found {cli.version ? <code>{cli.version}</code> : null}
                {cli.logged_in === false ? " · not signed in (run “claude” once in a terminal)" : cli.logged_in ? " · signed in" : ""}
              </>
            ) : (
              "not found on this computer"
            )}
            <button className="chip-btn" onClick={() => api.claudeStatus(true).then(onStatus)}>
              check again
            </button>
          </span>
        </div>
        <p className="cl-fine">
          Uses your Claude Code sign-in and plan, in the background with every tool turned off. Used when there's no
          API key.
        </p>
      </div>
      <div className="cl-opts">
        <label>
          <input type="checkbox" checked={status.auto} onChange={(e) => setOpt({ auto: e.target.checked })} /> analyze
          new takes automatically
        </label>
        {status.route === "api" && (
          <label>
            model{" "}
            <select value={status.api_model} onChange={(e) => setOpt({ api_model: e.target.value })}>
              {Object.entries(status.api_models).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        {status.route === "claude-code" && (
          <label>
            model{" "}
            <select value={status.cli_model} onChange={(e) => setOpt({ cli_model: e.target.value })}>
              {Object.entries(status.cli_models).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="cl-fine">
        Claude receives this take's numbers (pitch, resonance, weight, register and phrase data), its label and note,
        your earlier takes' numbers and your active targets. Never the audio.
      </p>
      {err && <p className="ntm-err">{err}</p>}
    </div>
  );
}

export function ClaudePanel({
  history,
  targets,
  status,
  onStatus,
  onAnalyzed,
}: {
  history: Recording[];
  targets: TargetVoice[];
  status: api.ClaudeStatus;
  onStatus: (s: api.ClaudeStatus) => void;
  /** reload recordings after an analysis is added or removed */
  onAnalyzed: () => Promise<unknown> | void;
}) {
  const { recording, detail } = useAnnotations();
  const [setupOpen, setSetupOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const started = useRef(0);
  const [elapsed, setElapsed] = useState(0);
  const ca = recording.claude;
  const autoBusy = status.busy.includes(recording.id);
  const serverErr = status.errors[String(recording.id)];

  useEffect(() => {
    setErr(null);
    setSetupOpen(false);
  }, [recording.id]);

  // an automatic analysis is running on the server: poll until it lands
  useEffect(() => {
    if (!autoBusy || running) return;
    const t = window.setInterval(() => {
      api.claudeStatus().then((s) => {
        onStatus(s);
        if (!s.busy.includes(recording.id)) onAnalyzed();
      });
    }, 3000);
    return () => window.clearInterval(t);
  }, [autoBusy, running, recording.id, onStatus, onAnalyzed]);

  useEffect(() => {
    if (!running && !autoBusy) return;
    started.current = performance.now();
    const t = window.setInterval(() => setElapsed((performance.now() - started.current) / 1000), 500);
    return () => window.clearInterval(t);
  }, [running, autoBusy]);

  const ask = () => {
    setRunning(true);
    setErr(null);
    setElapsed(0);
    api
      .claudeAnalyze(recording.id)
      .then(() => onAnalyzed())
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        setRunning(false);
        api.claudeStatus().then(onStatus).catch(() => {});
      });
  };
  const forget = () => api.claudeForget(recording.id).then(() => onAnalyzed());

  // the built-in coach's lead, to say whether the two reads agree
  const coachLead = useMemo(
    () => buildReport({ recording, detail, history, targets }).lead,
    [recording, detail, history, targets],
  );

  const showSetup = setupOpen || !status.route;
  const working = running || autoBusy;
  const r = ca?.result;

  return (
    <div className="cl-panel">
      <div className="cl-head">
        <h3>
          <Bot size={19} aria-hidden className="section-icon" /> Claude
        </h3>
        {ca && (
          <span className="cl-meta">
            {ca.model} · via {ca.via === "api" ? "API" : "Claude Code"} ·{" "}
            {new Date(ca.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          </span>
        )}
        {!showSetup && (
          <button className="chip-btn" onClick={() => setSetupOpen(true)}>
            <Settings2 size={13} aria-hidden className="inline-icon" /> settings
          </button>
        )}
      </div>

      {showSetup && <ClaudeSetup status={status} onStatus={onStatus} onClose={status.route ? () => setSetupOpen(false) : undefined} />}

      {status.route && !r && !working && (
        <div className="cl-ask">
          <p>Claude reads this take's numbers and writes its own take, separate from the coach above, so you can compare.</p>
          <button className="ntm-go" onClick={ask}>
            <Bot size={17} aria-hidden /> Ask Claude
          </button>
        </div>
      )}
      {working && (
        <div className="cl-working" role="status">
          <span className="cl-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          Claude is reading your numbers… {elapsed >= 1 && <span>{Math.floor(elapsed)} s</span>}
          <span className="cl-fine"> (usually 15–60 seconds)</span>
        </div>
      )}
      {(err || (!working && serverErr && !r)) && <p className="ntm-err">{err || serverErr}</p>}

      {r && !working && (
        <div className="cl-result">
          {coachLead && r.lead && (
            <div className={`cl-agree${coachLead.area === r.lead.area ? " same" : ""}`}>
              {coachLead.area === r.lead.area ? (
                <>
                  <b>They agree:</b> both point at your <b>{AREA_WORDS[r.lead.area]}</b> first.
                </>
              ) : (
                <>
                  <b>Different reads:</b> the coach leads with <b>{AREA_WORDS[coachLead.area as CoachArea] ?? coachLead.area}</b>,
                  Claude with <b>{AREA_WORDS[r.lead.area]}</b>.
                </>
              )}
            </div>
          )}
          <InsightCard title={r.headline} subtitle={r.lead ? `leads with ${AREA_WORDS[r.lead.area]}` : undefined}>
            <p>{r.summary}</p>
            {r.lead && (
              <div className="cl-lead">
                <b>
                  <RichText>{r.lead.title}</RichText>
                </b>
                <p>
                  <RichText>{r.lead.detail}</RichText>
                </p>
                {r.lead.why && (
                  <p className="cl-why">
                    <RichText>{r.lead.why}</RichText>
                  </p>
                )}
              </div>
            )}
          </InsightCard>

          {r.findings.length > 0 && (
            <div className="cl-findings">
              {r.findings.map((f, i) => (
                <div key={i} className={`cl-finding ${TONE[f.tone]?.cls ?? "note"}`}>
                  <span className="cl-tone">{TONE[f.tone]?.label ?? f.tone}</span>
                  <b>
                    <RichText>{f.title}</RichText>
                  </b>
                  <p>
                    <RichText>{f.detail}</RichText>
                  </p>
                </div>
              ))}
            </div>
          )}

          {r.drill && (
            <div className="drill cl-drill">
              <b>
                <RichText>{r.drill.name}</RichText>
              </b>
              <ol>
                {r.drill.steps.map((s, i) => (
                  <li key={i}>
                    <RichText>{s}</RichText>
                  </li>
                ))}
              </ol>
              {r.drill.target && (
                <p className="cl-target">
                  <b>aim for:</b> <RichText>{r.drill.target}</RichText>
                </p>
              )}
            </div>
          )}

          {r.progress && (
            <p className="cl-progress">
              <b>Since earlier takes:</b> <RichText>{r.progress}</RichText>
            </p>
          )}

          {Object.keys(r.notes).length > 0 && (
            <div className="cl-notes">
              {(Object.keys(NOTE_LABEL) as (keyof typeof NOTE_LABEL)[])
                .filter((k) => r.notes[k])
                .map((k) => (
                  <div key={k}>
                    <span>{NOTE_LABEL[k]}</span>
                    <RichText>{r.notes[k]}</RichText>
                  </div>
                ))}
            </div>
          )}

          {r.encouragement && (
            <p className="cl-cheer">
              <RichText>{r.encouragement}</RichText>
            </p>
          )}
          <div className="cl-foot">
            <span className="cl-fine">
              Claude reads the same numbers you see. It can't hear you, and it can be wrong.
            </span>
            {status.route && (
              <button className="chip-btn" onClick={ask}>
                ask again
              </button>
            )}
            <button className="chip-btn" onClick={forget}>
              remove
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
