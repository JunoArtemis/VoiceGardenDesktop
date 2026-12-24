// The phone's sync engine: a line-by-line port of sync.py, so a phone joins the same
// pool as your computers. Read sync.py first; the comments there apply here.
//
// Pool folder layout (shared by Syncthing; only Voice Garden writes here):
//     voice-garden-pool.json   devices/<device>.json   log/<device>.jsonl   blobs/ab/<sha1><ext>
//
// The pool folder is reached through a PoolFs (Android: the folder the person picked
// with the system folder picker; tests: a real folder on disk). The garden's own data
// is the IndexedDB data folder (vfs.ts), through store.ts like the rest of the phone.
import { forgetFingerprint, locked, NORTH_WIND, nowIso, store, type Entry, type Kind } from "./store";
import { settings as readSettings, writeSettings } from "./settings";
import { vfs } from "./vfs";

export const SYNC_FORMAT = 1;
export const APP_ID = "voice-garden";
export const POOL_FILE = "voice-garden-pool.json";
export const POOL_SUBDIR = "Voice Garden Sync";
type SKind = Kind | "passage";
export const KINDS: SKind[] = ["passage", "target", "take", "lab", "clip", "attempt", "answer", "drill", "log"];
const KIND_ORDER = Object.fromEntries([...KINDS, "settings"].map((k, i) => [k, i])) as Record<string, number>;
const FILE_KEYS = [
  ["audio", "audio", (id: number, ext: string) => `${String(id).padStart(3, "0")}${ext}`],
  ["original", "originals", (id: number, ext: string) => `${String(id).padStart(3, "0")}${ext}`],
  ["detail", "analysis", (id: number, ext: string) => `${id}${ext}`],
] as const;
const LOCAL_ONLY = new Set(["id", "uid", "audio", "original", "detail", "clip_id", "passage_id"]);
export const SYNCED_SETTINGS = ["register_floor", "register_floor_custom", "active_targets", "default_passage",
  "convo_custom_prompts", "goals", "practice_targets"];
const BUILTIN_PASSAGE_UID = "builtin-north-wind";
export const INTERVAL_S = 20;
const BATCH = 20;
const MASS_REMOVAL_MIN = 5;
const DEVICE_LOG = /^([0-9a-f]{6,32})\.jsonl$/;
const UID_OK = /^[A-Za-z0-9_.-]{1,64}$/;
const BLOB_OK = /^[0-9a-f]{40}\.[a-z0-9]{1,8}$/;
const syncTmp = (s: string) => `.syncthing.${s}.tmp`; // Syncthing never copies these

// ------------------------------------------------------------- the pool folder ---
export interface PoolEntry { name: string; dir: boolean; size: number }
/** A folder shared by Syncthing. Paths are relative to it, "/"-separated. */
export interface PoolFs {
  stat(path: string): Promise<{ dir: boolean; size: number } | null>;
  list(dir: string): Promise<PoolEntry[]>;
  /** bytes [offset, offset+length) (to the end without length) */
  read(path: string, offset?: number, length?: number): Promise<Uint8Array>;
  /** create or overwrite (the parent folder exists) */
  write(path: string, data: Uint8Array): Promise<void>;
  /** add to the end, creating the file if needed */
  append(path: string, data: Uint8Array): Promise<void>;
  mkdirs(path: string): Promise<void>;
  /** missing is fine */
  remove(path: string): Promise<void>;
  /** move `from` over `to` (same folder) */
  replace(from: string, to: string): Promise<void>;
}
export interface PoolHost {
  open(folder: string): PoolFs;
  /** how the folder reads to a person ("Sync/Voice Garden") */
  label(folder: string): string;
}

export class SyncError extends Error {}
class Stopped extends Error {}
class Defer extends Error {}
class NotFound extends Error {}

// ------------------------------------------------------------------- helpers ---
const enc = new TextEncoder();
const dec = new TextDecoder();
const join = (...parts: string[]) => parts.filter(Boolean).join("/");
const suffix = (p: string) => {
  const name = p.slice(p.lastIndexOf("/") + 1);
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i) : "";
};
const stem = (name: string) => name.slice(0, name.length - suffix(name).length);
const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");

async function sha1Bytes(b: Uint8Array | string): Promise<string> {
  const data = typeof b === "string" ? enc.encode(b) : b;
  const d = await crypto.subtle.digest("SHA-1", data as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
/** JSON with sorted keys (Python's sort_keys=True) — a stable digest of a value. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
const digest = (v: unknown) => sha1Bytes(stable(v));
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

type Rev = [number, string];
const rev = (x: unknown): Rev => (Array.isArray(x) && x.length === 2 ? [Number(x[0]), String(x[1])] : [-1, ""]);
const revGt = (a: Rev, b: Rev) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

interface Op {
  v?: number; op: "put" | "del" | "set"; kind: string; uid: string; ts: number; dev: string;
  rec?: Record<string, unknown>; blobs?: Record<string, string>; value?: unknown;
}
interface ItemState { rev: Rev; h?: string | null; del?: boolean; fp?: string | null; restore?: boolean }
interface State {
  enabled: boolean; pool_id: string | null; pool_root: string | null; pool_sub: string; pool_name: string;
  clock: number; initial_done: boolean; joined: string | null;
  items: Record<string, ItemState>; aliases: Record<string, string>; offsets: Record<string, number>;
  pending: Op[]; held: string[]; allow_removals: boolean; last_sync: string | null; last_error: string | null;
  read_with?: string;
}
type UidMaps = Record<string, Map<number, string>>;

const freshState = (clock = 0): State => ({
  enabled: false, pool_id: null, pool_root: null, pool_sub: "", pool_name: "",
  clock, initial_done: false, joined: null,
  items: {}, aliases: {}, offsets: {}, pending: [], held: [],
  allow_removals: false, last_sync: null, last_error: null,
});

async function readJsonAt(fs: PoolFs, path: string): Promise<Record<string, unknown> | null> {
  try {
    const st = await fs.stat(path);
    if (!st || st.dir) return null;
    const v = JSON.parse(dec.decode(await fs.read(path)));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
/** An empty blobs/.nomedia: the phone's gallery app otherwise lists every blobs/ab
 *  folder as a photo album (see sync.py's _hide_from_gallery). */
async function hideFromGallery(fs: PoolFs, sub: string) {
  const marker = join(sub, "blobs", ".nomedia");
  if (await fs.stat(marker).catch(() => null)) return;
  await fs.write(marker, new Uint8Array()).catch(() => {});
}
async function findPool(fs: PoolFs): Promise<string | null> {
  for (const sub of ["", POOL_SUBDIR]) {
    const st = await fs.stat(join(sub, POOL_FILE)).catch(() => null);
    if (st && !st.dir) return sub;
  }
  return null;
}
async function readPool(fs: PoolFs, sub: string) {
  const p = await readJsonAt(fs, join(sub, POOL_FILE));
  if (!p || p.app !== APP_ID || !p.pool_id) return null;
  return p as { pool_id: string; name?: string; created?: string; created_by?: string; format?: number };
}
async function writeAtomic(fs: PoolFs, path: string, value: unknown) {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  if (dir) await fs.mkdirs(dir);
  const tmp = join(dir, syncTmp(`${path.slice(path.lastIndexOf("/") + 1)}.${hex(3)}`));
  await fs.write(tmp, enc.encode(JSON.stringify(value, null, 2)));
  await fs.replace(tmp, path);
}

// ------------------------------------------------- one batch of incoming changes ---
class Tx {
  cache = new Map<SKind, Entry[]>();
  dirty = new Set<SKind>();
  settings: Record<string, unknown> | null = null;
  settingsKeys = new Set<string>();
  constructor(private eng: SyncEngine) {}
  async items(kind: SKind) {
    if (!this.cache.has(kind)) this.cache.set(kind, await this.eng.items(kind));
    return this.cache.get(kind)!;
  }
  put(kind: SKind, items: Entry[]) {
    this.cache.set(kind, items);
    this.dirty.add(kind);
  }
  async local(kind: SKind, uid: unknown): Promise<Entry | null> {
    if (!uid) return null;
    const u = this.eng.resolve(`${kind}:${uid}`).split(":").slice(1).join(":");
    return (await this.items(kind)).find((e) => e.uid === u) ?? null;
  }
  async uidMaps(): Promise<UidMaps> {
    const out: UidMaps = {};
    for (const k of ["clip", "passage", "target"] as SKind[]) out[k] = new Map((await this.items(k)).map((e) => [e.id, e.uid as string]));
    return out;
  }
  async getSettings() {
    if (!this.settings) this.settings = { ...(await readSettings()) };
    return this.settings;
  }
  async commit() {
    for (const k of this.dirty) await this.eng.saveItems(k, this.cache.get(k)!);
    if (this.settingsKeys.size && this.settings) await writeSettings(this.settings);
  }
}

// ----------------------------------------------------------------- the engine ---
export interface SyncOptions {
  host: PoolHost;
  appVersion: () => string;
  platform: string; // shown on the device card ("Android")
  defaultName: string; // this device's name until the person picks one
  onSettings?: (keys: Set<string>) => void | Promise<void>;
  /** another device's changes landed here (kinds that changed) */
  onData?: (kinds: Set<string>) => void | Promise<void>;
  /** before create/join: a backup of this garden (returns its name) */
  backup?: () => Promise<string | null>;
}

export class SyncEngine {
  device!: { id: string; name: string; created: string };
  state: State = freshState();
  hcache: Record<string, [number, number, string]> = {};
  running = false;
  progress: Record<string, unknown> = {};
  dataRev = 0;
  session = { sent: 0, received: 0 };
  warnings: string[] = [];
  private cardWritten = 0;
  private devicesCache: Record<string, unknown>[] = [];
  private mu: Promise<unknown> = Promise.resolve();
  private stop = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;

  constructor(private o: SyncOptions) {}

  // ------------------------------------------------------------ persistence ---
  async init() {
    const d = await vfs.readJSON<{ id?: string; name?: string; created?: string } | null>("sync/device.json", null);
    if (!d || !DEVICE_LOG.test(`${d.id ?? ""}.jsonl`)) {
      this.device = { id: hex(5), name: this.o.defaultName, created: nowIso() };
      await vfs.writeJSON("sync/device.json", this.device);
    } else this.device = d as SyncEngine["device"];
    this.state = { ...freshState(), ...(await vfs.readJSON<Partial<State>>("sync/state.json", {})) };
    this.hcache = await vfs.readJSON("sync/hashes.json", {});
    return this;
  }
  private saveState = () => vfs.writeJSON("sync/state.json", this.state);
  private saveHashes = () => vfs.writeJSON("sync/hashes.json", this.hcache);

  // ------------------------------------------------------------- data access ---
  items(kind: SKind): Promise<Entry[]> {
    return kind === "passage" ? store.passages() : store.items(kind);
  }
  saveItems(kind: SKind, items: Entry[]) {
    return kind === "passage" ? store.savePassages(items) : store.saveItems(kind, items);
  }
  private prefix = (kind: SKind) => (kind === "passage" ? "" : store.prefix(kind));

  // ------------------------------------------------------------------ clock ---
  private tick(): number {
    const ts = Math.max(Date.now(), Number(this.state.clock) + 1);
    this.state.clock = ts;
    return ts;
  }
  private observe(ts: number) {
    if (ts > this.state.clock) this.state.clock = ts;
  }
  resolve(key: string): string {
    return this.state.aliases[key] ?? key;
  }

  // ----------------------------------------------------------------- hashing ---
  async fileSha(rel: string): Promise<string> {
    const st = await vfs.stat(rel);
    if (!st) throw new NotFound(rel); // caller skips this item for now
    const c = this.hcache[rel];
    if (c && c[0] === st.size && c[1] === st.mtime) return c[2];
    const b = await vfs.readBlob(rel);
    if (!b) throw new NotFound(rel);
    const h = await sha1Bytes(new Uint8Array(await b.arrayBuffer()));
    this.hcache[rel] = [st.size, st.mtime, h];
    return h;
  }
  private async rememberFile(rel: string, sha: string) {
    const st = await vfs.stat(rel);
    if (st) this.hcache[rel] = [st.size, st.mtime, sha];
  }

  /** The item as other devices see it: no local ids or paths; files by content. */
  async normalize(kind: SKind, e: Entry, maps: UidMaps): Promise<[Record<string, unknown>, Record<string, string>, string]> {
    const rec: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) if (!LOCAL_ONLY.has(k)) rec[k] = v;
    if (kind === "attempt") rec.clip_uid = (maps.clip.get(e.clip_id as number) || e.clip_uid) ?? null;
    if (kind === "take" && e.passage_id != null) {
      const pu = maps.passage.get(e.passage_id as number) || e.passage_uid;
      if (pu) rec.passage_uid = pu;
    }
    const blobs: Record<string, string> = {};
    if (kind !== "passage")
      for (const [key] of FILE_KEYS) {
        const rel = e[key] as string | undefined;
        if (rel) blobs[key] = (await this.fileSha(rel)) + suffix(rel).toLowerCase();
      }
    return [rec, blobs, await digest([rec, blobs])];
  }

  private isBuiltinPassage(e: Entry) {
    return !!e.builtin || (e.id === 1 && String(e.text ?? "").trim() === NORTH_WIND.trim());
  }

  /** Give every item a global id (and fix duplicates, e.g. a copied item). */
  private async ensureUids() {
    for (const kind of KINDS) {
      const items = await this.items(kind);
      const seen = new Set<string>();
      let changed = false;
      for (const e of items) {
        let u = e.uid;
        if (typeof u !== "string" || !UID_OK.test(u) || seen.has(u)) {
          u = kind === "passage" && this.isBuiltinPassage(e) && !seen.has(BUILTIN_PASSAGE_UID) ? BUILTIN_PASSAGE_UID : hex(8);
          e.uid = u;
          changed = true;
        }
        seen.add(u as string);
      }
      if (changed) await this.saveItems(kind, items);
    }
  }

  // ------------------------------------------------------------- pool setup ---
  private async checkFolder(folder: string): Promise<PoolFs> {
    if (!folder || !folder.trim()) throw new SyncError("Choose a folder first.");
    const fs = this.o.host.open(folder.trim());
    const st = await fs.stat("").catch(() => null);
    if (!st || !st.dir) throw new SyncError("Can't open that folder. Choose it again.");
    return fs;
  }

  async inspect(folder: string) {
    const fs = await this.checkFolder(folder);
    const sub = await findPool(fs);
    const pool = sub != null ? await readPool(fs, sub) : null;
    const stfolder = await fs.stat(".stfolder").catch(() => null);
    let writable = true;
    try {
      const t = syncTmp(`vg-write-test-${hex(3)}`);
      await fs.write(t, enc.encode("ok"));
      await fs.remove(t);
    } catch {
      writable = false;
    }
    const label = this.o.host.label(folder);
    const out: Record<string, unknown> = {
      folder, folder_label: label, writable, syncthing_folder: stfolder ? label : null, has_pool: !!pool, pool: null,
    };
    if (sub != null && !pool) out.error = "There's a pool file here, but it isn't readable yet (still syncing?).";
    if (pool)
      out.pool = {
        id: pool.pool_id, name: pool.name ?? "", created: pool.created, created_by: pool.created_by ?? "",
        root: join(label, sub ?? ""), format: pool.format ?? 1, too_new: (pool.format ?? 1) > SYNC_FORMAT,
        devices: await this.poolDevices(fs, sub ?? ""), this_pool: pool.pool_id === this.state.pool_id,
      };
    return out;
  }

  async create(folder: string, poolName: string, deviceName?: string) {
    const fs = await this.checkFolder(folder);
    if ((await findPool(fs)) != null) throw new SyncError("That folder already has a Voice Garden sync pool — join it instead.");
    const visible = (await fs.list("")).filter((c) => !c.name.startsWith("."));
    const sub = visible.length ? POOL_SUBDIR : "";
    for (const d of ["log", "blobs", "devices"]) await fs.mkdirs(join(sub, d));
    await hideFromGallery(fs, sub);
    const name = (poolName || "").trim().slice(0, 80) || `${this.deviceName(deviceName)}'s Voice Garden`;
    const pool = {
      app: APP_ID, kind: "sync-pool", format: SYNC_FORMAT, pool_id: hex(8), name, created: nowIso(),
      created_by: this.deviceName(deviceName),
    };
    await writeAtomic(fs, join(sub, POOL_FILE), pool);
    await this.begin(folder, sub, pool, deviceName, true);
    return this.status();
  }

  async join(folder: string, deviceName?: string) {
    const fs = await this.checkFolder(folder);
    const sub = await findPool(fs);
    const pool = sub != null ? await readPool(fs, sub) : null;
    if (!pool || sub == null)
      throw new SyncError("No Voice Garden sync pool in that folder yet. Start one on your first computer, and wait for Syncthing to bring the folder here.");
    if ((pool.format ?? 1) > SYNC_FORMAT) throw new SyncError("That pool was made by a newer Voice Garden — update this app first.");
    await this.begin(folder, sub, pool, deviceName, false);
    return this.status();
  }

  deviceName(override?: string) {
    return (override || "").trim().slice(0, 60) || this.device.name || this.o.defaultName;
  }

  /** Run with the engine to ourselves (rounds wait; a running round stops at its next safe point). */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.mu.then(fn, fn);
    this.mu = p.catch(() => {});
    return p;
  }
  private control<T>(fn: () => Promise<T>): Promise<T> {
    this.stop = true;
    return this.exclusive(async () => {
      try {
        return await fn();
      } finally {
        this.stop = false;
      }
    });
  }

  private async begin(folder: string, sub: string, pool: { pool_id: string; name?: string }, deviceName: string | undefined, initialDone: boolean) {
    await this.control(async () => {
      if (deviceName && deviceName.trim()) {
        this.device.name = deviceName.trim().slice(0, 60);
        await vfs.writeJSON("sync/device.json", this.device);
      }
      this.state = {
        ...freshState(this.state.clock ?? 0), enabled: true, pool_id: pool.pool_id, pool_root: folder, pool_sub: sub,
        pool_name: pool.name ?? "", initial_done: initialDone, joined: nowIso(),
      };
      await this.saveState();
    });
    this.cardWritten = 0;
    this.nudge(0);
  }

  async leave() {
    await this.control(async () => {
      if (this.state.pool_root && this.state.pool_id) {
        try {
          await this.writeCard(this.o.host.open(this.state.pool_root), this.state.pool_sub, true);
        } catch {
          /* the folder may be gone */
        }
      }
      this.state = freshState(this.state.clock ?? 0);
      this.devicesCache = [];
      await this.saveState();
    });
    return this.status();
  }

  async setPaused(paused: boolean) {
    await this.control(async () => {
      if (this.state.pool_id) {
        this.state.enabled = !paused;
        await this.saveState();
      }
    });
    if (!paused) this.nudge(0);
    return this.status();
  }

  async renameDevice(name: string) {
    name = (name || "").trim().slice(0, 60);
    if (name) {
      this.device.name = name;
      await vfs.writeJSON("sync/device.json", this.device);
      this.cardWritten = 0;
      this.nudge(0);
    }
    return this.status();
  }

  async resolveHeld(action: "apply" | "restore") {
    await this.control(async () => {
      const held = [...(this.state.held ?? [])];
      if (action === "apply") this.state.allow_removals = true;
      else if (action === "restore") {
        for (const key of held) {
          const s = this.state.items[key];
          if (s) Object.assign(s, { rev: [-1, ""], h: null, restore: true });
        }
        this.state.offsets = {}; // re-read the logs; only those items change
      }
      this.state.held = [];
      await this.saveState();
    });
    this.nudge(0);
    return this.status();
  }

  // ------------------------------------------------------------------- loop ---
  /** Sync every INTERVAL_S while the app is open, and soon after changes. */
  start() {
    if (this.started) return;
    this.started = true;
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") this.nudge(0);
      });
    this.schedule(2000);
  }
  private schedule(ms: number) {
    if (!this.started) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.state.enabled) await this.syncOnce();
      if (!this.timer) this.schedule(INTERVAL_S * 1000);
    }, ms);
  }
  /** Run a round soon (debounced) — after the person changes something. */
  nudge(delaySeconds = 3) {
    this.schedule(Math.max(0, delaySeconds) * 1000);
  }

  syncOnce(): Promise<void> {
    return this.exclusive(async () => {
      if (!this.state.enabled) return;
      this.running = true;
      try {
        await this.round();
        this.state.last_error = null;
        this.state.last_sync = nowIso();
      } catch (e) {
        if (e instanceof Stopped) {
          /* paused or left mid-round */
        } else if (e instanceof SyncError) this.state.last_error = e.message;
        else {
          console.error("sync", e);
          this.state.last_error = `Sync hit a problem: ${e instanceof Error ? e.message : String(e)}`;
        }
      } finally {
        this.running = false;
        this.progress = {};
        await this.saveState();
        await this.saveHashes();
      }
    });
  }

  private async round() {
    const st = this.state;
    const fs = this.o.host.open(st.pool_root ?? "");
    const pool = await readPool(fs, st.pool_sub).catch(() => null);
    if (!pool)
      // never write into a folder we can't vouch for (removed share, permission taken back…)
      throw new SyncError(`Can't find the sync folder (${this.o.host.label(st.pool_root ?? "")}). Is the Syncthing folder still there? If you moved it, leave the pool and join again.`);
    if (pool.pool_id !== st.pool_id)
      throw new SyncError("The sync folder now holds a different pool. Sync is stopped so nothing mixes — leave this pool and join the right one.");
    if ((pool.format ?? 1) > SYNC_FORMAT) throw new SyncError("Another device upgraded the pool to a newer format — update Voice Garden here.");
    const sub = st.pool_sub;
    for (const d of ["log", "blobs", "devices"]) await fs.mkdirs(join(sub, d));
    await hideFromGallery(fs, sub);
    this.warnings = [];
    // after an update, read every log again from the start (see sync.py)
    const ver = String(this.o.appVersion());
    if (st.read_with !== ver) {
      st.offsets = {};
      st.read_with = ver;
    }
    if (st.initial_done) {
      await this.exportOut(fs, sub); // stamp local edits first, so a newer local edit wins
      await this.importIn(fs, sub);
    } else {
      await this.importIn(fs, sub); // joining: take the pool's versions first, then add what's new here
      await this.exportOut(fs, sub);
      st.initial_done = true;
    }
    const conflicts = (await fs.list(join(sub, "log"))).filter((f) => f.name.includes("sync-conflict"));
    if (conflicts.length)
      this.warnings.push(
        "Syncthing found conflicting copies of a change log — two devices may be sharing one sync identity (e.g. a copied data folder). On the copy, leave the pool and join again.");
    await this.writeCard(fs, sub);
  }

  // ----------------------------------------------------------------- export ---
  private async exportOut(fs: PoolFs, sub: string) {
    const st = this.state;
    const dev = this.device.id;
    const { snap, settings } = await locked(async () => {
      await this.ensureUids();
      const snap: Record<string, Entry[]> = {};
      for (const k of KINDS) snap[k] = clone(await this.items(k));
      const settings = { ...(await readSettings()) };
      await this.recognizeReturning(snap);
      return { snap, settings };
    });
    const uidMaps: UidMaps = {};
    for (const k of KINDS) uidMaps[k] = new Map(snap[k].map((e) => [e.id, e.uid as string]));
    const inUse = new Set<string>();
    for (const k of KINDS) for (const e of snap[k]) for (const [f] of FILE_KEYS) if (e[f]) inUse.add(e[f] as string);
    for (const rel of Object.keys(this.hcache)) if (!inUse.has(rel)) delete this.hcache[rel];
    const itemsState = st.items;
    const present = new Set<string>();
    const puts: [SKind, Entry, string, Record<string, unknown>, Record<string, string>, string][] = [];
    for (const kind of KINDS)
      for (const e of snap[kind]) {
        const key = `${kind}:${e.uid}`;
        present.add(key);
        let n;
        try {
          n = await this.normalize(kind, e, uidMaps);
        } catch (err) {
          if (err instanceof NotFound) continue; // its file is still being written / was just removed
          throw err;
        }
        const s = itemsState[key];
        if (s && !s.del && s.h === n[2]) continue;
        puts.push([kind, e, key, n[0], n[1], n[2]]);
      }

    let gone = Object.entries(itemsState)
      .filter(([k, s]) => !k.startsWith("settings:") && !s.del && !s.restore && !present.has(k)).map(([k]) => k);
    const held: string[] = [];
    if (gone.length && !st.allow_removals) {
      const count = (keys: string[]) => keys.reduce((m, k) => m.set(k.split(":")[0], (m.get(k.split(":")[0]) ?? 0) + 1), new Map<string, number>());
      const byKind = count(gone);
      const live = count(Object.entries(itemsState).filter(([k, s]) => !k.startsWith("settings:") && !s.del).map(([k]) => k));
      for (const [kind, n] of byKind)
        if (n >= MASS_REMOVAL_MIN && n > (live.get(kind) ?? 0) * 0.5) held.push(...gone.filter((k) => k.startsWith(kind + ":")));
    }
    st.held = held.sort();
    st.allow_removals = false;
    const heldSet = new Set(held);
    gone = gone.filter((k) => !heldSet.has(k));

    const log = join(sub, "log", `${dev}.jsonl`);
    const batch: Op[] = [];
    const updates: Record<string, ItemState> = {};
    const flush = async () => {
      if (!batch.length) return;
      await fs.append(log, enc.encode(batch.map((op) => JSON.stringify(op) + "\n").join("")));
      Object.assign(itemsState, updates);
      this.session.sent += batch.length;
      batch.length = 0;
      for (const k of Object.keys(updates)) delete updates[k];
      await this.saveState();
    };

    this.progress = { phase: "sending", done: 0, total: puts.length };
    for (const [kind, e, key, rec, blobs, h] of puts) {
      if (this.stop) {
        await flush();
        throw new Stopped();
      }
      try {
        for (const [fkey, name] of Object.entries(blobs)) await this.uploadBlob(fs, sub, e[fkey] as string, name);
      } catch (err) {
        if (err instanceof NotFound || err instanceof Defer) continue;
        throw err;
      }
      const ts = this.tick();
      batch.push({ v: 1, op: "put", kind, uid: e.uid as string, ts, dev, rec, blobs });
      updates[key] = { rev: [ts, dev], h, fp: await this.fingerprintOp(kind, { rec, blobs }) };
      (this.progress.done as number)++;
      if (batch.length >= BATCH) await flush();
    }
    for (const key of gone) {
      const [kind, ...rest] = key.split(":");
      const ts = this.tick();
      batch.push({ v: 1, op: "del", kind, uid: rest.join(":"), ts, dev });
      updates[key] = { rev: [ts, dev], del: true, fp: itemsState[key]?.fp };
    }
    for (const [name, value] of Object.entries(this.settingsOut(settings, uidMaps))) {
      const key = `settings:${name}`;
      const h = await digest(value);
      if (itemsState[key]?.h === h) continue;
      const ts = this.tick();
      batch.push({ v: 1, op: "set", kind: "settings", uid: name, ts, dev, value });
      updates[key] = { rev: [ts, dev], h };
    }
    await flush();
  }

  /** A vanished item came back under a new id (e.g. a pre-sync backup restored): give it its old id. */
  private async recognizeReturning(snap: Record<string, Entry[]>) {
    const itemsState = this.state.items;
    const present = new Set(KINDS.flatMap((k) => snap[k].map((e) => `${k}:${e.uid}`)));
    const gone = new Map<string, string[]>();
    for (const [key, s] of Object.entries(itemsState)) {
      if (key.startsWith("settings:") || s.del || s.restore || present.has(key) || !s.fp) continue;
      const g = `${key.split(":")[0]}\n${s.fp}`;
      gone.set(g, [...(gone.get(g) ?? []), key]);
    }
    if (!gone.size) return;
    for (const kind of KINDS) {
      let changed = false;
      for (const e of snap[kind]) {
        if (`${kind}:${e.uid}` in itemsState) continue;
        const keys = gone.get(`${kind}\n${(await this.fingerprintLocal(kind, e)) ?? ""}`);
        if (keys && keys.length) {
          e.uid = keys.pop()!.split(":").slice(1).join(":");
          changed = true;
        }
      }
      if (changed) {
        const live = await this.items(kind);
        const byId = new Map(snap[kind].map((e) => [e.id, e.uid]));
        for (const x of live) if (byId.has(x.id)) x.uid = byId.get(x.id);
        await this.saveItems(kind, live);
      }
    }
  }

  settingsOut(s: Record<string, unknown>, maps: UidMaps): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k of SYNCED_SETTINGS) {
      if (!(k in s)) continue;
      let v = s[k];
      if (k === "active_targets") v = ((v as number[]) || []).filter((i) => maps.target.has(i)).map((i) => maps.target.get(i));
      else if (k === "default_passage") v = maps.passage.get(v as number) ?? null;
      out[k] = v;
    }
    return out;
  }

  private async uploadBlob(fs: PoolFs, sub: string, rel: string, name: string) {
    const dir = join(sub, "blobs", name.slice(0, 2));
    const dest = join(dir, name);
    if (await fs.stat(dest)) return; // same content is already in the pool
    const b = await vfs.readBlob(rel);
    if (!b) throw new NotFound(rel);
    const bytes = new Uint8Array(await b.arrayBuffer());
    if ((await sha1Bytes(bytes)) !== stem(name)) {
      delete this.hcache[rel]; // changed since we looked; next round
      throw new Defer("file changed");
    }
    await fs.mkdirs(dir);
    const tmp = join(dir, syncTmp(`${name}.${hex(3)}`));
    await fs.write(tmp, bytes);
    await fs.replace(tmp, dest);
  }

  // ----------------------------------------------------------------- import ---
  private async readLogs(fs: PoolFs, sub: string): Promise<Op[]> {
    const ops: Op[] = [];
    const offsets = this.state.offsets;
    const files = (await fs.list(join(sub, "log"))).filter((f) => !f.dir).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const f of files) {
      const m = DEVICE_LOG.exec(f.name);
      if (!m) continue;
      const dev = m[1];
      let pos = Number(offsets[dev] ?? 0);
      const size = f.size;
      if (size < pos) pos = 0; // log was replaced — re-read it (changes are idempotent)
      if (size === pos) continue;
      const chunk = await fs.read(join(sub, "log", f.name), pos, size - pos);
      const end = chunk.lastIndexOf(0x0a);
      if (end < 0) continue; // only take complete lines
      for (const line of dec.decode(chunk.subarray(0, end + 1)).split("\n")) {
        if (!line.trim()) continue;
        try {
          const op = JSON.parse(line);
          if (SyncEngine.valid(op)) ops.push(op);
        } catch {
          /* a damaged line */
        }
      }
      offsets[dev] = pos + end + 1;
    }
    return ops;
  }

  static valid(op: unknown): op is Op {
    if (!op || typeof op !== "object" || Array.isArray(op)) return false;
    const o = op as Record<string, unknown>;
    if (!(((o.v as number) ?? 1) <= SYNC_FORMAT)) return false;
    if (!["put", "del", "set"].includes(o.op as string)) return false;
    if (!(KINDS.includes(o.kind as SKind) || (o.kind === "settings" && SYNCED_SETTINGS.includes(o.uid as string)))) return false;
    if (typeof o.uid !== "string" || !UID_OK.test(o.uid)) return false;
    if (!Number.isInteger(o.ts) || typeof o.dev !== "string") return false;
    if (o.op === "put") {
      if (!o.rec || typeof o.rec !== "object" || Array.isArray(o.rec)) return false;
      const b = o.blobs ?? {};
      if (typeof b !== "object" || Array.isArray(b)) return false;
      for (const [k, v] of Object.entries(b as Record<string, unknown>))
        if (!["audio", "original", "detail"].includes(k) || typeof v !== "string" || !BLOB_OK.test(v)) return false;
    }
    return true;
  }

  private async importIn(fs: PoolFs, sub: string) {
    const st = this.state;
    await locked(() => this.ensureUids());
    const ops = [...(st.pending ?? []), ...(await this.readLogs(fs, sub))];
    const latest = new Map<string, Op>();
    for (const op of ops) {
      this.observe(op.ts);
      const key = this.resolve(`${op.kind}:${op.uid}`);
      const cur = latest.get(key);
      if (!cur || revGt([op.ts, op.dev], [cur.ts, cur.dev])) latest.set(key, op);
    }
    const todo = [...latest].filter(([key, op]) => revGt([op.ts, op.dev], rev(st.items[key]?.rev))).map(([, op]) => op);
    todo.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.ts - b.ts || (a.dev < b.dev ? -1 : a.dev > b.dev ? 1 : 0));
    const pending: Op[] = [];
    const changedSettings = new Set<string>();
    const changedKinds = new Set<string>();
    this.progress = { phase: "receiving", done: 0, total: todo.length };
    for (let i = 0; i < todo.length; i += BATCH) {
      if (this.stop) {
        st.pending = [...pending, ...todo.slice(i)];
        throw new Stopped();
      }
      const chunk = todo.slice(i, i + BATCH);
      const have = await locked(async () => {
        const m = new Map<string, Entry>();
        for (const k of KINDS) for (const e of await this.items(k)) m.set(`${k}:${e.uid}`, e);
        return m;
      });
      const tmpfiles = new Map<string, Uint8Array>();
      const ready: Op[] = [];
      for (const op of chunk) {
        // copy files out of the pool before taking the data lock
        try {
          if (op.op === "put") {
            const local = have.get(this.resolve(`${op.kind}:${op.uid}`));
            for (const [fkey, name] of Object.entries(op.blobs ?? {})) {
              if (tmpfiles.has(name) || (local && (await this.localHas(local, fkey, name)))) continue;
              tmpfiles.set(name, await this.fetchBlob(fs, sub, name));
            }
          }
          ready.push(op);
        } catch (e) {
          if (e instanceof Defer) pending.push(op);
          else throw e;
        }
      }
      await locked(async () => {
        const tx = new Tx(this);
        for (const op of ready) {
          try {
            if (await this.apply(op, tx, fs, sub, tmpfiles)) {
              this.session.received++;
              this.dataRev++;
              changedKinds.add(op.kind);
              if (op.kind === "settings") changedSettings.add(op.uid);
            }
          } catch (e) {
            if (e instanceof Defer) pending.push(op);
            else throw e;
          }
        }
        await tx.commit();
      });
      (this.progress.done as number) += chunk.length;
      await this.saveState();
    }
    st.pending = pending;
    if (changedSettings.size) await this.o.onSettings?.(changedSettings);
    if (changedKinds.size) await this.o.onData?.(changedKinds);
  }

  private async localHas(local: Entry, fkey: string, name: string) {
    const rel = local[fkey] as string | undefined;
    if (!rel) return false;
    try {
      return (await this.fileSha(rel)) === stem(name);
    } catch (e) {
      if (e instanceof NotFound) return false;
      throw e;
    }
  }

  private async fetchBlob(fs: PoolFs, sub: string, name: string): Promise<Uint8Array> {
    const src = join(sub, "blobs", name.slice(0, 2), name);
    const st = await fs.stat(src);
    if (!st || st.dir) throw new Defer("files still arriving");
    const bytes = await fs.read(src);
    if ((await sha1Bytes(bytes)) !== stem(name)) throw new Defer("file only partly arrived");
    return bytes;
  }

  /** Same recording (audio bytes) or same passage text → same fingerprint. */
  private async fingerprintLocal(kind: SKind, e: Entry): Promise<string | null> {
    if (kind === "passage") {
      const t = String(e.text ?? "").trim();
      return t ? sha1Bytes(t) : null;
    }
    const rel = (e.original || e.audio) as string | undefined;
    if (!rel) return null;
    try {
      return await this.fileSha(rel);
    } catch (err) {
      if (err instanceof NotFound) return null;
      throw err;
    }
  }

  private async fingerprintOp(kind: string, op: { rec?: Record<string, unknown>; blobs?: Record<string, string> }): Promise<string | null> {
    if (kind === "passage") {
      const t = String(op.rec?.text ?? "").trim();
      return t ? sha1Bytes(t) : null;
    }
    const b = op.blobs ?? {};
    const name = b.original || b.audio;
    return name ? stem(name) : null;
  }

  /** Apply one newer change from another device. True if local data changed. */
  private async apply(op: Op, tx: Tx, fs: PoolFs, sub: string, tmpfiles: Map<string, Uint8Array>): Promise<boolean> {
    const itemsState = this.state.items;
    const kind = op.kind as SKind;
    const r: Rev = [op.ts, op.dev];
    if ((op.kind as string) === "settings") return this.applySetting(op, tx);
    const key = this.resolve(`${kind}:${op.uid}`);
    const uid = key.split(":").slice(1).join(":");
    const items = await tx.items(kind);
    let local = items.find((e) => e.uid === uid) ?? null;

    if (op.op === "del") {
      itemsState[key] = { rev: r, del: true, fp: itemsState[key]?.fp ?? null };
      if (!local) return false;
      await this.removeLocal(kind, local, tx, r);
      return true;
    }

    // ---- put (never let a stray local field — ids, file paths — in from outside)
    const rec: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(op.rec ?? {})) if (!LOCAL_ONLY.has(k)) rec[k] = v;
    const blobs = op.blobs ?? {};
    const fp = await this.fingerprintOp(kind, op);
    if (!local && fp) {
      // the same recording / passage is here but was never synced: adopt the pool's id
      for (const e of items) {
        if (`${kind}:${e.uid}` in itemsState) continue;
        if ((await this.fingerprintLocal(kind, e)) === fp) {
          this.rename(kind, e, uid, tx);
          local = e;
          break;
        }
      }
    }

    let clip: Entry | null = null;
    if (kind === "attempt") {
      clip = await tx.local("clip", rec.clip_uid);
      if (!clip) {
        const cs = itemsState[this.resolve(`clip:${rec.clip_uid}`)];
        if (cs?.del) {
          // its clip was removed: nothing to attach it to
          itemsState[key] = { rev: r, del: true };
          return false;
        }
        throw new Defer("waiting for its clip");
      }
    }

    const newId = local ? local.id : items.reduce((m, e) => Math.max(m, e.id), 0) + 1;
    const entry: Entry = { ...rec, id: newId, uid };
    if (clip) entry.clip_id = clip.id;
    if (kind === "take" && rec.passage_uid) {
      const p = await tx.local("passage", rec.passage_uid);
      if (p) entry.passage_id = p.id;
    }
    const prefix = this.prefix(kind);
    const placed = new Map<string, string>();
    for (const [fkey, dir, fmt] of FILE_KEYS) {
      const name = kind !== "passage" ? blobs[fkey] : undefined;
      const oldRel = local ? (local[fkey] as string | undefined) : undefined;
      if (!name) continue;
      if (oldRel && local && (await this.localHas(local, fkey, name))) {
        entry[fkey] = oldRel;
        continue;
      }
      const rel = `${prefix}${dir}/` + fmt(newId, suffix(name));
      let bytes = tmpfiles.get(name);
      if (bytes) tmpfiles.delete(name);
      if (!bytes && placed.has(name)) {
        const b = await vfs.readBlob(placed.get(name)!);
        bytes = b ? new Uint8Array(await b.arrayBuffer()) : undefined;
      }
      if (!bytes) bytes = await this.fetchBlob(fs, sub, name); // rare: not prefetched
      await vfs.write(rel, new Blob([bytes as Uint8Array<ArrayBuffer>], { type: rel.endsWith(".json") ? "application/json" : "" }));
      forgetFingerprint(rel);
      placed.set(name, rel);
      await this.rememberFile(rel, stem(name));
      if (oldRel && oldRel !== rel) {
        await vfs.remove(oldRel);
        forgetFingerprint(oldRel);
        delete this.hcache[oldRel];
      }
      entry[fkey] = rel;
    }
    if (local) items[items.indexOf(local)] = entry;
    else {
      items.push(entry);
      items.sort((a, b) => a.id - b.id);
    }
    tx.put(kind, items);
    const [, , h] = await this.normalize(kind, entry, await tx.uidMaps());
    itemsState[key] = { rev: r, h, fp };
    return true;
  }

  private async removeLocal(kind: SKind, e: Entry, tx: Tx, r: Rev) {
    const items = await tx.items(kind);
    let children: [Kind, Entry][] = [];
    if (kind === "clip") {
      const atts = await tx.items("attempt");
      const mine = atts.filter((a) => a.clip_id === e.id);
      children = mine.map((a) => ["attempt", a]);
      tx.put("attempt", atts.filter((a) => a.clip_id !== e.id));
      for (const a of mine) if (a.uid) this.state.items[`attempt:${a.uid}`] = { rev: r, del: true };
    }
    if (kind !== "passage") {
      await store.toTrash(kind, e, children); // restorable, like any removal
      for (const x of [e, ...children.map((c) => c[1])]) for (const [f] of FILE_KEYS) if (x[f]) delete this.hcache[x[f] as string];
    }
    tx.put(kind, items.filter((i) => i !== e));
    if (kind === "target") {
      const s = await tx.getSettings();
      const act = (s.active_targets as number[]) || [];
      if (act.includes(e.id)) {
        s.active_targets = act.filter((t) => t !== e.id);
        tx.settingsKeys.add("active_targets");
      }
    }
  }

  private rename(kind: SKind, e: Entry, newUid: string, tx: Tx) {
    const oldKey = `${kind}:${e.uid}`;
    const newKey = `${kind}:${newUid}`;
    e.uid = newUid;
    tx.dirty.add(kind);
    const st = this.state;
    if (oldKey in st.items) {
      st.items[newKey] = st.items[oldKey];
      delete st.items[oldKey];
    }
    st.aliases[oldKey] = newKey;
    for (const [a, t] of Object.entries(st.aliases)) if (t === oldKey) st.aliases[a] = newKey;
  }

  private async applySetting(op: Op, tx: Tx): Promise<boolean> {
    const name = op.uid;
    let value = op.value;
    const key = `settings:${name}`;
    const itemsState = this.state.items;
    if (name === "active_targets") {
      const ids: number[] = [];
      for (const u of (value as string[]) || []) {
        const t = await tx.local("target", u);
        if (t) ids.push(t.id);
        else if (!itemsState[this.resolve(`target:${u}`)]?.del) throw new Defer("waiting for a target voice");
      }
      value = ids;
    } else if (name === "default_passage" && value != null) {
      const p = await tx.local("passage", value);
      if (!p) {
        if (itemsState[this.resolve(`passage:${value}`)]?.del) {
          itemsState[key] = { rev: [op.ts, op.dev], h: null };
          return false;
        }
        throw new Defer("waiting for a passage");
      }
      value = p.id;
    }
    const s = await tx.getSettings();
    s[name] = value;
    tx.settingsKeys.add(name);
    const out = this.settingsOut(s, await tx.uidMaps());
    itemsState[key] = { rev: [op.ts, op.dev], h: await digest(out[name]) };
    return true;
  }

  // ------------------------------------------------------------- device cards ---
  private async writeCard(fs: PoolFs, sub: string, left = false) {
    if (!left && Date.now() - this.cardWritten < 300_000) {
      this.devicesCache = await this.poolDevices(fs, sub);
      return;
    }
    const card: Record<string, unknown> = {
      id: this.device.id, name: this.device.name || this.o.defaultName, platform: this.o.platform,
      app_version: this.o.appVersion(), last_seen: nowIso(),
    };
    if (left) card.left = nowIso();
    await writeAtomic(fs, join(sub, "devices", `${this.device.id}.json`), card);
    this.cardWritten = Date.now();
    this.devicesCache = await this.poolDevices(fs, sub);
  }

  private async poolDevices(fs: PoolFs, sub: string) {
    const out: Record<string, unknown>[] = [];
    const files = await fs.list(join(sub, "devices")).catch(() => [] as PoolEntry[]);
    for (const f of files.filter((x) => !x.dir && x.name.endsWith(".json") && !x.name.startsWith(".")).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const d = await readJsonAt(fs, join(sub, "devices", f.name));
      if (d && d.id) out.push({ ...d, me: d.id === this.device.id });
    }
    out.sort((a, b) => Number(!a.me) - Number(!b.me) || String(a.name ?? "").localeCompare(String(b.name ?? "")));
    return out;
  }

  // ------------------------------------------------------------------ status ---
  status() {
    const st = this.state;
    const held = st.held ?? [];
    const kinds: Record<string, number> = {};
    for (const k of held) kinds[k.split(":")[0]] = (kinds[k.split(":")[0]] ?? 0) + 1;
    return {
      set_up: !!st.pool_id,
      enabled: !!st.enabled,
      running: this.running,
      progress: this.progress,
      pool: st.pool_id
        ? { id: st.pool_id, name: st.pool_name, root: join(this.o.host.label(st.pool_root ?? ""), st.pool_sub), joined: st.joined }
        : null,
      device: { id: this.device.id, name: this.device.name || this.o.defaultName },
      suggested_name: this.o.defaultName,
      devices: st.pool_id ? this.devicesCache : [],
      last_sync: st.last_sync,
      last_error: st.last_error,
      warnings: this.warnings,
      waiting: (st.pending ?? []).length,
      held: { count: held.length, kinds },
      session: this.session,
      data_rev: this.dataRev,
    };
  }
}
