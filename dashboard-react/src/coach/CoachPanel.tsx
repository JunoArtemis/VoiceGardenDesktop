import { ArrowDownRight, ArrowUpRight, CalendarCheck, Droplet, Eye, Flower2, Sprout, Target } from "lucide-react";
import { useMemo, useState } from "react";
import { byChrono, chronoKey, type Recording, type TargetVoice } from "../types";
import { useAnnotations } from "../annotations/AnnotationsProvider";
import { InsightCard, PhraseEndingStrip, StatCompare } from "../annotations/lib";
import { RichText } from "../components/RichText";
import { buildReport, leadSubtitle, type Finding, type TrendLine } from "./engine";
import { COACH_METRICS, round, show, showDelta } from "./coachMetrics";
import { DRILLS, SOURCES } from "./drills";

// Renders the rules engine's report for the active take. Lives inside
// <AnnotationsProvider> so it can use the take's heavy detail (phrases).
export function AutoCoach({
  history,
  targets,
}: {
  history: Recording[];
  targets: TargetVoice[];
}) {
  const { recording, detail } = useAnnotations();
  const report = useMemo(
    () => buildReport({ recording, detail, history, targets }),
    [recording, detail, history, targets],
  );
  const prev = useMemo(
    () =>
      [...history]
        .filter((h) => h.id !== recording.id && chronoKey(h) < chronoKey(recording))
        .sort(byChrono)
        .pop() ?? null,
    [history, recording.id],
  );
  const planMinutes = report.plan.reduce((s, p) => s + p.minutes, 0);
  const lead = report.lead;

  return (
    <div className="coach">
      <p className="coach-greet">
        <RichText>{report.greeting}</RichText>
      </p>
      <p className="coach-context">
        <RichText>{report.context}</RichText>
      </p>
      {report.goal && (
        <div className="coach-goal">
          <Target size={15} aria-hidden className="inline-icon" /> <RichText>{report.goal.text}</RichText>
        </div>
      )}

      {lead ? (
        <InsightCard
          title={lead.title}
          subtitle={`${leadSubtitle(recording.id)}${lead.goalMatch ? " · and it's what you're working on" : ""}`}
          badges={lead.badges}
        >
          {lead.body.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          {lead.area === "register" && detail && detail.phrases.length > 0 && (
            <>
              <p className="coach-vizcap">
                each dot is a phrase ending · pink held up · blue had a big drop
              </p>
              <PhraseEndingStrip detail={detail} />
            </>
          )}
          {prev && <AreaCompare finding={lead} r={recording} prev={prev} />}
          {lead.drills.slice(0, 2).map((id) => (
            <DrillBox key={id} id={id} />
          ))}
        </InsightCard>
      ) : (
        <InsightCard title="Nothing big stands out. Lovely take." subtitle="Keep doing what you're doing">
          <p>
            Everything the coach checks is in a good place. Keep recording the same passage to catch small slips, and
            add a target voice if you want to fine-tune.
          </p>
        </InsightCard>
      )}

      {report.next.length > 0 && (
        <>
          <h4 className="coach-h">Also</h4>
          <div className="coach-grid">
            {report.next.map((f) => (
              <MiniFinding key={f.id} f={f} />
            ))}
          </div>
        </>
      )}

      <div className="coach-two">
        {report.wins.length > 0 && (
          <div className="coach-box wins">
            <h4>
              <Flower2 size={16} aria-hidden className="inline-icon" /> Going well
            </h4>
            <ul>
              {report.wins.map((w, i) => (
                <li key={i}>
                  <RichText>{w.text}</RichText>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="coach-box plan">
          <h4>
            <CalendarCheck size={16} aria-hidden className="inline-icon" /> Before next take (~{planMinutes} min)
          </h4>
          <ol>
            {report.plan.map((p, i) => (
              <li key={i}>
                {p.title} <span className="coach-min">· {p.minutes} min</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      {report.sinceLast.length > 0 && <TrendChips lines={report.sinceLast} />}

      <p className="coach-health">
        <Droplet size={15} aria-hidden className="inline-icon" /> {report.healthTip}
      </p>
      <p className="coach-close">
        <RichText>{report.closing}</RichText>
      </p>
    </div>
  );
}

function AreaCompare({ finding, r, prev }: { finding: Finding; r: Recording; prev: Recording }) {
  const rows = COACH_METRICS.filter((m) => m.area === finding.area).flatMap((m) => {
    const a = m.get(r);
    const b = m.get(prev);
    if (a === null || a === undefined || b === null || b === undefined) return [];
    return [{
      label: m.label,
      a: round(a, m.decimals),
      b: round(b, m.decimals),
      unit: m.unit,
      better: m.better ?? undefined,
    }];
  });
  if (!rows.length) return null;
  return <StatCompare rows={rows} aTitle={`this take`} bTitle={`take #${prev.id}`} />;
}

export function DrillBox({ id, compact = false }: { id: string; compact?: boolean }) {
  const d = DRILLS[id];
  if (!d) return null;
  const src = SOURCES[d.source];
  return (
    <div className="drill">
      <b>
        <Target size={15} aria-hidden className="inline-icon" /> <RichText>{d.title}</RichText>
      </b>
      <span className="coach-min"> · ~{d.minutes} min</span>
      {!compact && <div className="drill-why">{d.why}</div>}
      <ol className="drill-steps">
        {d.steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
      <a className="drill-src" href={d.url ?? src.url} target="_blank" rel="noreferrer">
        more from {src.name} ↗
      </a>
    </div>
  );
}

function MiniFinding({ f }: { f: Finding }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`coach-mini ${f.kind}`}>
      <div className="coach-mini-h">
        {f.kind === "watch" ? <Eye size={15} aria-hidden className="inline-icon" /> : <Sprout size={15} aria-hidden className="inline-icon" />}{" "}
        {f.title}
      </div>
      {f.badges.length > 0 && (
        <div className="insight-badges">
          {f.badges.slice(0, 3).map((b, i) => (
            <span className="insight-badge" key={i}>
              {b}
            </span>
          ))}
        </div>
      )}
      <p>{f.body[0]}</p>
      {f.body.slice(1, 3).map((b, i) => (
        <p key={i} className="coach-mini-more">
          {b}
        </p>
      ))}
      {f.drills[0] && (
        <button className="coach-link" onClick={() => setOpen((o) => !o)}>
          {open ? "hide drill" : `try: ${DRILLS[f.drills[0]]?.title ?? "a drill"} →`}
        </button>
      )}
      {open && <DrillBox id={f.drills[0]} compact />}
    </div>
  );
}

function TrendChips({ lines }: { lines: TrendLine[] }) {
  const shown = lines.filter((l) => l.move !== "same" && l.metric.key !== "loudness");
  const steady = lines.filter((l) => l.move === "same").map((l) => l.metric.label);
  return (
    <div className="coach-trend">
      <h4 className="coach-h">Since last take</h4>
      <div className="coach-chips">
        {shown.map((l) => (
          <span key={l.metric.key} className={`tchip ${l.move}`} title={`${show(l.metric, l.from)} → ${show(l.metric, l.to)}`}>
            {l.move === "better" ? <ArrowUpRight size={13} aria-hidden /> : l.move === "worse" ? <ArrowDownRight size={13} aria-hidden /> : "↔"} {l.metric.label}{" "}
            <b>{showDelta(l.metric, l.to - l.from)}</b>
          </span>
        ))}
        {shown.length === 0 && <span className="tchip same">everything held steady</span>}
      </div>
      {steady.length > 0 && shown.length > 0 && (
        <p className="coach-steady">about the same: {steady.join(", ")}</p>
      )}
    </div>
  );
}
