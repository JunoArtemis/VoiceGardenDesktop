import { SOURCES, HEALTH_TIPS } from "../coach/drills";
import { Droplet } from "lucide-react";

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
        <h4>
          <Droplet size={16} aria-hidden className="inline-icon" /> Be kind to your voice
        </h4>
        <ul>
          {HEALTH_TIPS.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
          <li>
            Voice Garden is for practice, it's not a clinician. If something hurts, you stay hoarse, or you want real
            guidance, a speech therapist or voice teacher who works with trans clients is the best there is.
          </li>
        </ul>
      </div>
    </div>
  );
}
