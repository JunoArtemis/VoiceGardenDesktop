// A "phone" for scripts/test_sync.py --phone: the phone's own sync engine
// (src/local/sync.ts) and data store, run in Node with an in-memory IndexedDB, and
// the pool reached through a real folder on disk. The Python test drives it with one
// JSON command per line on stdin and reads one JSON answer per line on stdout.
//
//   esbuild scripts/sync-peer.ts --bundle --platform=node --format=esm --outfile=…
import "fake-indexeddb/auto";
import { mkdirSync, promises as fsp, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { store, type Entry, type Kind } from "../src/local/store";
import { settings, writeSettings } from "../src/local/settings";
import { vfs } from "../src/local/vfs";
import { KINDS, SyncEngine, type PoolFs, type PoolHost } from "../src/local/sync";

const diskHost: PoolHost = {
  label: (folder) => folder,
  open(folder: string): PoolFs {
    const p = (rel: string) => join(folder, rel);
    return {
      async stat(rel) {
        try {
          const s = statSync(p(rel));
          return { dir: s.isDirectory(), size: s.size };
        } catch {
          return null;
        }
      },
      async list(rel) {
        const out = [];
        for (const d of await fsp.readdir(p(rel), { withFileTypes: true })) {
          const s = statSync(join(p(rel), d.name));
          out.push({ name: d.name, dir: s.isDirectory(), size: s.size });
        }
        return out;
      },
      async read(rel, offset = 0, length) {
        const buf = await fsp.readFile(p(rel));
        return new Uint8Array(buf.subarray(offset, length == null ? undefined : offset + length));
      },
      write: (rel, data) => fsp.writeFile(p(rel), data),
      append: (rel, data) => fsp.appendFile(p(rel), data),
      async mkdirs(rel) {
        mkdirSync(p(rel), { recursive: true });
      },
      remove: (rel) => fsp.rm(p(rel), { force: true }),
      replace: (from, to) => fsp.rename(p(from), p(to)),
    };
  },
};

let version = "test";
const eng = new SyncEngine({
  host: diskHost, appVersion: () => version, platform: "Android", defaultName: "phone",
  onSettings: (keys) => void settingsChanged.push([...keys]),
});
const settingsChanged: string[][] = [];
const realValid = SyncEngine.valid;

const items = (kind: string) => (kind === "passage" ? store.passages() : store.items(kind as Kind));
const save = (kind: string, xs: Entry[]) => (kind === "passage" ? store.savePassages(xs) : store.saveItems(kind as Kind, xs));
const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

const commands: Record<string, (a: Record<string, any>) => Promise<unknown>> = {
  async add({ kind, audio, fields }) {
    const xs = await store.items(kind);
    const id = xs.reduce((m, e) => Math.max(m, e.id), 0) + 1;
    const pre = store.prefix(kind);
    const a = `${pre}audio/${String(id).padStart(3, "0")}.webm`;
    const d = `${pre}analysis/${id}.json`;
    await vfs.write(a, new Blob([audio ? b64(audio) : crypto.getRandomValues(new Uint8Array(4000))]));
    await vfs.write(d, JSON.stringify({ frames: [1, 2, id] }));
    const e = { id, audio: a, detail: d, pitch: { mean: 180 }, ...fields };
    xs.push(e);
    await store.saveItems(kind, xs);
    return e;
  },
  async edit({ kind, id, fields }) {
    const xs = await items(kind);
    for (const e of xs) if (e.id === id) Object.assign(e, fields);
    await save(kind, xs);
  },
  async trash({ kind, id }) {
    const xs = await store.items(kind);
    const e = xs.find((i) => i.id === id)!;
    let children: [Kind, Entry][] = [];
    if (kind === "clip") {
      const atts = await store.items("attempt");
      children = atts.filter((a) => a.clip_id === id).map((a) => ["attempt", a]);
      await store.saveItems("attempt", atts.filter((a) => a.clip_id !== id));
    }
    await store.toTrash(kind, e, children);
    await store.saveItems(kind, xs.filter((i) => i.id !== id));
  },
  items: ({ kind }) => items(kind),
  save_items: ({ kind, items: xs }) => save(kind, xs),
  settings: () => settings(),
  async put_settings({ values }) {
    await writeSettings({ ...(await settings()), ...values });
  },
  async sync() {
    await eng.syncOnce();
    return eng.status();
  },
  status: async () => eng.status(),
  state: async () => eng.state,
  settings_changed: async () => settingsChanged,
  inspect: ({ folder }) => eng.inspect(folder),
  create: ({ folder, name }) => eng.create(folder, name),
  join: ({ folder }) => eng.join(folder),
  leave: () => eng.leave(),
  pause: ({ paused }) => eng.setPaused(paused),
  held: ({ action }) => eng.resolveHeld(action),
  rename: ({ name }) => eng.renameDevice(name),
  file_sha: ({ rel }) => eng.fileSha(rel),
  async set_version({ v }) {
    version = v;
  },
  async skip_kind({ kind }) {
    // pretend to be an older version that doesn't know `kind` yet
    SyncEngine.valid = kind ? ((op: unknown) => realValid(op) && (op as { kind: string }).kind !== kind) as typeof realValid : realValid;
  },
  async view() {
    const maps: Record<string, Map<number, string>> = {};
    for (const k of KINDS) maps[k] = new Map((await items(k)).map((e) => [e.id, e.uid as string]));
    const out: Record<string, unknown> = {};
    for (const k of KINDS) {
      const rows = [];
      for (const e of await items(k)) {
        const [rec, blobs] = await eng.normalize(k, e, maps);
        rows.push([e.uid ?? null, rec, blobs]);
      }
      out[k] = rows;
    }
    out.settings = eng.settingsOut(await settings(), maps);
    return out;
  },
  async files_ok() {
    const missing = [];
    for (const k of KINDS.slice(1))
      for (const e of await store.items(k as Kind))
        for (const f of ["audio", "original", "detail"]) if (e[f] && !(await vfs.exists(e[f] as string))) missing.push(`${k} #${e.id} ${e[f]}`);
    return missing;
  },
  list_trash: () => store.listTrash(),
  restore_from_trash: ({ name }) => store.restoreFromTrash(name),
};

await eng.init();
await store.passages();
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const { cmd, args } = JSON.parse(line);
  try {
    const result = await commands[cmd](args ?? {});
    process.stdout.write(JSON.stringify({ ok: true, result: result ?? null }) + "\n");
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: e instanceof Error ? `${e.name}: ${e.message}\n${e.stack}` : String(e) }) + "\n");
  }
}
