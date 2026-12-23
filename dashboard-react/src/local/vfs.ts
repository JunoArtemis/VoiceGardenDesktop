// The phone's data folder: an IndexedDB store laid out exactly like the desktop's
// data folder (recordings.json, audio/001.webm, analysis/1.json, targets/…,
// .trash/…), so export and import use the very same zip format.
//
// Files are Blobs (audio) or strings (JSON). Backups live in their own store, the
// way the desktop keeps them next to (not inside) the data folder.

const DB_NAME = "voice-garden";
const DB_VERSION = 1;
const FILES = "files";
const BACKUPS = "backups";

interface FileRec {
  path: string;
  data: Blob | string;
  mtime: number;
}

export interface BackupRec {
  name: string;
  blob: Blob;
  created: string;
}

let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(FILES)) d.createObjectStore(FILES, { keyPath: "path" });
        if (!d.objectStoreNames.contains(BACKUPS)) d.createObjectStore(BACKUPS, { keyPath: "name" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // ask the browser not to evict the data under storage pressure
    navigator.storage?.persist?.().catch(() => {});
  }
  return dbp;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name: string, mode: IDBTransactionMode) {
  return (await db()).transaction(name, mode).objectStore(name);
}

const norm = (p: string) => p.replace(/^\/+/, "");

export const vfs = {
  async get(path: string): Promise<Blob | string | null> {
    const r = (await wrap((await store(FILES, "readonly")).get(norm(path)))) as FileRec | undefined;
    return r ? r.data : null;
  },
  /** size in bytes + last write time (ms), or null if there's no such file */
  async stat(path: string): Promise<{ size: number; mtime: number } | null> {
    const r = (await wrap((await store(FILES, "readonly")).get(norm(path)))) as FileRec | undefined;
    if (!r) return null;
    return { size: typeof r.data === "string" ? new Blob([r.data]).size : r.data.size, mtime: r.mtime };
  },
  async exists(path: string): Promise<boolean> {
    return (await wrap((await store(FILES, "readonly")).count(norm(path)))) > 0;
  },
  async readText(path: string): Promise<string | null> {
    const d = await vfs.get(path);
    if (d == null) return null;
    return typeof d === "string" ? d : await d.text();
  },
  async readJSON<T>(path: string, fallback: T): Promise<T> {
    const t = await vfs.readText(path);
    if (t == null) return fallback;
    try {
      return JSON.parse(t) as T;
    } catch {
      return fallback;
    }
  },
  async readBlob(path: string): Promise<Blob | null> {
    const d = await vfs.get(path);
    if (d == null) return null;
    return typeof d === "string" ? new Blob([d], { type: "application/json" }) : d;
  },
  async write(path: string, data: Blob | string): Promise<void> {
    await wrap((await store(FILES, "readwrite")).put({ path: norm(path), data, mtime: Date.now() } satisfies FileRec));
  },
  writeJSON(path: string, value: unknown): Promise<void> {
    return vfs.write(path, JSON.stringify(value, null, 2));
  },
  async remove(path: string): Promise<void> {
    await wrap((await store(FILES, "readwrite")).delete(norm(path)));
  },
  /** every path under `prefix` ("" = all) */
  async list(prefix = ""): Promise<string[]> {
    const keys = (await wrap((await store(FILES, "readonly")).getAllKeys())) as string[];
    const p = norm(prefix);
    return keys.filter((k) => k.startsWith(p)).sort();
  },
  async move(from: string, to: string): Promise<boolean> {
    const d = await vfs.get(from);
    if (d == null) return false;
    await vfs.write(to, d);
    await vfs.remove(from);
    return true;
  },
  async copy(from: string, to: string): Promise<boolean> {
    const d = await vfs.get(from);
    if (d == null) return false;
    await vfs.write(to, d);
    return true;
  },
  async clear(prefix: string): Promise<void> {
    for (const k of await vfs.list(prefix)) await vfs.remove(k);
  },
};

export const backups = {
  async list(): Promise<BackupRec[]> {
    return (await wrap((await store(BACKUPS, "readonly")).getAll())) as BackupRec[];
  },
  async get(name: string): Promise<BackupRec | null> {
    return ((await wrap((await store(BACKUPS, "readonly")).get(name))) as BackupRec | undefined) ?? null;
  },
  async put(rec: BackupRec): Promise<void> {
    await wrap((await store(BACKUPS, "readwrite")).put(rec));
  },
  async remove(name: string): Promise<void> {
    await wrap((await store(BACKUPS, "readwrite")).delete(name));
  },
};
