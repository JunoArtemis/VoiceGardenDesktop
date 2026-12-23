// Thin client for the local Voice Garden server (server.py). When the app runs
// as plain static files (no server), `health()` fails and the UI hides the
// "add a take" features instead of breaking.
import type { LogEntry, DrillAttempt, ConvoAnswer, ClaudeAnalysis, RecordingDetail, LabEntry, MimicAttempt, MimicClip, Passage, Recording, Settings, TargetVoice } from "./types";

const base = () => `${import.meta.env.BASE_URL}api`;

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export async function health(): Promise<boolean> {
  try {
    const res = await fetch(`${base()}/health`, { cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

export function uploadTake(
  file: Blob,
  filename: string,
  label: string,
  note: string,
  passage?: Passage | null,
): Promise<Recording> {
  const fd = new FormData();
  fd.append("file", file, filename);
  fd.append("label", label);
  fd.append("note", note);
  if (passage) {
    fd.append("passage_id", String(passage.id));
    fd.append("passage_name", passage.name);
  }
  return fetch(`${base()}/recordings`, { method: "POST", body: fd }).then((r) => json<Recording>(r));
}

export function uploadTarget(file: Blob, filename: string, name: string, note: string): Promise<TargetVoice> {
  const fd = new FormData();
  fd.append("file", file, filename);
  fd.append("name", name);
  fd.append("note", note);
  return fetch(`${base()}/targets`, { method: "POST", body: fd }).then((r) => json<TargetVoice>(r));
}

export const deleteTake = (id: number) =>
  fetch(`${base()}/recordings/${id}`, { method: "DELETE" }).then((r) => json<unknown>(r));

export const deleteTarget = (id: number) =>
  fetch(`${base()}/targets/${id}`, { method: "DELETE" }).then((r) => json<unknown>(r));

export const editTake = (id: number, patch: Partial<Pick<Recording, "label" | "note" | "date">>) =>
  fetch(`${base()}/recordings/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  }).then((r) => json<Recording>(r));

export const getSettings = () =>
  fetch(`${base()}/settings`, { cache: "no-store" }).then((r) => json<Settings>(r));

export const putSettings = (s: Partial<Settings>) =>
  fetch(`${base()}/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(s),
  }).then((r) => json<Settings>(r));

export async function fetchList<T>(file: string): Promise<T[]> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}${file}?t=${Date.now()}`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------- reading passages
export interface PassageList {
  passages: Passage[];
  default_id: number | null;
}
const sendJson = (method: string, url: string, body?: unknown) =>
  fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const getPassages = () =>
  fetch(`${base()}/passages`, { cache: "no-store" }).then((r) => json<PassageList>(r));
export const addPassage = (p: { name: string; text: string; make_default?: boolean }) =>
  sendJson("POST", `${base()}/passages`, p).then((r) => json<PassageList>(r));
export const editPassage = (id: number, p: { name?: string; text?: string; make_default?: boolean }) =>
  sendJson("PUT", `${base()}/passages/${id}`, p).then((r) => json<PassageList>(r));
export const deletePassage = (id: number) =>
  sendJson("DELETE", `${base()}/passages/${id}`).then((r) => json<PassageList>(r));

// ----------------------------------------------- export / import / backups
export const exportUrl = () => `${base()}/export`;
export const backupUrl = (name: string) => `${base()}/backups/${encodeURIComponent(name)}`;

/** Fetch a file (an export, a backup) and save it. Works on the desktop and on the
 *  phone, where the local server answers and there is no real download URL. */
export async function saveDownload(url: string, fallbackName = "voice-garden-export.zip"): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download (HTTP ${res.status})`);
  const cd = res.headers.get("Content-Disposition") || "";
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] || fallbackName;
  const blob = await res.blob();
  const share = (window as unknown as { voiceGardenShare?: (b: Blob, n: string) => Promise<boolean> }).voiceGardenShare;
  if (share && (await share(blob, name))) return; // Android: the share sheet (set up by the native shell)
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

export interface ImportResult {
  mode: "merge" | "replace";
  added_recordings: number;
  added_targets: number;
  added_lab?: number;
  added_clips?: number;
  added_attempts?: number;
  added_answers?: number;
  added_drills?: number;
  skipped: number;
  backup: string | null;
}
export function importData(file: File, mode: "merge" | "replace"): Promise<ImportResult> {
  const fd = new FormData();
  fd.append("file", file, file.name);
  fd.append("mode", mode);
  return fetch(`${base()}/import`, { method: "POST", body: fd }).then((r) => json<ImportResult>(r));
}

export interface BackupInfo {
  name: string;
  bytes: number;
  created: string;
  auto: boolean;
}
export const listBackups = () =>
  fetch(`${base()}/backups`, { cache: "no-store" }).then((r) => json<{ dir: string; backups: BackupInfo[] }>(r));
export const backupNow = () => sendJson("POST", `${base()}/backups`).then((r) => json<{ name: string }>(r));
export const restoreBackup = (name: string) =>
  sendJson("POST", `${base()}/backups/${encodeURIComponent(name)}/restore`).then((r) => json<ImportResult>(r));

export interface TrashItem {
  name: string;
  kind: "take" | "target" | "lab" | "clip" | "attempt" | "answer";
  label: string;
  date: string;
  id: number;
}
export const listTrash = () => fetch(`${base()}/trash`, { cache: "no-store" }).then((r) => json<TrashItem[]>(r));
export const restoreTrash = (name: string) =>
  sendJson("POST", `${base()}/trash/${encodeURIComponent(name)}/restore`).then((r) => json<unknown>(r));

export interface Health {
  ok: boolean;
  data_dir: string;
  backups_dir: string;
  app_version: string;
}
export const getHealth = () => fetch(`${base()}/health`, { cache: "no-store" }).then((r) => json<Health>(r));

export interface ReanalysisStatus {
  running: boolean;
  done: number;
  total: number;
  failed: number;
  version: number;
  task?: "analysis" | "register";
}
export const getReanalysis = () =>
  fetch(`${base()}/reanalysis`, { cache: "no-store" }).then((r) => json<ReanalysisStatus>(r));

// ------------------------------------------------ Analyze tab (one-off clips)
export const listLab = () => fetch(`${base()}/lab`, { cache: "no-store" }).then((r) => json<LabEntry[]>(r));
export function uploadLab(file: Blob, filename: string, name: string, note: string): Promise<LabEntry> {
  const fd = new FormData();
  fd.append("file", file, filename);
  fd.append("name", name);
  fd.append("note", note);
  return fetch(`${base()}/lab`, { method: "POST", body: fd }).then((r) => json<LabEntry>(r));
}
export const editLab = (id: number, patch: { name?: string; note?: string }) =>
  sendJson("PATCH", `${base()}/lab/${id}`, patch).then((r) => json<LabEntry>(r));
export const deleteLab = (id: number) => sendJson("DELETE", `${base()}/lab/${id}`).then((r) => json<unknown>(r));
export const labToTarget = (id: number) =>
  sendJson("POST", `${base()}/lab/${id}/to-target`).then((r) => json<TargetVoice>(r));

// ---------------------------------------------------------------- Mimic game
export const listClips = () =>
  fetch(`${base()}/mimic/clips`, { cache: "no-store" }).then((r) => json<MimicClip[]>(r));
export function uploadClip(
  file: Blob,
  filename: string,
  fields: { name: string; transcript: string; start?: number; end?: number },
): Promise<MimicClip> {
  const fd = new FormData();
  fd.append("file", file, filename);
  fd.append("name", fields.name);
  fd.append("transcript", fields.transcript);
  if (fields.start !== undefined) fd.append("start", fields.start.toFixed(3));
  if (fields.end !== undefined) fd.append("end", fields.end.toFixed(3));
  return fetch(`${base()}/mimic/clips`, { method: "POST", body: fd }).then((r) => json<MimicClip>(r));
}
export const editClip = (id: number, patch: { name?: string; transcript?: string }) =>
  sendJson("PATCH", `${base()}/mimic/clips/${id}`, patch).then((r) => json<MimicClip>(r));
export const deleteClip = (id: number) =>
  sendJson("DELETE", `${base()}/mimic/clips/${id}`).then((r) => json<unknown>(r));
export const listAttempts = (clipId?: number) =>
  fetch(`${base()}/mimic/attempts${clipId != null ? `?clip_id=${clipId}` : ""}`, { cache: "no-store" }).then((r) =>
    json<MimicAttempt[]>(r),
  );
export function uploadAttempt(clipId: number, file: Blob, filename: string): Promise<MimicAttempt> {
  const fd = new FormData();
  fd.append("file", file, filename);
  return fetch(`${base()}/mimic/clips/${clipId}/attempts`, { method: "POST", body: fd }).then((r) =>
    json<MimicAttempt>(r),
  );
}
export const deleteAttempt = (id: number) =>
  sendJson("DELETE", `${base()}/mimic/attempts/${id}`).then((r) => json<unknown>(r));

/** Load an entry's heavy analysis JSON (pitch frames + phrases). */
const detailCache = new Map<string, Promise<RecordingDetail | null>>();
export function fetchDetail(path: string | undefined): Promise<RecordingDetail | null> {
  if (!path) return Promise.resolve(null);
  let p = detailCache.get(path);
  if (!p) {
    p = fetch(`${import.meta.env.BASE_URL}${path}`)
      .then((r) => (r.ok ? (r.json() as Promise<RecordingDetail>) : null))
      .catch(() => null);
    detailCache.set(path, p);
  }
  return p;
}

// ------------------------------------------------- optional Claude analysis
export interface ClaudeStatus {
  enabled: boolean;
  auto: boolean;
  api_model: string;
  cli_model: string;
  api_models: Record<string, string>;
  cli_models: Record<string, string>;
  /** a masked hint of the saved API key, or null */
  key: string | null;
  key_from_env: boolean;
  cli: { path: string; version: string | null; logged_in: boolean | null; auth: string | null } | null;
  route: "api" | "claude-code" | null;
  busy: number[];
  errors: Record<string, string>;
}
export const claudeStatus = (refresh = false) =>
  fetch(`${base()}/claude/status${refresh ? "?refresh=true" : ""}`, { cache: "no-store" }).then((r) =>
    json<ClaudeStatus>(r),
  );
export const claudeSetKey = (apiKey: string | null) =>
  sendJson("PUT", `${base()}/claude/key`, { api_key: apiKey ?? "" }).then((r) => json<ClaudeStatus>(r));
export const claudeAnalyze = (id: number) =>
  sendJson("POST", `${base()}/recordings/${id}/claude`).then((r) => json<ClaudeAnalysis>(r));
export const claudeForget = (id: number) =>
  sendJson("DELETE", `${base()}/recordings/${id}/claude`).then((r) => json<unknown>(r));

// ---------------------------------------------------------- Conversation tab
export const listAnswers = () =>
  fetch(`${base()}/convo/answers`, { cache: "no-store" }).then((r) => json<ConvoAnswer[]>(r));
export function uploadAnswer(
  file: Blob,
  filename: string,
  f: {
    session_id: string;
    session_started: string;
    mode: "practice" | "test";
    deck: string;
    prompt: string;
    prompt_by: ConvoAnswer["prompt_by"];
    turn: number;
    think_s: number;
    transcript: string;
  },
): Promise<ConvoAnswer> {
  const fd = new FormData();
  fd.append("file", file, filename);
  for (const [k, v] of Object.entries(f)) fd.append(k, String(v));
  return fetch(`${base()}/convo/answers`, { method: "POST", body: fd }).then((r) => json<ConvoAnswer>(r));
}
export const deleteAnswer = (id: number) =>
  sendJson("DELETE", `${base()}/convo/answers/${id}`).then((r) => json<unknown>(r));
export const deleteSession = (sid: string) =>
  sendJson("DELETE", `${base()}/convo/sessions/${encodeURIComponent(sid)}`).then((r) => json<unknown>(r));

export interface SttStatus {
  engine: boolean;
  /** why the engine couldn't load, when it couldn't */
  engine_error?: string | null;
  installed: boolean;
  enabled: boolean;
  model: string;
  license: string;
  download_mb: number;
  folder: string;
  downloading: boolean;
  done: number;
  total: number;
  error: string | null;
  phase: string | null;
}
export const sttStatus = () => fetch(`${base()}/stt/status`, { cache: "no-store" }).then((r) => json<SttStatus>(r));
export const sttInstall = () => sendJson("POST", `${base()}/stt/install`).then((r) => json<SttStatus>(r));
export const sttRemove = () => sendJson("DELETE", `${base()}/stt`).then((r) => json<SttStatus>(r));
export function transcribe(file: Blob, filename: string): Promise<{ text: string; audio_s: number; took_s: number }> {
  const fd = new FormData();
  fd.append("file", file, filename);
  return fetch(`${base()}/stt/transcribe`, { method: "POST", body: fd }).then((r) =>
    json<{ text: string; audio_s: number; took_s: number }>(r),
  );
}
export interface PartnerTurn {
  who: "partner" | "you";
  text: string;
}
export const convoReply = (body: {
  scenario: { kind: "chat" | "roleplay"; title: string; setup: string; partner?: string };
  turns: PartnerTurn[];
  final?: boolean;
}) => sendJson("POST", `${base()}/convo/reply`, body).then((r) => json<{ text: string; model: string; via: string }>(r));

// ---------------------------------------------------- sync between computers
export interface SyncDevice {
  id: string;
  name: string;
  platform?: string;
  app_version?: string;
  last_seen?: string;
  left?: string;
  me: boolean;
}
export interface SyncStatus {
  set_up: boolean;
  enabled: boolean;
  running: boolean;
  progress: { phase?: "sending" | "receiving"; done?: number; total?: number };
  pool: { id: string; name: string; root: string; joined: string | null } | null;
  device: { id: string; name: string };
  suggested_name: string;
  devices: SyncDevice[];
  last_sync: string | null;
  last_error: string | null;
  warnings: string[];
  waiting: number;
  held: { count: number; kinds: Record<string, number> };
  session: { sent: number; received: number };
  data_rev: number;
  backup?: string | null;
}
export interface SyncthingFolder {
  id: string;
  label: string;
  path: string;
  type: string;
  shared_with: number;
  paused: boolean;
}
export interface SyncthingInfo {
  found: boolean;
  config_dir: string | null;
  folders: SyncthingFolder[];
  /** the Android app: no Syncthing settings to read; the person picks the folder */
  phone?: boolean;
}
export interface SyncFolderInfo {
  folder: string;
  /** how the folder reads on the phone ("Sync/Voice Garden") */
  folder_label?: string;
  writable: boolean;
  syncthing_folder: string | null;
  has_pool: boolean;
  error?: string;
  pool: {
    id: string;
    name: string;
    created?: string;
    created_by?: string;
    root: string;
    format: number;
    too_new: boolean;
    devices: SyncDevice[];
    this_pool: boolean;
  } | null;
}
export const getSyncStatus = () =>
  fetch(`${base()}/sync/status`, { cache: "no-store" }).then((r) => json<SyncStatus>(r));
export const getSyncthing = () =>
  fetch(`${base()}/sync/syncthing`, { cache: "no-store" }).then((r) => json<SyncthingInfo>(r));
/** Android: open the system folder picker; null if cancelled. */
export const pickSyncFolder = () =>
  sendJson("POST", `${base()}/sync/pick`).then((r) => json<{ folder: string | null; label?: string }>(r));
export const inspectSyncFolder = (folder: string) =>
  sendJson("POST", `${base()}/sync/inspect`, { folder }).then((r) => json<SyncFolderInfo>(r));
export const createSyncPool = (folder: string, name: string, device_name: string) =>
  sendJson("POST", `${base()}/sync/create`, { folder, name, device_name }).then((r) => json<SyncStatus>(r));
export const joinSyncPool = (folder: string, device_name: string) =>
  sendJson("POST", `${base()}/sync/join`, { folder, device_name }).then((r) => json<SyncStatus>(r));
export const pauseSync = (paused: boolean) =>
  sendJson("POST", `${base()}/sync/pause`, { paused }).then((r) => json<SyncStatus>(r));
export const syncNow = () => sendJson("POST", `${base()}/sync/now`).then((r) => json<SyncStatus>(r));
export const leaveSync = () => sendJson("POST", `${base()}/sync/leave`).then((r) => json<SyncStatus>(r));
export const resolveSyncHeld = (action: "apply" | "restore") =>
  sendJson("POST", `${base()}/sync/held`, { action }).then((r) => json<SyncStatus>(r));
export const renameSyncDevice = (name: string) =>
  sendJson("PUT", `${base()}/sync/device`, { name }).then((r) => json<SyncStatus>(r));

// ---------------------------------------------------------------- Live tab
export interface LiveResult {
  dur: number;
  frames: { dt: number; f0: number | null; db: number | null }[];
  f0: number | null;
  f1: number | null;
  f2: number | null;
  f3: number | null;
  h1a3c: number | null;
  db: number | null;
  voiced: boolean;
}
export const liveAnalyze = (pcm: Int16Array, sr: number, step: number, refDb: number | null) =>
  fetch(`${base()}/live/analyze?sr=${sr}&step=${step.toFixed(3)}${refDb != null ? `&ref_db=${refDb.toFixed(1)}` : ""}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer,
  }).then((r) => json<LiveResult>(r));

export const listDrills = () => fetch(`${base()}/drills`, { cache: "no-store" }).then((r) => json<DrillAttempt[]>(r));
export function uploadDrill(
  file: Blob,
  filename: string,
  f: { drill_id: string; name: string; phrase: string; score: number; result: object },
): Promise<DrillAttempt> {
  const fd = new FormData();
  fd.append("file", file, filename);
  fd.append("drill_id", f.drill_id);
  fd.append("name", f.name);
  fd.append("phrase", f.phrase);
  fd.append("score", String(f.score));
  fd.append("result", JSON.stringify(f.result));
  return fetch(`${base()}/drills`, { method: "POST", body: fd }).then((r) => json<DrillAttempt>(r));
}
export const deleteDrill = (id: number) => sendJson("DELETE", `${base()}/drills/${id}`).then((r) => json<unknown>(r));

// ------------------------------------------------------------ practice log
export const listLog = () => fetch(`${base()}/log`, { cache: "no-store" }).then((r) => json<LogEntry[]>(r));
export const addLog = (e: { kind: LogEntry["kind"]; name: string; date?: string; dur_s?: number; data?: object }) =>
  sendJson("POST", `${base()}/log`, e).then((r) => json<LogEntry>(r));
/** keepalive: the request survives the page closing (the monitor saving on its way out) */
export const upsertMonitorDay = (date: string, e: { dur_s: number; data: object; device?: string }) =>
  fetch(`${base()}/log/monitor/${date}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(e),
    keepalive: true,
  }).then((r) => json<LogEntry>(r));
export const deleteLog = (id: number) => sendJson("DELETE", `${base()}/log/${id}`).then((r) => json<unknown>(r));

/** Local calendar date (YYYY-MM-DD), not UTC. */
export function today(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
