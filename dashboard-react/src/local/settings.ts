// Settings in the phone's data folder (settings.json), with the desktop's defaults.
import { vfs } from "./vfs";

const DEFAULT_REGISTER_FLOOR = 165.0;

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  active_targets: [],
  register_floor: DEFAULT_REGISTER_FLOOR,
  register_floor_custom: false,
  default_passage: 1,
  claude_enabled: false,
  claude_auto: false,
  claude_api_model: "claude-sonnet-5-5",
  claude_cli_model: "",
  stt_enabled: false,
  convo_custom_prompts: [],
  goals: [],
  practice_targets: {},
  reminder_time: "",
  monitor_nudges: true,
  monitor_nudge_minutes: 2,
};
export async function settings(): Promise<Record<string, unknown>> {
  return { ...DEFAULT_SETTINGS, ...(await vfs.readJSON<Record<string, unknown>>("settings.json", {})) };
}
export const writeSettings = (s: Record<string, unknown>) => vfs.writeJSON("settings.json", s);
