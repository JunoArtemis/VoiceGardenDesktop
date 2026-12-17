// Central registry for the bar-backed stat cards. Each entry knows everything
// the click-to-expand reference modal needs: how to pull this metric's value
// from one of Rachel's takes and from a web reference voice, plus the zone
// colors / scale it shares with the on-card ZoneBar.
import type { Recording, ReferenceVoice } from "./types";
import {
  type Zone,
  PITCH_ZONES,
  LOUD_ZONES,
  SD_ZONES,
  HNR_ZONES,
  JITTER_ZONES,
  WEIGHT_ZONES,
  F2_ZONES,
  F3_ZONES,
} from "./zones";

export type MetricKey =
  | "pitch"
  | "loudness"
  | "sd"
  | "hnr"
  | "jitter"
  | "weight"
  | "f2"
  | "f3"
  | "ending";

export interface MetricDef {
  key: MetricKey;
  title: string;
  unit: string;
  zones: Zone[];
  lo: number;
  hi: number;
  // value for one of Rachel's takes
  take: (r: Recording) => number | null | undefined;
  // value for a web reference voice (null if that metric isn't measured)
  ref: (v: ReferenceVoice) => number | null | undefined;
  // whether reference (real men's/women's) ticks are meaningful here.
  // gendered metrics (pitch, weight) → show refs; skill/non-gendered → her only.
  showRefs: boolean;
  // one-line framing shown in the modal header
  blurb: string;
}

export const METRICS: Record<MetricKey, MetricDef> = {
  pitch: {
    key: "pitch",
    title: "Pitch (avg)",
    unit: "Hz",
    zones: PITCH_ZONES,
    lo: 100,
    hi: 260,
    take: (r) => r.pitch.mean_hz,
    ref: (v) => v.pitch.mean_hz,
    showRefs: true,
    blurb: "you vs real women's and men's voices · 165 Hz+ reads feminine",
  },
  loudness: {
    key: "loudness",
    title: "Loudness",
    unit: "dB",
    zones: LOUD_ZONES,
    lo: 45,
    hi: 78,
    take: (r) => r.intensity.mean_db,
    ref: (v) => v.intensity.mean_db,
    showRefs: false,
    blurb: "louder = more present · not a gender thing",
  },
  sd: {
    key: "sd",
    title: "Pitch variability",
    unit: "Hz",
    zones: SD_ZONES,
    lo: 0,
    hi: 60,
    take: (r) => r.pitch.sd_hz,
    ref: (v) => v.pitch.sd_hz,
    showRefs: false,
    blurb: "how much your pitch moves · ~20–40 Hz is lively",
  },
  hnr: {
    key: "hnr",
    title: "Clarity (HNR)",
    unit: "dB",
    zones: HNR_ZONES,
    lo: 0,
    hi: 30,
    take: (r) => r.voice_quality.hnr_db,
    ref: (v) => v.voice_quality.hnr_db,
    showRefs: false,
    blurb: "higher = clearer · a skill thing, not a gender thing",
  },
  jitter: {
    key: "jitter",
    title: "Steadiness (jitter)",
    unit: "%",
    zones: JITTER_ZONES,
    lo: 0,
    hi: 3,
    take: (r) => r.voice_quality.jitter_pct,
    ref: (v) => v.voice_quality.jitter_pct,
    showRefs: false,
    blurb: "lower = steadier · a skill thing, not a gender thing",
  },
  weight: {
    key: "weight",
    title: "Weight",
    unit: "dB",
    zones: WEIGHT_ZONES,
    lo: 0,
    hi: 20,
    take: (r) => r.weight?.h1a3c_db ?? null,
    ref: (v) => v.weight.h1a3c_db,
    showRefs: true,
    blurb: "lower = lighter · people overlap a lot, so watch your own trend",
  },
  f2: {
    key: "f2",
    title: "Resonance (F2)",
    unit: "Hz",
    zones: F2_ZONES,
    lo: 1100,
    hi: 2000,
    take: (r) => r.formants.f2_hz,
    ref: (v) => v.formants?.f2_hz,
    showRefs: true,
    blurb: "main brightness cue · higher = brighter (reads feminine)",
  },
  f3: {
    key: "f3",
    title: "Resonance (F3)",
    unit: "Hz",
    zones: F3_ZONES,
    lo: 2100,
    hi: 3400,
    take: (r) => r.formants.f3_hz,
    ref: (v) => v.formants?.f3_hz,
    showRefs: true,
    blurb: "backs up brightness · higher = brighter",
  },
  ending: {
    key: "ending",
    title: "Phrase-ending pitch",
    unit: "Hz",
    zones: PITCH_ZONES,
    lo: 80,
    hi: 280,
    take: (r) => r.register?.ending_hz,
    ref: (v) => v.register?.ending_hz,
    showRefs: true,
    blurb: "where your phrases land vs real women's and men's voices",
  },
};
