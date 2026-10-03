import { SOURCES, HEALTH_TIPS } from "../coach/drills";

// Where the coach's drills come from, plus gentle practice-health reminders.
export function Resources() {
  return (
    <div className="resources">
      <div className="res-list">
        {Object.values(SOURCES).map((s) => (
          <a key={s.key} className="res-link" href={s.url} target="_blank" rel="noreferrer">
            <b>{s.name} ↗</b>
            <span>{s.blurb}</span>
          </a>
        ))}
      </div>
      <div className="res-health">
        <h4>💧 Practicing kindly</h4>
        <ul>
          {HEALTH_TIPS.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
          <li>
            Voice Garden is a practice companion, not a clinician. If you have pain, lasting
            hoarseness or want structured guidance, a speech-language pathologist or voice teacher
            who works with trans clients is the gold standard.
          </li>
        </ul>
      </div>
    </div>
  );
}
