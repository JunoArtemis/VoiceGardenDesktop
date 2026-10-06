import type { Recording, ReferenceVoice } from "../types";
import { MASC, FEM, BUTTER, PITCH_ZONES, zoneOf } from "../zones";

// 🌈 The phrase arc: typical pitch at the start, middle and end of your phrases,
// plus where they finally land (the last 150 ms), on the same pitch zones as the
// Pitch card. Every speaker's phrases fall a little toward the end — that's
// ordinary English — so what matters is WHERE they land, not THAT they fall.
// Pink dotted = the reference women's median, blue dotted = the reference men's.

type Arc = [number | null, number | null, number | null, number | null];

const arcOf = (r: { register?: Recording["register"] } | ReferenceVoice): Arc => {
  const g = r.register as Partial<NonNullable<Recording["register"]>> | undefined;
  return [g?.arc_onset_hz ?? null, g?.arc_mid_hz ?? null, g?.arc_end_hz ?? null, g?.ending_hz ?? null];
};

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const LABELS = ["start", "middle", "late", "landing"];

export function PhraseArc({
  recording,
  prev,
  references = [],
  floor,
}: {
  recording: Recording;
  prev?: Recording | null;
  references?: ReferenceVoice[];
  floor: number;
}) {
  const me = arcOf(recording);
  if (me.every((v) => v == null)) return null;
  const before = prev ? arcOf(prev) : null;
  const refLine = (g: "f" | "m"): Arc =>
    [0, 1, 2, 3].map((i) =>
      median(
        references
          .filter((r) => r.gender === g)
          .map((r) => arcOf(r)[i])
          .filter((v): v is number => v != null),
      ),
    ) as Arc;
  const women = refLine("f");
  const men = refLine("m");

  const W = 460;
  const H = 210;
  const P = { l: 44, r: 40, t: 14, b: 26 };
  // the men's line sits far below (~90 Hz); keep the scale on the useful range
  const vals = [...me, ...(before ?? []), ...women, floor].filter((v): v is number => v != null);
  const lo = Math.max(60, Math.min(...vals) * 0.9);
  const hi = Math.max(...vals) * 1.08;
  const y = (hz: number) => P.t + (1 - (Math.log(hz) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (H - P.t - P.b);
  const x = (i: number) => P.l + (i / 3) * (W - P.l - P.r);
  const path = (a: Arc) =>
    a
      .map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`))
      .filter(Boolean)
      .map((p, i) => `${i ? "L" : "M"}${p}`)
      .join("");
  // zone bands, clipped to the visible range
  const bands = [{ from: 0, to: PITCH_ZONES[0].from, color: MASC }, ...PITCH_ZONES, { from: 260, to: 1000, color: FEM }]
    .map((z) => ({ ...z, a: Math.max(lo, z.from), b: Math.min(hi, z.to) }))
    .filter((z) => z.b > z.a);
  const ticks = [80, 100, 120, 145, 165, 200, 250, 300].filter((h) => h > lo && h < hi);
  const landing = me[3];
  const zone = zoneOf(PITCH_ZONES, landing);

  return (
    <div className="arc-card">
      <svg viewBox={`0 0 ${W} ${H}`} className="arc-svg" role="img" aria-label="Phrase arc: pitch at the start, middle and end of phrases">
        {bands.map((z) => (
          <rect key={z.a} x={P.l} width={W - P.l - P.r} y={y(z.b)} height={y(z.a) - y(z.b)} fill={z.color} opacity={0.28} />
        ))}
        {ticks.map((h) => (
          <text key={h} x={P.l - 6} y={y(h) + 3} textAnchor="end" fontSize="10" fill="#9d8ba8">
            {h}
          </text>
        ))}
        <line x1={P.l} x2={W - P.r} y1={y(floor)} y2={y(floor)} stroke="#5e7fb8" strokeDasharray="5 4" strokeWidth="1.2" />
        <text x={W - P.r} y={y(floor) - 4} textAnchor="end" fontSize="10" fill="#5e7fb8">
          your floor {floor} Hz
        </text>
        {LABELS.map((l, i) => (
          <text key={l} x={x(i)} y={H - 7} textAnchor="middle" fontSize="11" fill="#9d8ba8">
            {l}
          </text>
        ))}
        {women[0] != null && (
          <path d={path(women)} fill="none" stroke="#e584b4" strokeWidth="1.6" strokeDasharray="2 4" strokeLinecap="round" />
        )}
        {men.every((v) => v != null && v > lo) && (
          <path d={path(men)} fill="none" stroke="#5e7fb8" strokeWidth="1.6" strokeDasharray="2 4" strokeLinecap="round" />
        )}
        {before && <path d={path(before)} fill="none" stroke="#b9a9c9" strokeWidth="2" strokeDasharray="6 5" />}
        <path d={path(me)} fill="none" stroke="#c75c93" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        {me.map((v, i) =>
          v == null ? null : (
            <g key={i}>
              <circle cx={x(i)} cy={y(v)} r={i === 3 ? 6.5 : 5} fill="#fff" stroke="#c75c93" strokeWidth="2.5" />
              <text x={x(i)} y={y(v) - 11} textAnchor="middle" fontSize="11" fontWeight="700" fill="#b06a96">
                {Math.round(v)}
              </text>
            </g>
          ),
        )}
      </svg>
      <div className="arc-legend">
        <span className="me">━ this take</span>
        {before && <span className="prev">╍ previous take</span>}
        {women[0] != null && <span className="w">┈ reference women</span>}
        {men[3] != null &&
          (men.every((v) => v != null && v > lo) ? (
            <span className="m">┈ reference men</span>
          ) : (
            <span className="m">reference men land ~{Math.round(men[3])} Hz (below the chart)</span>
          ))}
        {zone && (
          <span className="arc-zone">
            landing in the{" "}
            <b className="pill" style={{ background: zone.color === BUTTER ? BUTTER : zone.color }}>
              {zone.name}
            </b>{" "}
            zone
          </span>
        )}
      </div>
    </div>
  );
}
