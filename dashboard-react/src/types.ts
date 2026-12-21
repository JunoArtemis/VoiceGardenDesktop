// Typed data model matching recordings.json (source of truth).
export interface Pitch {
  mean_hz: number | null;
  median_hz: number | null;
  min_hz: number | null;
  max_hz: number | null;
  range_hz: number | null;
  sd_hz: number | null;
  /** cleaned extremes (min/max above are the 5th–95th percentile since analysis v2) */
  abs_min_hz?: number | null;
  abs_max_hz?: number | null;
  /** % of pitch frames dropped as noise (clicks, squeaks, octave errors) */
  ignored_pct?: number;
  range_method?: string;
}

export interface Formants {
  f1_hz: number | null;
  f2_hz: number | null;
  f3_hz: number | null;
  /** formant-tracker ceiling the headline values came from */
  ceiling_hz?: number;
  /** medians at each ceiling, for like-for-like comparisons between clips */
  by_ceiling?: Record<string, { f1_hz: number | null; f2_hz: number | null; f3_hz: number | null }>;
}

export interface VoiceQuality {
  hnr_db: number | null;
  jitter_pct: number | null;
  shimmer_pct: number | null;
}

export interface Intensity {
  mean_db: number | null;
  min_db: number | null;
  max_db: number | null;
}

// Vocal weight via corrected H1*–A3* (Iseli–Alwan source spectral tilt, the
// voice *source* spectrum measured independent of the vocal-tract filter).
export interface Weight {
  h1a3c_db: number | null; // corrected H1*–A3* (dB), voiced-gated. SMALLER = lighter/airier (fem); larger = heavier
  h1a3_db?: number | null; // uncorrected H1–A3 (dB), cheap secondary
  tilt_db_khz?: number | null; // legacy LTAS slope (dB/kHz)
}

// Headline register/phrasing numbers folded into each recording entry.
export interface Register {
  floor_hz: number;
  in_register_pct: number | null;
  semitones_sd: number | null; // raw pitch variation (inflated by crashes)
  in_register_semitones_sd: number | null; // true in-register melody
  onset_sub_pct: number | null; // % sub-register at phrase starts
  mid_sub_pct: number | null; // ...middles
  offset_sub_pct: number | null; // ...endings (usually worst)
  phrases_landed_pct: number | null; // % phrase endings that stayed in register
  n_phrases: number;
  /** register format version (2 = arc + creak-aware) */
  v?: number;
  /** the phrase arc: typical pitch at the start / middle / end of phrases (Hz) */
  arc_onset_hz?: number | null;
  arc_mid_hz?: number | null;
  arc_end_hz?: number | null;
  /** typical pitch over the last 150 ms of a phrase */
  ending_hz?: number | null;
  /** average fall from a phrase's own middle pitch to its ending (semitones) */
  ending_drop_st?: number | null;
  /** phrases whose ending briefly collapsed into a creaky trail-off (vocal fry) */
  creaky_endings?: number;
  /** register v3: how phrases ended, judged against each phrase's own middle */
  ending_kinds?: Record<EndingKind, number>;
  /** % of phrases that ended without a big drop or creak (register v3) */
  endings_ok_pct?: number | null;
}

export type EndingKind = "rise" | "level" | "soft" | "drop" | "creak";

export interface Recording {
  id: number;
  label: string;
  note: string;
  date: string;
  source_file: string;
  audio: string | null;
  /** untouched original file, kept when playback needed a transcoded copy */
  original?: string;
  created_at?: string;
  /** the reading passage used for this take (if picked in the app) */
  passage_id?: number;
  passage_name?: string;
  detail?: string; // path (relative to public/) to the heavy analysis JSON
  duration_s: number | null;
  pitch: Pitch;
  formants: Formants;
  voice_quality: VoiceQuality;
  intensity: Intensity;
  weight?: Weight;
  register?: Register;
  analysis_version?: number;
  analysis_note?: string;
  /** optional Claude analysis of this take (Settings → Compare with Claude) */
  claude?: ClaudeAnalysis;
}

export type CoachArea = "pitch" | "resonance" | "weight" | "register" | "melody" | "clarity" | "steadiness" | "loudness";

export interface ClaudeAnalysis {
  via: "api" | "claude-code";
  model: string;
  created_at: string;
  result: {
    headline: string;
    summary: string;
    lead: { area: CoachArea; title: string; detail: string; why: string } | null;
    findings: { tone: "win" | "focus" | "note"; area: CoachArea; title: string; detail: string }[];
    drill: { name: string; steps: string[]; target: string } | null;
    progress: string | null;
    notes: Partial<Record<"pitch" | "resonance" | "register" | "weight", string>>;
    encouragement: string;
  };
}

// A target voice the user uploaded ("I'd like to sound more like this"),
// measured with the SAME analyze() pipeline, loaded from targets.json.
export interface TargetVoice extends Omit<Recording, "label"> {
  name: string;
}

// One attempt at a Live-tab intonation drill (audio kept, analyzed like a take).
export interface DrillAttempt extends Omit<Recording, "label"> {
  name: string;
  drill_id: string;
  phrase: string;
  score: number | null;
  result: Record<string, unknown>;
}

// A one-off clip measured in the Analyze tab: never trended, never coached.
export interface LabEntry extends Omit<Recording, "label"> {
  name: string;
}

// A sample clip for the Mimic game (trimmed to ≤ 30 s) and the user's attempts.
export interface MimicClip extends Omit<Recording, "label"> {
  name: string;
  transcript: string;
}
export interface MimicAttempt extends Omit<Recording, "label"> {
  clip_id: number;
  name: string;
}

// One spoken answer in the Conversation tab (session_id groups a session).
export interface ConvoAnswer extends Omit<Recording, "label"> {
  name: string;
  session_id: string;
  session_started: string;
  mode: "practice" | "test";
  deck: string;
  prompt: string;
  prompt_by: "deck" | "claude" | "script" | "custom";
  turn: number;
  think_s: number;
  transcript: string;
}

// App settings persisted by the local server (settings.json).
export interface Settings {
  active_targets: number[];
  register_floor: number;
  /** true once the user has picked a floor themselves */
  register_floor_custom?: boolean;
  default_passage: number | null;
  claude_enabled?: boolean;
  claude_auto?: boolean;
  claude_api_model?: string;
  claude_cli_model?: string;
  stt_enabled?: boolean;
  convo_custom_prompts?: string[];
  /** Today tab (these follow you between computers) */
  goals?: Goal[];
  practice_targets?: PracticeTargets;
  /** per computer: daily reminder ("HH:MM" or "") and the everyday monitor's nudges */
  reminder_time?: string;
  monitor_nudges?: boolean;
  monitor_nudge_minutes?: number;
}

/** Live → Targets lines, plus the routines' Float tone (all synced). */
export interface PracticeTargets {
  weight?: number;
  f2?: number;
  /** the tone the routines' Float step plays (Hz) */
  tone_hz?: number;
  /** its volume, 0–1 */
  tone_vol?: number;
}

export type GoalMetric = "pitch" | "f2" | "weight" | "endings" | "melody";
export interface Goal {
  id: string;
  kind: "days" | "minutes" | "metric" | "free";
  /** free goals: the goal in your words */
  text?: string;
  /** days per week, minutes per day, or the metric value */
  target?: number;
  metric?: GoalMetric;
  created: string;
  /** free goals: the day you ticked it off */
  done?: string | null;
  /** metric goals: where you were when you set it */
  start?: number | null;
}

/** One practice-log entry: a routine, live practice, a check-in or a day of the everyday monitor. */
export interface LogEntry {
  id: number;
  kind: "routine" | "practice" | "checkin" | "monitor";
  name: string;
  date: string;
  dur_s: number;
  data: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
  device?: string;
}

export interface Passage {
  id: number;
  name: string;
  text: string;
  builtin?: boolean;
}

/** Chronological order for takes: practice date, then time added, then id.
 *  (Ids aren't chronological after importing older takes from another install.) */
export function chronoKey(r: { date: string; created_at?: string; id: number }): string {
  return `${r.date}|${r.created_at ?? ""}|${String(r.id).padStart(6, "0")}`;
}
export const byChrono = <T extends { date: string; created_at?: string; id: number }>(a: T, b: T) =>
  chronoKey(a) < chronoKey(b) ? -1 : chronoKey(a) > chronoKey(b) ? 1 : 0;

// A web reference voice (real man's / woman's clip) measured with the SAME
// analyze() pipeline as Rachel's takes, loaded at runtime from reference.json.
export interface ReferenceVoice {
  label: string;
  gender: "f" | "m";
  source: string;
  audio?: string; // path (relative to public/) to a short playable preview clip
  pitch: { mean_hz: number | null; sd_hz: number | null };
  formants: { f1_hz?: number | null; f2_hz: number | null; f3_hz: number | null };
  intensity: { mean_db: number | null };
  voice_quality: { hnr_db: number | null; jitter_pct: number | null };
  weight: { h1a3c_db: number | null };
  register?: { arc_onset_hz: number | null; arc_mid_hz: number | null; arc_end_hz: number | null; ending_hz: number | null };
}

// One phrase (a "sounding" stretch between silences) from the detail file.
export interface Phrase {
  start: number;
  end: number;
  onset_hz: number;
  offset_hz: number;
  min_hz: number;
  started_in_register: boolean;
  ended_in_register: boolean;
  /** register v3: semitones from the phrase's middle to its ending, and the verdict */
  ending_drop_st?: number;
  ending_kind?: EndingKind | null;
  ended_ok?: boolean;
  sub_register_pct: number;
  ending_hz?: number;
  creaky_end?: boolean;
}

// The heavy per-recording analysis at public/analysis/<id>.json.
export interface RecordingDetail {
  register_floor_hz: number;
  semitone_ref_hz: number;
  duration_s: number;
  time_step: number;
  frames: { t: number[]; hz: (number | null)[] };
  phrases: Phrase[];
  summary: Register;
}
