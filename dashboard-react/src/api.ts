// Thin client for the local Voice Garden server (server.py). When the app runs
// as plain static files (no server), `health()` fails and the UI hides the
// "add a take" features instead of breaking.
import type { Recording, Settings, TargetVoice } from "./types";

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

export function uploadTake(file: Blob, filename: string, label: string, note: string): Promise<Recording> {
  const fd = new FormData();
  fd.append("file", file, filename);
  fd.append("label", label);
  fd.append("note", note);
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
