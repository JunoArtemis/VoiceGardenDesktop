import {
  Award,
  BellRing,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Ear,
  Flame,
  HeartPulse,
  Minus,
  Plus,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../api";
import { desktop, type MonitorInfo } from "../desktop";
import { isNative } from "../local/native";
import { Help, SectionTitle } from "../components/Help";
import { makeBaseline } from "../live/shared";
import type { Goal, GoalMetric, LogEntry, Recording, ReferenceVoice, Settings, TargetVoice } from "../types";
import { CheckIn, RoutineRunner, saveCheckin } from "./RoutineRunner";
import { dailyRoutine, routineMinutes, SHORT_ROUTINES, type Routine } from "./routines";
import {
  addDays,
  buildActivity,
  goalProgress,
  METRICS,
  metricNow,
  milestones,
  needsRest,
  practiced,
  streak,
  weeklySeries,
  type Activity,
  type DayInfo,
  type Series,
} from "./stats";

const DOW = ["M", "T", "W", "T", "F", "S", "S"];
const fmtMin = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`);

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Up late" : h < 12 ? "Morning" : h < 18 ? "Hi" : "Evening";
}

// ------------------------------------------------------------------ data ---
export function useActivity(apiOk: boolean, takes: Recording[], version = 0) {
  const [log, setLog] = useState<LogEntry[]>([]);
  const [extra, setExtra] = useState<Parameters<typeof buildActivity>[2]>([]);
  const [scored, setScored] = useState<Parameters<typeof buildActivity>[3]>([]);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((x) => x + 1), []);
  useEffect(() => {
    if (!apiOk) return;
    let alive = true;
    Promise.all([
      api.listLog().catch(() => []),
      api.listDrills().catch(() => []),
      api.listAttempts().catch(() => []),
      api.listAnswers().catch(() => []),
    ]).then(([l, d, m, c]) => {
      if (!alive) return;
      setLog(l);
      setScored(d);
      setExtra([
        { label: "Intonation", kind: "drill", items: d, perItemS: 20 },
        { label: "Mimic", kind: "mimic", items: m, perItemS: 20 },
        { label: "Talk", kind: "talk", items: c, perItemS: 30 },
      ]);
    });
    return () => {
      alive = false;
    };
  }, [apiOk, tick, version]);
  const activity = useMemo(() => buildActivity(log, takes, extra, scored), [log, takes, extra, scored]);
  return { activity, reload };
}

// ------------------------------------------------------------- sections ---
function Hero({
  activity,
  onStart,
  onCheckedIn,
  apiOk,
}: {
  activity: Activity;
  onStart: (r: Routine) => void;
  onCheckedIn: () => void;
  apiOk: boolean;
}) {
  const t = api.today();
  const d = activity.days.get(t);
  const dailyStreak = streak(activity.days, (x) => !!x?.daily);
  const anyStreak = streak(activity.days, practiced);
  const [checking, setChecking] = useState(false);
  const rest = needsRest(activity);
  const daily = dailyRoutine();
  const checkedIn = (d?.feel.length ?? 0) > 0;
  return (
    <div className="td-hero">
      <div className="td-hero-main">
        <h2>{greeting()}.</h2>
        {d?.daily ? (
          <p className="td-status ok">
            <Check size={17} aria-hidden /> Daily's done. {d.min >= 1 && <>{fmtMin(d.min)} of practice today.</>}
          </p>
        ) : (
          <p className="td-status">
            {dailyStreak.now > 0
              ? `Daily's not done yet. Keep your ${dailyStreak.now}-day streak going?`
              : anyStreak.now > 1
                ? `You've practiced ${anyStreak.now} days in a row. Daily's waiting.`
                : `Daily's not done yet. About ${routineMinutes(daily)} minutes.`}
          </p>
        )}
        {rest && (
          <p className="td-rest">
            <HeartPulse size={16} aria-hidden /> Your voice has felt strained or sick lately. A light day is fine: Warm-up and
            Cool-down only, or rest. Healing counts as practice.
          </p>
        )}
        <div className="lv-acts">
          {!d?.daily && (
            <button className="ntm-go" onClick={() => onStart(daily)}>
              <daily.Icon size={17} aria-hidden /> Start daily
            </button>
          )}
          {apiOk && !checking && (
            <button className="ntm-cancel dp-small" onClick={() => setChecking(true)}>
              <HeartPulse size={15} aria-hidden /> {checkedIn ? "Check in again" : "Check in"}
            </button>
          )}
        </div>
        {checking && (
          <div className="td-checkin">
            <CheckIn
              title="How's your voice?"
              compact
              onDone={(v) => {
                saveCheckin(v, "Check-in")
                  .then(onCheckedIn)
                  .catch(() => {});
                setChecking(false);
              }}
            />
          </div>
        )}
      </div>
      <div className="td-streaks">
        <div className="td-streak">
          <Flame size={20} aria-hidden />
          <b>{dailyStreak.now}</b>
          <span>daily streak</span>
        </div>
        <div className="td-streak">
          <CalendarDays size={20} aria-hidden />
          <b>{anyStreak.now}</b>
          <span>days practicing</span>
        </div>
        <div className="td-streak soft">
          <Award size={20} aria-hidden />
          <b>{dailyStreak.best}</b>
          <span>best streak</span>
        </div>
      </div>
    </div>
  );
}

function Routines({ activity, onStart }: { activity: Activity; onStart: (r: Routine) => void }) {
  const d = activity.days.get(api.today());
  const daily = dailyRoutine();
  return (
    <section className="td-section has-help">
      <SectionTitle icon={daily.Icon} title="Routines" help="The daily is a full warm-up, practice and check-in, and its drills change from day to day. The short ones can be done as often as you like: before a call, on a break, after a long day." />
      <div className="td-routines">
        <button className={`td-routine daily${d?.daily ? " done" : ""}`} onClick={() => onStart(daily)}>
          <daily.Icon size={26} aria-hidden />
          <div>
            <b>Daily</b>
            <span>{daily.blurb}</span>
            <small>
              {daily.steps.length} steps · ~{routineMinutes(daily)} min{d?.daily ? " · done today" : ""}
            </small>
          </div>
          {d?.daily && <Check size={20} className="td-done-mark" aria-label="done today" />}
        </button>
        {SHORT_ROUTINES.map((r) => {
          const n = d?.routines[r.id] ?? 0;
          return (
            <button key={r.id} className="td-routine" onClick={() => onStart(r)}>
              <r.Icon size={20} aria-hidden />
              <div>
                <b>{r.name}</b>
                <span>{r.blurb}</span>
              </div>
              {n > 0 && <em className="td-count">×{n}</em>}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Calendar({ activity }: { activity: Activity }) {
  const t = api.today();
  const [ym, setYm] = useState(() => t.slice(0, 7));
  const [sel, setSel] = useState<string | null>(t);
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const lead = (first.getDay() + 6) % 7;
  const nDays = new Date(y, m, 0).getDate();
  const cells: (string | null)[] = [...Array(lead).fill(null)];
  for (let i = 1; i <= nDays; i++) cells.push(`${ym}-${String(i).padStart(2, "0")}`);
  while (cells.length % 7) cells.push(null);
  const shift = (k: number) => {
    const d = new Date(y, m - 1 + k, 1);
    setYm(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };
  const monthDays = cells.filter(Boolean).map((c) => activity.days.get(c!));
  const nPracticed = monthDays.filter(practiced).length;
  const nDaily = monthDays.filter((d) => d?.daily).length;
  const minutes = monthDays.reduce((a, d) => a + (d?.min ?? 0), 0);
  const level = (d: DayInfo | undefined) => (!practiced(d) ? 0 : d!.min < 5 ? 1 : d!.min < 15 ? 2 : 3);
  const sd = sel ? activity.days.get(sel) : undefined;
  const label = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });

  return (
    <section className="td-section has-help">
      <SectionTitle
        icon={CalendarDays}
        title="Calendar"
        help="Darker days = more practice. A ring means the daily was done. A small dot underneath means the everyday monitor heard you that day. Tap a day to see what you did."
      />
      <div className="td-cal-wrap">
        <div className="td-cal">
          <div className="td-cal-head">
            <button className="lv-icon-btn" onClick={() => shift(-1)} aria-label="Previous month">
              <ChevronLeft size={18} />
            </button>
            <b>{label}</b>
            <button className="lv-icon-btn" onClick={() => shift(1)} aria-label="Next month" disabled={ym >= t.slice(0, 7)}>
              <ChevronRight size={18} />
            </button>
          </div>
          <div className="td-cal-grid">
            {DOW.map((d, i) => (
              <span key={i} className="td-dow">
                {d}
              </span>
            ))}
            {cells.map((c, i) => {
              if (!c) return <span key={i} />;
              const d = activity.days.get(c);
              return (
                <button
                  key={i}
                  className={`td-day l${level(d)}${d?.daily ? " daily" : ""}${c === t ? " today" : ""}${c === sel ? " sel" : ""}${c > t ? " future" : ""}`}
                  onClick={() => setSel(c)}
                  disabled={c > t}
                  aria-label={`${c}${practiced(d) ? `, ${Math.round(d!.min)} minutes` : ""}${d?.daily ? ", daily done" : ""}`}
                >
                  {Number(c.slice(8))}
                  {d?.monitor && d.monitor.speak_s >= 60 && <i className="td-mon" />}
                </button>
              );
            })}
          </div>
          <p className="td-cal-sum">
            {nPracticed} days · {nDaily} dailies · {fmtMin(minutes)}
          </p>
        </div>
        <div className="td-day-detail">
          {sel && (
            <>
              <h3>{new Date(`${sel}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</h3>
              {!sd || (!practiced(sd) && !sd.monitor && !sd.feel.length) ? (
                <p className="td-muted">{sel === t ? "Nothing yet today." : "A rest day."}</p>
              ) : (
                <ul>
                  {sd.min >= 1 && (
                    <li>
                      <b>{fmtMin(sd.min)}</b> of practice
                    </li>
                  )}
                  {sd.items.map((it, k) => (
                    <li key={k}>
                      {it.label}
                      {it.min != null && it.min >= 1 ? <span className="td-muted"> · {fmtMin(it.min)}</span> : null}
                    </li>
                  ))}
                  {sd.feel.length > 0 && (
                    <li>
                      felt {["rough", "meh", "okay", "good", "great"][Math.round(sd.feel.reduce((a, b) => a + b, 0) / sd.feel.length) - 1]}
                      {sd.tags.length > 0 && <span className="td-muted"> · {[...new Set(sd.tags)].join(", ")}</span>}
                    </li>
                  )}
                  {sd.monitor && (
                    <li>
                      everyday: {fmtMin(sd.monitor.speak_s / 60)} of voice
                      {sd.monitor.median_hz ? ` · ~${sd.monitor.median_hz} Hz` : ""}
                      {sd.monitor.above_pct != null ? ` · ${sd.monitor.above_pct}% above floor` : ""}
                    </li>
                  )}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function Goals({ activity, apiOk, settings, onSettings }: { activity: Activity; apiOk: boolean; settings: Settings | null; onSettings: (s: Partial<Settings>) => void }) {
  const goals = settings?.goals ?? [];
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<Goal["kind"]>("days");
  const [metric, setMetric] = useState<GoalMetric>("pitch");
  const [target, setTarget] = useState<number>(5);
  const [text, setText] = useState("");
  const save = (g: Goal[]) => onSettings({ goals: g });

  useEffect(() => {
    if (kind === "days") setTarget(5);
    else if (kind === "minutes") setTarget(10);
    else if (kind === "metric") {
      const now = metricNow(activity.takes, metric);
      const M = METRICS[metric];
      const bump = metric === "pitch" ? 10 : metric === "f2" ? 60 : metric === "weight" ? -1 : metric === "endings" ? 10 : 0.5;
      setTarget(now != null ? Math.round((now + bump) / M.step) * M.step : metric === "pitch" ? 180 : metric === "f2" ? 1500 : metric === "weight" ? 8 : metric === "endings" ? 85 : 3);
    }
  }, [kind, metric, activity.takes]);

  function add() {
    const g: Goal = { id: Math.random().toString(36).slice(2, 10), kind, created: api.today() };
    if (kind === "free") {
      if (!text.trim()) return;
      g.text = text.trim().slice(0, 120);
    } else g.target = target;
    if (kind === "metric") {
      g.metric = metric;
      g.start = metricNow(activity.takes, metric);
    }
    save([...goals, g]);
    setAdding(false);
    setText("");
  }

  return (
    <section className="td-section has-help">
      <SectionTitle
        icon={Target}
        title="Goals"
        help="Habit goals (days a week, minutes a day) and voice goals measured from your last 3 takes. Voice goals show where you started so you can see the distance covered. Goals follow you to your other computers."
      />
      {goals.length === 0 && !adding && <p className="td-muted">No goals yet. A small habit goal is a good start, like 5 days a week.</p>}
      <ul className="td-goals">
        {goals.map((g) => {
          const p = goalProgress(g, activity);
          return (
            <li key={g.id} className={p.met ? "met" : ""}>
              {g.kind === "free" ? (
                <button
                  className={`td-tick${g.done ? " on" : ""}`}
                  aria-label={g.done ? "Mark not done" : "Mark done"}
                  onClick={() => save(goals.map((x) => (x.id === g.id ? { ...x, done: x.done ? null : api.today() } : x)))}
                >
                  {g.done && <Check size={14} />}
                </button>
              ) : (
                <span className={`td-goal-ico${p.met ? " met" : ""}`}>{p.met ? <Check size={14} /> : <Target size={14} />}</span>
              )}
              <div className="td-goal-body">
                <b>{p.label}</b>
                {p.now && <span>{p.now}</span>}
                {g.kind !== "free" && (
                  <div className="td-goal-bar">
                    <i style={{ width: `${p.pct}%` }} />
                  </div>
                )}
              </div>
              <button className="lv-icon-btn" aria-label="Remove goal" onClick={() => save(goals.filter((x) => x.id !== g.id))}>
                <Trash2 size={15} />
              </button>
            </li>
          );
        })}
      </ul>
      {apiOk && !adding && (
        <button className="ntm-cancel dp-small" onClick={() => setAdding(true)}>
          <Plus size={15} aria-hidden /> Add a goal
        </button>
      )}
      {adding && (
        <div className="td-goal-form">
          <select value={kind} onChange={(e) => setKind(e.target.value as Goal["kind"])} aria-label="Goal type">
            <option value="days">Days a week</option>
            <option value="minutes">Minutes a day</option>
            <option value="metric">Voice number</option>
            <option value="free">My own</option>
          </select>
          {kind === "metric" && (
            <select value={metric} onChange={(e) => setMetric(e.target.value as GoalMetric)} aria-label="Which number">
              {(Object.keys(METRICS) as GoalMetric[]).map((k) => (
                <option key={k} value={k}>
                  {METRICS[k].label}
                </option>
              ))}
            </select>
          )}
          {kind === "free" ? (
            <input value={text} maxLength={120} placeholder="e.g. order coffee in my voice" onChange={(e) => setText(e.target.value)} aria-label="Your goal" />
          ) : (
            <span className="td-stepper">
              <button className="lv-icon-btn" aria-label="Less" onClick={() => setTarget((v) => Math.round((v - (kind === "metric" ? METRICS[metric].step : 1)) * 10) / 10)}>
                <Minus size={14} />
              </button>
              <b>
                {kind === "metric" && METRICS[metric].better === "up" ? "≥ " : kind === "metric" ? "≤ " : ""}
                {target} {kind === "days" ? "days" : kind === "minutes" ? "min" : METRICS[metric].unit}
              </b>
              <button className="lv-icon-btn" aria-label="More" onClick={() => setTarget((v) => Math.round((v + (kind === "metric" ? METRICS[metric].step : 1)) * 10) / 10)}>
                <Plus size={14} />
              </button>
            </span>
          )}
          <button className="ntm-go dp-small" onClick={add}>
            <Check size={15} aria-hidden /> Add
          </button>
          <button className="ntm-cancel dp-small" onClick={() => setAdding(false)}>
            Cancel
          </button>
          {kind === "metric" && <p className="td-muted td-full">Measured from {METRICS[metric].help}.</p>}
        </div>
      )}
    </section>
  );
}

function Spark({ s }: { s: Series }) {
  const vals = s.weeks.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v != null);
  const W = 120;
  const H = 34;
  if (vals.length < 2) return <svg className="td-spark" viewBox={`0 0 ${W} ${H}`} aria-hidden />;
  const lo = Math.min(...vals.map((p) => p.v));
  const hi = Math.max(...vals.map((p) => p.v));
  const x = (i: number) => 4 + (i / (s.weeks.length - 1)) * (W - 8);
  const y = (v: number) => H - 5 - ((v - lo) / (hi - lo || 1)) * (H - 10);
  const d = vals.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const last = vals[vals.length - 1];
  return (
    <svg className="td-spark" viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <path d={d} fill="none" stroke="#e2589d" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {vals.map((p) => (
        <circle key={p.i} cx={x(p.i)} cy={y(p.v)} r={p === last ? 3.2 : 1.8} fill={p === last ? "#e2589d" : "#f3a9cb"} />
      ))}
    </svg>
  );
}

function Changes({ activity, floor }: { activity: Activity; floor: number }) {
  const series = useMemo(() => weeklySeries(activity, floor), [activity, floor]);
  const shown = series.filter((s) => s.weeks.filter((v) => v != null && v !== 0).length >= 1);
  return (
    <section className="td-section has-help">
      <SectionTitle
        icon={TrendingUp}
        title="Changes"
        help="Week by week, the last 8 weeks (this week on the right, still filling up). The arrow compares this week with the last week that had data. Green means it moved the way you want; voice numbers come from your takes, so they only update when you record."
      />
      {shown.length === 0 && <p className="td-muted">Practice for a week or two and the trends show up here.</p>}
      <div className="td-changes">
        {shown.map((s) => {
          const ws = s.weeks;
          const cur = ws[ws.length - 1];
          let prev: number | null = null;
          for (let i = ws.length - 2; i >= 0; i--)
            if (ws[i] != null) {
              prev = ws[i];
              break;
            }
          // practice minutes and days are still adding up this week, so no arrow for those
          const delta = cur != null && prev != null && s.key !== "min" && s.key !== "days" ? cur - prev : null;
          const good = delta == null || s.better == null || delta === 0 ? null : (delta > 0) === (s.better === "up");
          const fmt = (v: number) => (s.digits ? v.toFixed(s.digits) : String(Math.round(v)));
          return (
            <div key={s.key} className="td-change has-help">
              <Help>{s.help}</Help>
              <span className="td-change-label">{s.label}</span>
              <div className="td-change-val">
                <b>{cur != null ? fmt(cur) : "—"}</b> <span>{s.unit}</span>
                {delta != null && delta !== 0 && (
                  <em className={good == null ? "" : good ? "good" : "bad"}>
                    {delta > 0 ? <TrendingUp size={14} aria-hidden /> : <TrendingDown size={14} aria-hidden />}
                    {delta > 0 ? "+" : ""}
                    {fmt(delta)}
                  </em>
                )}
              </div>
              <Spark s={s} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Milestones({ activity }: { activity: Activity }) {
  const best = streak(activity.days, (x) => !!x?.daily).best;
  const ms = milestones(activity, best);
  return (
    <section className="td-section">
      <SectionTitle icon={Award} title="Milestones" />
      <div className="td-badges">
        {ms.map((m) => (
          <span key={m.label} className={`td-badge${m.got ? " got" : ""}`}>
            <Award size={15} aria-hidden /> {m.label}
          </span>
        ))}
      </div>
    </section>
  );
}

function Nudges({ settings, onSettings, apiOk }: { settings: Settings | null; onSettings: (s: Partial<Settings>) => void; apiOk: boolean }) {
  const bridge = desktop();
  const phone = isNative();
  const [mon, setMon] = useState<MonitorInfo | null>(null);
  useEffect(() => {
    if (!bridge?.monitor) return;
    bridge.monitor.get().then(setMon).catch(() => {});
    return bridge.monitor.onChange(setMon);
  }, [bridge]);
  const s = mon?.state;
  return (
    <section className="td-section has-help">
      <SectionTitle
        icon={BellRing}
        title="Reminders"
        help="A daily reminder at a time you pick (a system notification, only if the daily isn't done yet). And the everyday monitor: it listens in the background while Voice Garden is running, keeps only numbers (nothing is recorded or saved as audio), and can nudge you when your pitch has sat under your floor for a while. It hears everything near the mic, so other voices nearby count too. A headset mic works best. Reminder and monitor settings are per computer."
      />
      <div className="td-nudges">
        <label className="td-row">
          <span>Daily reminder</span>
          <input
            type="time"
            value={settings?.reminder_time ?? ""}
            disabled={!apiOk || !(bridge || phone)}
            onChange={(e) => onSettings({ reminder_time: e.target.value })}
            aria-label="Daily reminder time"
          />
          {settings?.reminder_time && (
            <button className="rt-skip" onClick={() => onSettings({ reminder_time: "" })}>
              off
            </button>
          )}
        </label>
        {!bridge && !phone && <p className="td-muted">Reminders and the monitor need the desktop or Android app.</p>}
        {phone && <p className="td-muted">The everyday monitor comes to the phone in a later version.</p>}
        {bridge?.monitor && (
          <>
            <label className="td-row td-switch">
              <span>
                <Ear size={16} aria-hidden /> Everyday monitor
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={!!mon?.enabled}
                onChange={(e) => bridge.monitor!.setEnabled(e.target.checked).then((m) => m && setMon(m))}
              />
            </label>
            {mon?.enabled && (
              <>
                <p className="td-mon-now">
                  {s && s.speak_s > 0 ? (
                    <>
                      Today: <b>{fmtMin(s.speak_s / 60)}</b> of voice
                      {s.median_hz ? (
                        <>
                          {" "}
                          · ~<b>{s.median_hz} Hz</b>
                        </>
                      ) : null}
                      {s.above_pct != null ? (
                        <>
                          {" "}
                          · <b>{s.above_pct}%</b> above your floor
                        </>
                      ) : null}
                      {s.nudges ? ` · ${s.nudges} nudge${s.nudges > 1 ? "s" : ""}` : ""}
                    </>
                  ) : (
                    "Listening. Nothing heard yet today."
                  )}
                </p>
                <label className="td-row td-switch">
                  <span>Nudge me when I drop under my floor</span>
                  <input type="checkbox" role="switch" checked={settings?.monitor_nudges !== false} onChange={(e) => onSettings({ monitor_nudges: e.target.checked })} />
                </label>
                {settings?.monitor_nudges !== false && (
                  <label className="td-row">
                    <span>…after this many minutes of mostly-low talking</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={settings?.monitor_nudge_minutes ?? 2}
                      onChange={(e) => onSettings({ monitor_nudge_minutes: Math.max(1, Math.min(30, Number(e.target.value) || 2)) })}
                      aria-label="Minutes before a nudge"
                    />
                  </label>
                )}
                <label className="td-row td-switch">
                  <span>Start at login (in the menu bar / tray)</span>
                  <input type="checkbox" role="switch" checked={!!mon.openAtLogin} onChange={(e) => bridge.monitor!.setOpenAtLogin(e.target.checked).then((m) => m && setMon(m))} />
                </label>
                <p className="td-muted">
                  While it's on, closing the window keeps Voice Garden running in the {navigator.platform.startsWith("Mac") ? "menu bar" : "tray"}. Turn it off there or here.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ tab ---
export function TodayTab({
  apiOk,
  takes,
  references,
  targets,
  floor,
  version,
}: {
  apiOk: boolean;
  takes: Recording[];
  references: ReferenceVoice[];
  targets: TargetVoice[];
  floor: number;
  version: number;
}) {
  const { activity, reload } = useActivity(apiOk, takes, version);
  const [running, setRunning] = useState<Routine | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const base = useMemo(() => makeBaseline(takes, references, targets), [takes, references, targets]);

  useEffect(() => {
    if (apiOk) api.getSettings().then(setSettings).catch(() => {});
  }, [apiOk, version]);
  const updateSettings = (s: Partial<Settings>) => {
    setSettings((x) => (x ? { ...x, ...s } : x));
    api
      .putSettings(s)
      .then(setSettings)
      .catch(() => {});
  };

  if (!apiOk)
    return (
      <div className="tab-intro">
        <div>
          <h2 className="section-title">Today</h2>
          <p>Today needs the Voice Garden app (its local server keeps your practice log).</p>
        </div>
      </div>
    );

  if (running)
    return (
      <div className="td">
        <RoutineRunner
          routine={running}
          base={base}
          floor={floor}
          apiOk={apiOk}
          onClose={() => {
            setRunning(null);
            reload();
            window.scrollTo({ top: 0 });
          }}
        />
      </div>
    );

  const start = (r: Routine) => {
    setRunning(r);
    window.scrollTo({ top: 0 });
  };
  return (
    <div className="td">
      <Hero activity={activity} onStart={start} onCheckedIn={reload} apiOk={apiOk} />
      <Routines activity={activity} onStart={start} />
      <div className="td-two">
        <Calendar activity={activity} />
        <Goals activity={activity} apiOk={apiOk} settings={settings} onSettings={updateSettings} />
      </div>
      <Changes activity={activity} floor={floor} />
      <div className="td-two">
        <Milestones activity={activity} />
        <Nudges settings={settings} onSettings={updateSettings} apiOk={apiOk} />
      </div>
    </div>
  );
}

/** Slim banner for the other tabs: today's daily isn't done yet (dismissable for the day). */
export function DailyBanner({ apiOk, takes, onOpen }: { apiOk: boolean; takes: Recording[]; onOpen: () => void }) {
  const { activity } = useActivity(apiOk, takes);
  const t = api.today();
  const key = `vg-banner-${t}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const d = activity.days.get(t);
  const s = streak(activity.days, (x) => !!x?.daily);
  // only after midday, and only once there's some history (not on a brand-new install)
  if (!apiOk || hidden || d?.daily || new Date().getHours() < 12 || activity.days.size === 0) return null;
  const yday = activity.days.get(addDays(t, -1));
  return (
    <div className="td-banner">
      <Flame size={16} aria-hidden />
      <span>{s.now > 0 ? `Daily's not done yet. ${s.now}-day streak on the line.` : yday?.daily ? "Daily's not done yet today." : "A quick daily today?"}</span>
      <button className="ntm-go dp-small" onClick={onOpen}>
        Today
      </button>
      <button
        className="rt-skip"
        onClick={() => {
          setHidden(true);
          try {
            localStorage.setItem(key, "1");
          } catch {
            /* fine */
          }
        }}
      >
        not today
      </button>
    </div>
  );
}
