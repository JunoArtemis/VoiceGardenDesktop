// Thin client for the local Voice Garden server (server.py). When the app runs
// as plain static files (no server), `health()` fails and the UI hides the
// "add a take" features instead of breaking.
import type { Passage, Recording, Settings, TargetVoice } from "./types";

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

export interface ImportResult {
  mode: "merge" | "replace";
  added_recordings: number;
  added_targets: number;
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
  kind: "take" | "target";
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
}
export const getReanalysis = () =>
  fetch(`${base()}/reanalysis`, { cache: "no-store" }).then((r) => json<ReanalysisStatus>(r));
