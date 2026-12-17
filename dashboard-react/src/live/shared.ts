import { useEffect, useRef } from "react";
import type { Recording, ReferenceVoice, TargetVoice } from "../types";

export interface VoicePoint {
  label: string;
  f0: number | null;
  f1: number | null;
  f2: number | null;
  w: number | null;
}

export interface Baseline {
  /** the person's usual speaking pitch (median of recent takes), the drills' center */
  centerHz: number;
  hasTakes: boolean;
  you: VoicePoint & { stSd: number | null };
  women: VoicePoint;
  men: VoicePoint;
  refs: { gender: "f" | "m"; f1: number | null; f2: number | null }[];
  targets: VoicePoint[];
}

const med = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number" && isFinite(x)).sort((a, b) => a - b);
  return v.length ? v[v.length >> 1] : null;
};
const avg = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number" && isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
type WithF1 = { formants: { f1_hz?: number | null; f2_hz: number | null } };

export function makeBaseline(takes: Recording[], references: ReferenceVoice[], targets: TargetVoice[]): Baseline {
  const recent = [...takes].sort((a, b) => (a.date + (a.created_at ?? "")).localeCompare(b.date + (b.created_at ?? ""))).slice(-8);
  const youF0 = med(recent.map((r) => r.pitch.median_hz ?? r.pitch.mean_hz));
  const group = (g: "f" | "m"): VoicePoint => {
    const rs = references.filter((r) => r.gender === g);
    return {
      label: g === "f" ? "women (references)" : "men (references)",
      f0: avg(rs.map((r) => r.pitch.mean_hz)),
      f1: avg(rs.map((r) => (r as unknown as WithF1).formants.f1_hz)),
      f2: avg(rs.map((r) => r.formants.f2_hz)),
      w: avg(rs.map((r) => r.weight.h1a3c_db)),
    };
  };
  return {
    centerHz: Math.round(youF0 ?? 190),
    hasTakes: recent.length > 0,
    you: {
      label: "your recent takes",
      f0: youF0,
      f1: med(recent.map((r) => r.formants.f1_hz)),
      f2: med(recent.map((r) => r.formants.f2_hz)),
      w: med(recent.map((r) => r.weight?.h1a3c_db)),
      // pitch movement in semitones, from each take's mean ± sd
      stSd: med(
        recent.map((r) =>
          r.pitch.sd_hz && r.pitch.mean_hz ? 12 * Math.log2((r.pitch.mean_hz + r.pitch.sd_hz) / r.pitch.mean_hz) : null,
        ),
      ),
    },
    women: group("f"),
    men: group("m"),
    refs: references.map((r) => ({
      gender: r.gender,
      f1: (r as unknown as WithF1).formants.f1_hz ?? null,
      f2: r.formants.f2_hz,
    })),
    targets: targets.map((t) => ({
      label: t.name,
      f0: t.pitch.median_hz ?? t.pitch.mean_hz,
      f1: t.formants.f1_hz,
      f2: t.formants.f2_hz,
      w: t.weight?.h1a3c_db ?? null,
    })),
  };
}

export const COLORS = {
  ink: "#6b5876",
  soft: "#9d8ba8",
  grid: "rgba(157,139,168,0.18)",
  women: "#f08fbf",
  men: "#7fa6c9",
  target: "#a88be8",
  you: "#5fbf95",
  live: "#e2589d",
  band: "rgba(255,182,213,0.25)",
  floor: "#e7a24a",
};

/** A canvas that redraws when the engine updates (and on resize), at device resolution. */
export function useLiveCanvas(
  draw: (g: CanvasRenderingContext2D, w: number, h: number) => void,
  subscribe: ((fn: () => void) => () => void) | null,
  deps: unknown[],
) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let raf = 0;
    const paint = () => {
      raf = 0;
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(10, Math.round(r.width));
      const h = Math.max(10, Math.round(r.height));
      if (c.width !== w * dpr || c.height !== h * dpr) {
        c.width = w * dpr;
        c.height = h * dpr;
      }
      const g = c.getContext("2d");
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      drawRef.current(g, w, h);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    schedule();
    const ro = new ResizeObserver(schedule);
    ro.observe(c);
    const unsub = subscribe ? subscribe(schedule) : () => {};
    // keep scrolling even between server answers
    const tick = subscribe ? window.setInterval(schedule, 100) : 0;
    return () => {
      ro.disconnect();
      unsub();
      window.clearInterval(tick);
      if (raf) cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscribe, ...deps]);
  return ref;
}

export function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

export const fmtHz = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v)} Hz`);
export const fmtDb = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(1)} dB`);
