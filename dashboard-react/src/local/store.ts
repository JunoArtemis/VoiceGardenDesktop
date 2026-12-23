// The phone's counterpart of datastore.py: collections, trash, export/import and
// backups over the IndexedDB data folder (vfs.ts). The zip format is identical to
// the desktop's, so exports move freely between the two.
import { unzip, zip, type Unzipped, type Zippable } from "fflate";
import { sha1 } from "./decode";
import { backups, vfs } from "./vfs";

export const DATA_FORMAT = 1;
export const APP_ID = "voice-garden";

export type Kind = "take" | "target" | "lab" | "clip" | "attempt" | "answer" | "drill" | "log";
export type Entry = Record<string, unknown> & { id: number };

export const COLLECTIONS: Record<Exclude<Kind, "take" | "target">, [string, string]> = {
  lab: ["lab.json", "lab/"],
  clip: ["mimic_clips.json", "mimic/clips/"],
  attempt: ["mimic_attempts.json", "mimic/attempts/"],
  answer: ["convo_answers.json", "convo/answers/"],
  drill: ["drills.json", "drills/"],
  log: ["practice_log.json", "log/"],
};
const COLL_KINDS = Object.keys(COLLECTIONS) as (keyof typeof COLLECTIONS)[];
export const JSON_FILES = [
  "recordings.json", "targets.json", "settings.json", "passages.json",
  ...Object.values(COLLECTIONS).map((c) => c[0]),
];
export const DIRS = ["audio", "analysis", "originals", "targets", "lab", "mimic", "convo", "drills"];
const AUTO_BACKUPS_KEPT = 12;

export const NORTH_WIND =
  "The North Wind and the Sun were disputing which was the stronger, when a traveler came " +
  "along wrapped in a warm cloak. They agreed that the one who first succeeded in making the " +
  "traveler take his cloak off should be considered stronger than the other. Then the North " +
  "Wind blew as hard as he could, but the more he blew the more closely did the traveler fold " +
  "his cloak around him; and at last the North Wind gave up the attempt. Then the Sun shined " +
  "out warmly, and immediately the traveler took off his cloak. And so the North Wind was " +
  "obliged to confess that the Sun was the stronger of the two.";
const BUILTIN_PASSAGES = [{ id: 1, name: "The North Wind and the Sun", text: NORTH_WIND, builtin: true }];

const pad2 = (n: number) => String(n).padStart(2, "0");
const pad3 = (n: number) => String(n).padStart(3, "0");
export function nowIso(): string {
  // like Python's datetime.now().astimezone().isoformat(timespec="seconds")
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
    `${sign}${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)}`
  );
}
export const today = () => nowIso().slice(0, 10);
const nowStamp = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
};
const ext = (p: string) => {
  const i = p.lastIndexOf(".");
  return i > p.lastIndexOf("/") ? p.slice(i) : "";
};
const maxId = (xs: { id: number }[]) => xs.reduce((m, x) => Math.max(m, x.id), 0);

export class ImportError extends Error {}

/** One writer at a time (the desktop's _lock). */
let chain: Promise<unknown> = Promise.resolve();
export function locked<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

// content fingerprints of stored files, cached by path
const fpCache = new Map<string, string>();
export function forgetFingerprint(path: string) {
  fpCache.delete(path);
}

export const store = {
  // ---------------------------------------------------------------- basics ---
  async items(kind: Kind): Promise<Entry[]> {
    if (kind === "take") return vfs.readJSON<Entry[]>("recordings.json", []);
    if (kind === "target") return vfs.readJSON<Entry[]>("targets.json", []);
    return vfs.readJSON<Entry[]>(COLLECTIONS[kind][0], []);
  },
  async saveItems(kind: Kind, items: Entry[]): Promise<void> {
    if (kind === "take") return vfs.writeJSON("recordings.json", items);
    if (kind === "target") return vfs.writeJSON("targets.json", items);
    return vfs.writeJSON(COLLECTIONS[kind][0], items);
  },
  prefix(kind: Kind): string {
    if (kind === "take") return "";
    if (kind === "target") return "targets/";
    return COLLECTIONS[kind][1];
  },
  async passages(): Promise<Entry[]> {
    let p = await vfs.readJSON<Entry[] | null>("passages.json", null);
    if (p == null) {
      p = BUILTIN_PASSAGES.map((x) => ({ ...x }));
      await vfs.writeJSON("passages.json", p);
    }
    return p;
  },
  savePassages: (p: Entry[]) => vfs.writeJSON("passages.json", p),
  async hasUserData(): Promise<boolean> {
    for (const k of ["take", "target", ...COLL_KINDS] as Kind[]) if ((await store.items(k)).length) return true;
    return false;
  },

  // ---------------------------------------------------------- fingerprints ---
  async fingerprint(entry: Entry, files: (p: string) => Promise<Blob | null> = vfs.readBlob): Promise<string | null> {
    const rel = (entry.original || entry.audio) as string | undefined;
    if (!rel) return null;
    if (files === vfs.readBlob && fpCache.has(rel)) return fpCache.get(rel)!;
    const b = await files(rel);
    if (!b) return null;
    const fp = await sha1(b);
    if (files === vfs.readBlob) fpCache.set(rel, fp);
    return fp;
  },

  /** Copy one entry's files (from `files`) into the data folder under a new id. */
  async copyEntry(files: (p: string) => Promise<Blob | null>, entry: Entry, newId: number, prefix: string): Promise<Entry> {
    const out: Entry = { ...entry, id: newId };
    for (const [key, sub, name] of [
      ["audio", "audio", (e: string) => `${pad3(newId)}${e}`],
      ["original", "originals", (e: string) => `${pad3(newId)}${e}`],
      ["detail", "analysis", () => `${newId}.json`],
    ] as const) {
      const rel = entry[key] as string | undefined;
      if (!rel) continue;
      const b = await files(rel);
      if (!b) continue;
      const dest = `${prefix}${sub}/${name(ext(rel))}`;
      await vfs.write(dest, key === "detail" ? await b.text() : b);
      forgetFingerprint(dest);
      out[key] = dest;
    }
    return out;
  },

  // ----------------------------------------------------------------- trash ---
  async toTrash(kind: Kind, entry: Entry, children: [Kind, Entry][] = []): Promise<string> {
    const name = `${nowStamp()}-${kind}-${entry.id}`;
    const box = `.trash/${name}/`;
    const moveFiles = async (e: Entry) => {
      for (const key of ["audio", "original", "detail"]) {
        const rel = e[key] as string | undefined;
        if (rel && (await vfs.move(rel, box + rel))) forgetFingerprint(rel);
      }
    };
    await moveFiles(entry);
    for (const [, c] of children) await moveFiles(c);
    await vfs.writeJSON(box + "entry.json", { kind, entry, children: children.map(([k, c]) => ({ kind: k, entry: c })) });
    return name;
  },
  async listTrash() {
    const boxes = [...new Set((await vfs.list(".trash/")).filter((p) => p.endsWith("/entry.json")).map((p) => p.split("/")[1]))];
    boxes.sort().reverse();
    const out = [];
    for (const name of boxes) {
      const meta = await vfs.readJSON<{ kind: Kind; entry: Entry } | null>(`.trash/${name}/entry.json`, null);
      if (!meta) continue;
      const e = meta.entry;
      out.push({ name, kind: meta.kind, label: (e.label as string) || (e.name as string) || "", date: (e.date as string) || "", id: e.id });
    }
    return out;
  },
  async restoreFromTrash(name: string): Promise<Entry> {
    const box = `.trash/${name.split("/").pop()}/`;
    const meta = await vfs.readJSON<{ kind: Kind; entry: Entry; children?: { kind: Kind; entry: Entry }[] } | null>(box + "entry.json", null);
    if (!meta) throw new Error("No such item in the trash");
    const fromBox = (p: string) => vfs.readBlob(box + p);
    const { kind, entry } = meta;
    const items = await store.items(kind);
    const fp = await store.fingerprint(entry, fromBox);
    if (fp) {
      for (const i of items) {
        if ((await store.fingerprint(i)) === fp) {
          await vfs.clear(box);
          return i;
        }
      }
    }
    const newId = items.every((i) => i.id !== entry.id) ? entry.id : maxId(items) + 1;
    const restored = await store.copyEntry(fromBox, entry, newId, store.prefix(kind));
    items.push(restored);
    items.sort((a, b) => a.id - b.id);
    await store.saveItems(kind, items);
    for (const child of meta.children ?? []) {
      const ce = { ...child.entry };
      if (child.kind === "attempt") ce.clip_id = newId;
      const citems = await store.items(child.kind);
      citems.push(await store.copyEntry(fromBox, ce, maxId(citems) + 1, store.prefix(child.kind)));
      await store.saveItems(child.kind, citems);
    }
    await vfs.clear(box);
    return restored;
  },

  // ---------------------------------------------------------------- export ---
  async exportZip(appVersion: string): Promise<Blob> {
    const recs = await store.items("take");
    const tg = await store.items("target");
    const counts: Record<string, number> = { recordings: recs.length, targets: tg.length, passages: (await store.passages()).length };
    for (const k of COLL_KINDS) counts[k] = (await store.items(k)).length;
    const manifest = { app: APP_ID, format: DATA_FORMAT, app_version: appVersion, exported_at: nowIso(), counts };
    const enc = new TextEncoder();
    const files: Zippable = {
      "manifest.json": enc.encode(JSON.stringify(manifest, null, 2)),
      "recordings.json": enc.encode(JSON.stringify(recs, null, 2)),
      "targets.json": enc.encode(JSON.stringify(tg, null, 2)),
      "settings.json": enc.encode(JSON.stringify(await vfs.readJSON("settings.json", {}), null, 2)),
      "passages.json": enc.encode(JSON.stringify(await store.passages(), null, 2)),
    };
    for (const k of COLL_KINDS) files[COLLECTIONS[k][0]] = enc.encode(JSON.stringify(await store.items(k), null, 2));
    for (const p of await vfs.list()) {
      const top = p.split("/")[0];
      if (!DIRS.includes(top) || p.split("/").some((s) => s.startsWith("."))) continue;
      const b = await vfs.readBlob(p);
      if (!b) continue;
      // audio is already compressed — store it; deflate the JSON
      files[p] = [new Uint8Array(await b.arrayBuffer()), { level: p.endsWith(".json") ? 6 : 0 }];
    }
    const bytes = await new Promise<Uint8Array>((res, rej) => zip(files, { level: 6 }, (err, out) => (err ? rej(err) : res(out))));
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/zip" });
  },

  // --------------------------------------------------------------- backups ---
  async backup(label: string, appVersion: string): Promise<string> {
    const stem = `${label}-${nowStamp()}`;
    const have = new Set((await backups.list()).map((b) => b.name));
    let name = `${stem}.zip`;
    for (let n = 2; have.has(name); n++) name = `${stem}-${n}.zip`;
    await backups.put({ name, blob: await store.exportZip(appVersion), created: nowIso() });
    const autos = (await backups.list()).filter((b) => b.name.startsWith("auto-")).sort((a, b) => (a.created < b.created ? -1 : 1));
    for (const old of autos.slice(0, Math.max(0, autos.length - AUTO_BACKUPS_KEPT))) await backups.remove(old.name);
    return name;
  },
  async listBackups() {
    return (await backups.list())
      .sort((a, b) => (a.created < b.created ? 1 : -1))
      .map((b) => ({ name: b.name, bytes: b.blob.size, created: b.created, auto: b.name.startsWith("auto-") }));
  },

  // ---------------------------------------------------------------- import ---
  async openChecked(blob: Blob): Promise<{ files: Unzipped; manifest: Record<string, unknown> }> {
    let files: Unzipped;
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      files = await new Promise((res, rej) => unzip(bytes, (err, out) => (err ? rej(err) : res(out))));
    } catch {
      throw new ImportError("That file isn't a Voice Garden export (.zip).");
    }
    if (!files["manifest.json"]) throw new ImportError("That zip isn't a Voice Garden export (no manifest.json).");
    const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
    if (manifest.app !== APP_ID) throw new ImportError("That zip wasn't made by Voice Garden.");
    if ((manifest.format ?? 0) > DATA_FORMAT) throw new ImportError("That export is from a newer version of Voice Garden — update this app first.");
    for (const n of Object.keys(files)) {
      if (n.endsWith("/")) continue; // directory entries
      const parts = n.split("/");
      if (n.startsWith("/") || parts.includes("..") || (!DIRS.includes(parts[0]) && !JSON_FILES.includes(n) && n !== "manifest.json"))
        throw new ImportError(`Unexpected file in export: ${n}`);
    }
    return { files, manifest };
  },

  async importZip(blob: Blob, mode: "merge" | "replace", appVersion: string) {
    const { files, manifest } = await store.openChecked(blob);
    const had = await store.hasUserData();
    const backup = had ? await store.backup("auto-before-import", appVersion) : null;
    const result: Record<string, unknown> =
      mode === "replace" || !had ? { ...(await replaceFrom(files)), mode: "replace" } : { ...(await mergeFrom(files)), mode: "merge" };
    result.backup = backup;
    result.source_app_version = manifest.app_version ?? "";
    return result;
  },
};

const jsonOf = <T,>(files: Unzipped, name: string, fallback: T): T => {
  const f = files[name];
  if (!f) return fallback;
  try {
    return JSON.parse(new TextDecoder().decode(f)) as T;
  } catch {
    return fallback;
  }
};
const zipFiles = (files: Unzipped) => async (p: string) => (files[p] ? new Blob([files[p] as Uint8Array<ArrayBuffer>]) : null);

async function replaceFrom(files: Unzipped) {
  for (const j of JSON_FILES) await vfs.remove(j);
  for (const d of DIRS) await vfs.clear(d + "/");
  fpCache.clear();
  for (const [n, data] of Object.entries(files)) {
    if (n.endsWith("/") || n === "manifest.json") continue;
    const top = n.split("/")[0];
    if (DIRS.includes(top)) await vfs.write(n, n.endsWith(".json") ? new TextDecoder().decode(data) : new Blob([data as Uint8Array<ArrayBuffer>]));
    else if (JSON_FILES.includes(n)) await vfs.write(n, new TextDecoder().decode(data));
  }
  const count = async (k: Kind) => (await store.items(k)).length;
  return {
    added_recordings: await count("take"), added_targets: await count("target"), added_lab: await count("lab"),
    added_clips: await count("clip"), added_attempts: await count("attempt"), added_answers: await count("answer"),
    added_drills: await count("drill"), skipped: 0,
  };
}

async function mergeFrom(files: Unzipped) {
  const src = zipFiles(files);
  let addedR = 0;
  let addedT = 0;
  let skipped = 0;
  const chrono = (r: Entry) => [String(r.date ?? ""), String(r.created_at ?? ""), r.id] as const;
  // takes
  const recs = await store.items("take");
  const seen = new Set<string>();
  for (const r of recs) {
    const fp = await store.fingerprint(r);
    if (fp) seen.add(fp);
  }
  let nextId = maxId(recs) + 1;
  const incoming = jsonOf<Entry[]>(files, "recordings.json", []).sort((a, b) => {
    const [x, y] = [chrono(a), chrono(b)];
    return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : x[2] - y[2];
  });
  for (const r of incoming) {
    const fp = await store.fingerprint(r, src);
    if (fp && seen.has(fp)) {
      skipped++;
      continue;
    }
    recs.push(await store.copyEntry(src, r, nextId++, ""));
    if (fp) seen.add(fp);
    addedR++;
  }
  recs.sort((a, b) => a.id - b.id);
  await store.saveItems("take", recs);
  // target voices
  const tg = await store.items("target");
  const seenT = new Set<string>();
  for (const t of tg) {
    const fp = await store.fingerprint(t);
    if (fp) seenT.add(fp);
  }
  let nextT = maxId(tg) + 1;
  for (const t of jsonOf<Entry[]>(files, "targets.json", [])) {
    const fp = await store.fingerprint(t, src);
    if (fp && seenT.has(fp)) {
      skipped++;
      continue;
    }
    tg.push(await store.copyEntry(src, t, nextT++, "targets/"));
    if (fp) seenT.add(fp);
    addedT++;
  }
  await store.saveItems("target", tg);
  // reading passages (by text)
  const ps = await store.passages();
  const texts = new Set(ps.map((p) => String(p.text).trim()));
  let nextP = maxId(ps) + 1;
  for (const p of jsonOf<Entry[]>(files, "passages.json", [])) {
    const t = String(p.text ?? "").trim();
    if (t && !texts.has(t)) {
      ps.push({ id: nextP, name: (p.name as string) || `Passage ${nextP}`, text: p.text });
      texts.add(t);
      nextP++;
    }
  }
  await store.savePassages(ps);
  // the other collections (+ attempts re-linked to their clips' new ids)
  const clipIds = new Map<number, number>();
  const added: Record<string, number> = { lab: 0, clip: 0, attempt: 0, answer: 0, drill: 0, log: 0 };
  const logKey = (e: Entry) =>
    e.uid ? `uid:${e.uid}` : "log:" + JSON.stringify([e.kind ?? null, e.date ?? null, e.name ?? null, e.created_at ?? null, e.device ?? null]);
  for (const kind of COLL_KINDS) {
    const items = await store.items(kind);
    const seenK = new Set<string>();
    for (const i of items) {
      const fp = (await store.fingerprint(i)) ?? (kind === "log" ? logKey(i) : null);
      if (fp) seenK.add(fp);
    }
    let nextK = maxId(items) + 1;
    for (let e of jsonOf<Entry[]>(files, COLLECTIONS[kind][0], [])) {
      if (kind === "attempt") {
        if (!clipIds.has(e.clip_id as number)) continue;
        e = { ...e, clip_id: clipIds.get(e.clip_id as number) };
      }
      const fp = (await store.fingerprint(e, src)) ?? (kind === "log" ? logKey(e) : null);
      if (fp && seenK.has(fp)) {
        if (kind === "clip") {
          let mapped = e.id;
          for (const i of items) if ((await store.fingerprint(i)) === fp) { mapped = i.id; break; }
          clipIds.set(e.id, mapped);
        }
        skipped++;
        continue;
      }
      if (kind === "clip") clipIds.set(e.id, nextK);
      items.push(await store.copyEntry(src, e, nextK++, COLLECTIONS[kind][1]));
      if (fp) seenK.add(fp);
      added[kind]++;
    }
    await store.saveItems(kind, items);
  }
  return {
    added_recordings: addedR, added_targets: addedT, added_lab: added.lab, added_clips: added.clip,
    added_attempts: added.attempt, added_answers: added.answer, added_drills: added.drill, added_log: added.log, skipped,
  };
}
