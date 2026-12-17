import { Maximize2 } from "lucide-react";
import type { ReactNode } from "react";
import { type Zone, zoneOf, fmt } from "../zones";
import { ZoneBar } from "./ZoneBar";
import type { MetricKey } from "../metrics";
import { Help } from "./Help";

interface Props {
  title: string;
  value: number | null | undefined;
  unit?: string;
  zones?: Zone[];
  lo?: number;
  hi?: number;
  /** one short factual line under the number */
  sub?: ReactNode;
  /** the explanation behind the “?” */
  help?: ReactNode;
  // when set (only on bar cards), the card is clickable and opens the
  // reference modal for this metric.
  metricKey?: MetricKey;
  onExpand?: (key: MetricKey, rect: DOMRect) => void;
}

export function StatCard({ title, value, unit = "", zones, lo, hi, sub, help, metricKey, onExpand }: Props) {
  const z = zones ? zoneOf(zones, value) : null;
  const clickable = !!(metricKey && onExpand);
  const open = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!clickable) return;
    if ((e.target as HTMLElement).closest(".help")) return;
    onExpand!(metricKey!, e.currentTarget.getBoundingClientRect());
  };
  return (
    <div
      className={`stat has-help${clickable ? " is-clickable" : ""}`}
      onClick={open}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={
        clickable
          ? (e) => {
              if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                e.preventDefault();
                onExpand!(metricKey!, e.currentTarget.getBoundingClientRect());
              }
            }
          : undefined
      }
      aria-label={clickable ? `${title}: compare with other voices` : undefined}
    >
      {help && <Help>{help}</Help>}
      <div className="label">
        <span>{title}</span>
        {z && (
          <span className="pill" style={{ background: z.color, color: "#5a4566" }}>
            {z.name}
          </span>
        )}
      </div>
      <div className="value">
        {fmt(value)}
        <small> {unit}</small>
      </div>
      {zones && lo !== undefined && hi !== undefined && <ZoneBar zones={zones} value={value} lo={lo} hi={hi} />}
      {sub && <div className="sub">{sub}</div>}
      {clickable && (
        <span className="stat-tap">
          <Maximize2 size={12} aria-hidden /> compare
        </span>
      )}
    </div>
  );
}
