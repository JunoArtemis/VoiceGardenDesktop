// The phone's stand-in for server.py: the same routes, answered in the page from
// the IndexedDB data folder, with analysis by the WebAssembly engine. install.ts
// routes the app's own fetch() calls here, so the screens work unchanged.
//
// Not here yet: speech-to-text (phase 5) answers "not on this device", and the
// screens hide it. Sync runs only inside the Android app (it needs the folder picker).
import * as engine from "../engine";
import { setMediaUrl } from "../media";
import { ANALYSIS_RATE, decodeMono, DecodeError, encodeWav } from "./decode";
import { claudeAnalyze, claudeConverse, claudeStatus, CoachError, setClaudeKey } from "./coach";
import { androidPoolHost, isNative, pickPoolFolder, scheduleReminders } from "./native";
import { SyncEngine, SyncError } from "./sync";
import { DEFAULT_SETTINGS, settings, writeSettings } from "./settings";
import { COLLECTIONS, ImportError, forgetFingerprint, locked, nowIso, store, today, type Entry, type Kind } from "./store";
import { backups, vfs } from "./vfs";

export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
const ANALYSIS_VERSION = 2;
const REGISTER_VERSION = 3;
const DEFAULT_REGISTER_FLOOR = 165.0;
const FORMANT_CEILING = 5500.0;
const FLOOR_RANGE = [100, 250];
const MAX_CLIP_S = 30.0;
const PLAYABLE = [".mp3", ".wav", ".m4a", ".mp4", ".aac", ".ogg", ".oga", ".opus", ".webm", ".flac"];

const API_MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-4-5-20251001"];

export class HttpError extends Error {
  constructor(public status: number, public detail: string) {
    super(detail);
  }
}
const ok = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// --------------------------------------------------------------- settings ---
async function floor(): Promise<number> {
  const f = Number((await settings()).register_floor);
  return Number.isFinite(f) ? f : DEFAULT_REGISTER_FLOOR;
}

async function putSettings(body: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) if (k in DEFAULT_SETTINGS && k !== "register_floor_custom") b[k] = v;
  if ("register_floor" in b) {
    const fl = Math.round(Number(b.register_floor));
    if (!Number.isFinite(fl)) throw new HttpError(400, "register_floor must be a number");
    if (fl < FLOOR_RANGE[0] || fl > FLOOR_RANGE[1]) throw new HttpError(400, `register_floor must be between ${FLOOR_RANGE[0]} and ${FLOOR_RANGE[1]} Hz`);
    b.register_floor = fl;
    b.register_floor_custom = true;
  }
  if ("convo_custom_prompts" in b) {
    if (!Array.isArray(b.convo_custom_prompts)) throw new HttpError(400, "convo_custom_prompts must be a list");
    b.convo_custom_prompts = (b.convo_custom_prompts as unknown[]).map((x) => String(x).trim().slice(0, 400)).filter(Boolean).slice(0, 500);
  }
  for (const k of ["claude_enabled", "claude_auto", "stt_enabled", "monitor_nudges"]) if (k in b) b[k] = !!b[k];
  if ("goals" in b) {
    const g = b.goals;
    if (!Array.isArray(g) || g.length > 50 || !g.every((x) => x && typeof x === "object")) throw new HttpError(400, "goals must be a list of objects");
    if (JSON.stringify(g).length > 20000) throw new HttpError(400, "goals are too large");
  }
  if ("practice_targets" in b && (typeof b.practice_targets !== "object" || Array.isArray(b.practice_targets)))
    throw new HttpError(400, "practice_targets must be an object");
  if ("monitor_nudge_minutes" in b) b.monitor_nudge_minutes = Math.max(1, Math.min(30, Math.trunc(Number(b.monitor_nudge_minutes) || 2)));
  if ("reminder_time" in b) {
    const rt = String(b.reminder_time || "");
    if (rt && !/^\d\d:\d\d$/.test(rt)) throw new HttpError(400, "reminder_time must be HH:MM");
    b.reminder_time = rt;
  }
  if ("claude_api_model" in b && !API_MODELS.includes(String(b.claude_api_model))) throw new HttpError(400, "Unknown Claude model");
  if ("reminder_time" in b) setTimeout(() => refreshReminder().catch(() => {}), 0);
  return locked(async () => {
    const before = await floor();
    const merged = { ...(await settings()), ...b };
    await writeSettings(merged);
    if (merged.register_floor !== before) return { ...merged, refreshed: await refreshRegisters(Number(merged.register_floor)) };
    return merged;
  });
}

/** Android: the daily reminder for the next week, skipping today once the daily is done. */
async function refreshReminder() {
  const t = today();
  const doneToday = (await store.items("log")).some((e) => e.kind === "routine" && e.date === t && (e.data as { daily?: boolean })?.daily);
  await scheduleReminders(String((await settings()).reminder_time || ""), doneToday);
}

// --------------------------------------------------------------- analysis ---
const ALL_KINDS: Kind[] = ["take", "target", "lab", "clip", "attempt", "answer", "drill"];
const pad3 = (n: number) => String(n).padStart(3, "0");
const REANALYSIS = { running: false, done: 0, total: 0, failed: 0, version: ANALYSIS_VERSION, task: "analysis" };

function extFor(name: string, type: string): string {
  const m = /\.[A-Za-z0-9]+$/.exec(name);
  if (m && PLAYABLE.includes(m[0].toLowerCase())) return m[0].toLowerCase();
  if (type.includes("webm")) return ".webm";
  if (type.includes("ogg")) return ".ogg";
  if (type.includes("mp4") || type.includes("aac") || type.includes("m4a")) return ".m4a";
  if (type.includes("mpeg")) return ".mp3";
  if (type.includes("wav")) return ".wav";
  return m ? m[0].toLowerCase() : ".webm";
}

/** analyze.analyze_into: measure, store the audio + detail, return the entry. */
async function analyzeInto(
  audio: Blob,
  filename: string,
  id: number,
  prefix: string,
  fl: number,
  samples?: Float64Array,
): Promise<Entry> {
  let x: Float64Array;
  try {
    x = samples ?? (await decodeMono(audio, filename));
  } catch (e) {
    throw new HttpError(422, e instanceof Error ? e.message : String(e));
  }
  if (x.length / ANALYSIS_RATE < 1.0) throw new HttpError(422, "That clip is shorter than a second — record a sentence or two.");
  let res: engine.TakeAnalysis;
  try {
    res = await engine.analyzeTake(x, ANALYSIS_RATE, fl);
  } catch (e) {
    throw new HttpError(500, `Analysis failed: ${e instanceof Error ? e.message : e}`);
  }
  const audioPath = `${prefix}audio/${pad3(id)}${extFor(filename, audio.type)}`;
  const detailPath = `${prefix}analysis/${id}.json`;
  await vfs.write(audioPath, audio);
  forgetFingerprint(audioPath);
  await vfs.write(detailPath, JSON.stringify(res.detail));
  return { id, source_file: filename, audio: audioPath, detail: detailPath, ...res.metrics, register: res.register };
}

function needsRegisterRefresh(e: Entry, fl: number) {
  const reg = (e.register as { v?: number; floor_hz?: number } | undefined) ?? {};
  return !!e.detail && (reg.v !== REGISTER_VERSION || reg.floor_hz !== fl);
}

/** Recompute register numbers from stored pitch frames (no audio) for a new floor. */
async function refreshRegisters(fl?: number): Promise<number> {
  fl = fl ?? (await floor());
  let n = 0;
  for (const kind of ALL_KINDS) {
    const items = await store.items(kind);
    let changed = false;
    for (const e of items) {
      if (!needsRegisterRefresh(e, fl)) continue;
      const detail = await vfs.readJSON<Record<string, any> | null>(e.detail as string, null);
      if (!detail) continue;
      const spans: [number, number][] = (detail.phrases ?? []).map((p: { start: number; end: number }) => [p.start, p.end]);
      const fr = detail.frames ?? {};
      const { phrases, headline } = await engine.registerFromFrames(fr.t ?? [], fr.hz ?? [], spans, fl);
      Object.assign(detail, { register_floor_hz: fl, phrases, summary: headline });
      await vfs.write(e.detail as string, JSON.stringify(detail));
      e.register = headline;
      changed = true;
      n++;
    }
    if (changed) await store.saveItems(kind, items);
  }
  return n;
}

// ------------------------------------------------------------- collections ---
/** Give the screens playable URLs for every audio file in a list. */
async function expose<T extends Entry[]>(items: T): Promise<T> {
  for (const e of items) {
    for (const key of ["audio", "original"]) {
      const p = e[key] as string | undefined;
      if (!p) continue;
      const b = await vfs.readBlob(p);
      if (b) setMediaUrl(p, URL.createObjectURL(b));
    }
  }
  return items;
}
const exposedOnce = new Set<string>();
async function exposeNew<T extends Entry[]>(items: T): Promise<T> {
  // object URLs are made once per file; later lists reuse them
  const fresh = items.filter((e) => [e.audio, e.original].some((p) => typeof p === "string" && !exposedOnce.has(p as string)));
  await expose(fresh as Entry[]);
  for (const e of fresh) for (const p of [e.audio, e.original]) if (typeof p === "string") exposedOnce.add(p);
  return items;
}
const list = async (kind: Kind) => exposeNew(await store.items(kind));

function file(form: FormData): File {
  const f = form.get("file") as unknown;
  if (!(f instanceof Blob) || f.size === 0) throw new HttpError(400, "The uploaded file is empty.");
  return f instanceof File ? f : new File([f], "recording.webm", { type: (f as Blob).type });
}
const field = (form: FormData, k: string, d = "") => String(form.get(k) ?? d);
const stem = (name: string) => name.replace(/\.[^.]*$/, "") || "clip";

async function addTo(kind: Kind, audio: Blob, filename: string, fields: Record<string, unknown>, samples?: Float64Array) {
  return locked(async () => {
    const items = await store.items(kind);
    const id = items.reduce((m, i) => Math.max(m, i.id), 0) + 1;
    const entry = await analyzeInto(audio, filename, id, store.prefix(kind), await floor(), samples);
    Object.assign(entry, { date: today(), created_at: nowIso(), ...fields });
    items.push(entry);
    await store.saveItems(kind, items);
    await exposeNew([entry]);
    return entry;
  });
}

async function find(kind: Kind, id: number) {
  const e = (await store.items(kind)).find((i) => i.id === id);
  if (!e) throw new HttpError(404, "Not found");
  return e;
}

async function patch(kind: Kind, id: number, body: Record<string, unknown>, keys: string[]) {
  return locked(async () => {
    const items = await store.items(kind);
    const e = items.find((i) => i.id === id);
    if (!e) throw new HttpError(404, "Not found");
    for (const k of keys) if (k in body) e[k] = String(body[k]);
    await store.saveItems(kind, items);
    return e;
  });
}

async function trash(kind: Kind, id: number, childrenKind?: Kind) {
  return locked(async () => {
    const items = await store.items(kind);
    const e = items.find((i) => i.id === id);
    if (!e) throw new HttpError(404, "Not found");
    let children: [Kind, Entry][] = [];
    if (childrenKind) {
      const kids = await store.items(childrenKind);
      children = kids.filter((c) => c.clip_id === id).map((c) => [childrenKind, c]);
      await store.saveItems(childrenKind, kids.filter((c) => c.clip_id !== id));
    }
    await store.toTrash(kind, e, children);
    await store.saveItems(kind, items.filter((i) => i.id !== id));
    return { deleted: id };
  });
}

// ------------------------------------------------------------ practice log ---
const LOG_KINDS = ["routine", "practice", "checkin", "monitor"];
function logFields(body: Record<string, unknown>) {
  const kind = String(body.kind ?? "");
  if (!LOG_KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${LOG_KINDS.join(", ")}`);
  const data = body.data ?? {};
  if (typeof data !== "object" || Array.isArray(data) || JSON.stringify(data).length > 20000) throw new HttpError(400, "data must be a small object");
  const date = String(body.date || today()).slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw new HttpError(400, "date must be YYYY-MM-DD");
  return { kind, name: String(body.name ?? "").slice(0, 80), date, dur_s: Math.round(Math.max(0, Math.min(86400, Number(body.dur_s) || 0)) * 10) / 10, data };
}

// -------------------------------------------------------------- passages ---
async function passageList() {
  return { passages: await store.passages(), default_id: (await settings()).default_passage };
}
function passageBody(b: Record<string, unknown>): [string, string] {
  const name = String(b.name ?? "").trim();
  const text = String(b.text ?? "").trim();
  if (!text) throw new HttpError(400, "A passage needs some text to read.");
  return [name || text.slice(0, 40), text];
}

// ---------------------------------------------------------------- live tab ---
let liveCeiling = { value: FORMANT_CEILING, at: 0 };
async function ceilingForLive(): Promise<number> {
  if (Date.now() - liveCeiling.at < 60000) return liveCeiling.value;
  const counts = new Map<number, number>();
  for (const r of (await store.items("take")).slice(-20)) {
    const c = Number((r.formants as { ceiling_hz?: number } | undefined)?.ceiling_hz);
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let best = FORMANT_CEILING;
  let n = 0;
  for (const [c, k] of counts) if (k > n) [best, n] = [c, k];
  liveCeiling = { value: best, at: Date.now() };
  return best;
}

// ----------------------------------------------------------------- router ---
type Handler = (req: Request, m: string[], url: URL) => Promise<Response | unknown>;
const routes: [string, RegExp, Handler][] = [];
const on = (method: string, pattern: string, h: Handler) =>
  routes.push([method, new RegExp("^" + pattern.replace(/\{[a-z_]+\}/g, "([^/]+)") + "$"), h]);
const num = (s: string) => {
  const n = Number(s);
  if (!Number.isInteger(n)) throw new HttpError(422, "bad id");
  return n;
};
const body = async (req: Request) => {
  try {
    return (await req.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
};

on("GET", "health", async () => ({ ok: true, local: true, data_dir: "this device", backups_dir: "this device", app_version: APP_VERSION, engine: await engine.engineVersion() }));
on("GET", "reanalysis", async () => REANALYSIS);
on("GET", "settings", () => settings());
on("PUT", "settings", async (req) => putSettings(await body(req)));

// takes
on("GET", "recordings", () => list("take"));
on("POST", "recordings", async (req) => {
  const form = await req.formData();
  const f = file(form);
  return locked(async () => {
    const recs = await store.items("take");
    const id = recs.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    const fl = Number(form.get("floor")) || (await floor());
    const entry = await analyzeInto(f, f.name, id, "", fl);
    Object.assign(entry, {
      label: field(form, "label").trim() || "practice",
      note: field(form, "note").trim(),
      date: field(form, "date") || today(),
      created_at: nowIso(),
    });
    if (form.get("passage_id") != null && form.get("passage_id") !== "") {
      entry.passage_id = Number(form.get("passage_id"));
      entry.passage_name = field(form, "passage_name").trim();
    }
    recs.push(entry);
    recs.sort((a, b) => a.id - b.id);
    await store.saveItems("take", recs);
    await exposeNew([entry]);
    const s = await settings();
    if (s.claude_enabled && s.claude_auto) claudeAnalyze(entry.id).catch(() => {});
    return entry;
  });
});
on("PATCH", "recordings/{id}", async (req, m) => {
  const b = await body(req);
  return locked(async () => {
    const recs = await store.items("take");
    const e = recs.find((r) => r.id === num(m[1]));
    if (!e) throw new HttpError(404, "No such recording");
    for (const k of ["label", "note", "date"]) if (k in b) e[k] = String(b[k]);
    await store.saveItems("take", recs);
    return e;
  });
});
on("DELETE", "recordings/{id}", (_r, m) => trash("take", num(m[1])));

// target voices
on("GET", "targets", () => list("target"));
on("POST", "targets", async (req) => {
  const form = await req.formData();
  const f = file(form);
  return locked(async () => {
    const targets = await store.items("target");
    const id = targets.reduce((x, t) => Math.max(x, t.id), 0) + 1;
    const entry = await analyzeInto(f, f.name, id, "targets/", await floor());
    Object.assign(entry, { name: field(form, "name").trim() || `Target ${id}`, note: field(form, "note").trim(), date: today() });
    targets.push(entry);
    await store.saveItems("target", targets);
    const s = await settings();
    const active = (s.active_targets as number[]) ?? [];
    if (!active.includes(id)) await writeSettings({ ...s, active_targets: [...active, id] });
    await exposeNew([entry]);
    return entry;
  });
});
on("PATCH", "targets/{id}", async (req, m) => patch("target", num(m[1]), await body(req), ["name", "note"]));
on("DELETE", "targets/{id}", async (_r, m) => {
  const id = num(m[1]);
  const res = await trash("target", id);
  const s = await settings();
  await writeSettings({ ...s, active_targets: ((s.active_targets as number[]) ?? []).filter((t) => t !== id) });
  return res;
});

// Analyze tab
on("GET", "lab", () => list("lab"));
on("POST", "lab", async (req) => {
  const form = await req.formData();
  const f = file(form);
  return addTo("lab", f, f.name, { name: field(form, "name").trim() || stem(f.name), note: field(form, "note").trim() });
});
on("PATCH", "lab/{id}", async (req, m) => patch("lab", num(m[1]), await body(req), ["name", "note"]));
on("DELETE", "lab/{id}", (_r, m) => trash("lab", num(m[1])));
on("POST", "lab/{id}/to-target", async (_r, m) => {
  const src = await find("lab", num(m[1]));
  return locked(async () => {
    const targets = await store.items("target");
    const id = targets.reduce((x, t) => Math.max(x, t.id), 0) + 1;
    const entry = await store.copyEntry(vfs.readBlob, src, id, "targets/");
    delete entry.uid;
    entry.name = (src.name as string) || `Target ${id}`;
    targets.push(entry);
    await store.saveItems("target", targets);
    const s = await settings();
    await writeSettings({ ...s, active_targets: [...((s.active_targets as number[]) ?? []), id] });
    await exposeNew([entry]);
    return entry;
  });
});

// Mimic
on("GET", "mimic/clips", () => list("clip"));
on("POST", "mimic/clips", async (req) => {
  const form = await req.formData();
  const f = file(form);
  const start = form.get("start") != null && form.get("start") !== "" ? Number(form.get("start")) : null;
  const end = form.get("end") != null && form.get("end") !== "" ? Number(form.get("end")) : null;
  if (start != null && end != null && end - start > MAX_CLIP_S + 0.05)
    throw new HttpError(400, `Clips can be at most ${MAX_CLIP_S} seconds — choose a shorter section.`);
  let x: Float64Array;
  try {
    x = await decodeMono(f, f.name, { start, end });
  } catch (e) {
    throw new HttpError(422, e instanceof DecodeError ? e.message : String(e));
  }
  const dur = x.length / ANALYSIS_RATE;
  if (dur > MAX_CLIP_S + 0.5) throw new HttpError(400, `That clip is ${Math.round(dur)} s long — pick a section of ${MAX_CLIP_S} s or less.`);
  return addTo("clip", encodeWav(x), "clip.wav", { name: field(form, "name").trim() || stem(f.name), transcript: field(form, "transcript").trim(), source_file: f.name }, x);
});
on("PATCH", "mimic/clips/{id}", async (req, m) => patch("clip", num(m[1]), await body(req), ["name", "transcript"]));
on("DELETE", "mimic/clips/{id}", (_r, m) => trash("clip", num(m[1]), "attempt"));
on("GET", "mimic/attempts", async (_r, _m, url) => {
  const cid = url.searchParams.get("clip_id");
  const items = await list("attempt");
  return cid == null ? items : items.filter((a) => a.clip_id === Number(cid));
});
on("POST", "mimic/clips/{id}/attempts", async (req, m) => {
  const clip = await find("clip", num(m[1]));
  const f = file(await req.formData());
  let x: Float64Array;
  try {
    // exactly as long as the clip, so the two line up second for second
    x = await decodeMono(f, f.name, { exactDuration: Number(clip.duration_s) || null });
  } catch (e) {
    throw new HttpError(422, e instanceof Error ? e.message : String(e));
  }
  return addTo("attempt", encodeWav(x), "attempt.wav", { clip_id: clip.id, name: `attempt at ${clip.name ?? ""}` }, x);
});
on("DELETE", "mimic/attempts/{id}", (_r, m) => trash("attempt", num(m[1])));

// Claude
on("GET", "claude/status", () => claudeStatus());
on("PUT", "claude/key", async (req) => {
  const key = String((await body(req)).api_key ?? "").trim();
  if (key && !key.startsWith("sk-")) throw new HttpError(400, "That doesn't look like an Anthropic API key (they start with sk-ant-)");
  await setClaudeKey(key || null);
  return claudeStatus();
});
on("POST", "recordings/{id}/claude", (_r, m) => claudeAnalyze(num(m[1])));
on("DELETE", "recordings/{id}/claude", async (_r, m) =>
  locked(async () => {
    const recs = await store.items("take");
    for (const r of recs) if (r.id === num(m[1])) delete r.claude;
    await store.saveItems("take", recs);
    return { ok: true };
  }),
);
on("POST", "convo/reply", async (req) => claudeConverse(await body(req)));

// Talk tab
on("GET", "convo/answers", () => list("answer"));
on("POST", "convo/answers", async (req) => {
  const form = await req.formData();
  const f = file(form);
  const prompt = field(form, "prompt").trim();
  const turn = Math.trunc(Number(form.get("turn")) || 0);
  const by = field(form, "prompt_by", "deck");
  return addTo("answer", f, f.name, {
    name: prompt.slice(0, 120) || `answer ${turn + 1}`,
    session_id: field(form, "session_id").trim().slice(0, 64),
    session_started: field(form, "session_started").trim(),
    mode: field(form, "mode") === "practice" ? "practice" : "test",
    deck: field(form, "deck").trim().slice(0, 80),
    prompt,
    prompt_by: ["deck", "claude", "script", "custom"].includes(by) ? by : "deck",
    turn,
    think_s: Math.round((Number(form.get("think_s")) || 0) * 10) / 10,
    transcript: field(form, "transcript").trim(),
  });
});
on("PATCH", "convo/answers/{id}", async (req, m) => patch("answer", num(m[1]), await body(req), ["transcript", "note"]));
on("DELETE", "convo/answers/{id}", (_r, m) => trash("answer", num(m[1])));
on("DELETE", "convo/sessions/{sid}", async (_r, m) => {
  const sid = decodeURIComponent(m[1]);
  const ids = (await store.items("answer")).filter((a) => a.session_id === sid).map((a) => a.id);
  if (!ids.length) throw new HttpError(404, "No such session");
  for (const i of ids) await trash("answer", i);
  return { deleted: ids.length };
});
on("GET", "stt/status", async () => ({
  engine: false, engine_error: "Speech-to-text isn't on the phone version yet.", installed: false, enabled: false,
  model: "", license: "", download_mb: 0, folder: "", downloading: false, done: 0, total: 0, error: null, phase: null,
}));

// Live tab
on("POST", "live/analyze", async (req, _m, url) => {
  const sr = Number(url.searchParams.get("sr") ?? 16000);
  const step = Math.min(Math.max(Number(url.searchParams.get("step") ?? 0.12), 0.02), 1.0);
  const refRaw = url.searchParams.get("ref_db");
  if (!(sr >= 8000 && sr <= 48000)) throw new HttpError(400, "sr must be 8000–48000");
  const buf = new Int16Array(await req.arrayBuffer());
  const x = Float64Array.from(buf, (v) => v / 32768);
  return engine.liveFrame(x, sr, refRaw != null && refRaw !== "" ? Number(refRaw) : null, await ceilingForLive(), step);
});

// drills
on("GET", "drills", () => list("drill"));
on("POST", "drills", async (req) => {
  const form = await req.formData();
  let res: unknown = {};
  const raw = field(form, "result", "{}");
  if (raw.length > 20000) throw new HttpError(400, "result is too large");
  try {
    res = raw ? JSON.parse(raw) : {};
    if (!res || typeof res !== "object" || Array.isArray(res)) throw new Error();
  } catch {
    throw new HttpError(400, "result must be a JSON object");
  }
  const f = file(form);
  const score = form.get("score");
  const drillId = field(form, "drill_id").trim().slice(0, 40);
  return addTo("drill", f, f.name, {
    name: field(form, "name").trim().slice(0, 80) || drillId,
    drill_id: drillId,
    phrase: field(form, "phrase").trim().slice(0, 200),
    score: score == null || score === "" ? null : Math.round(Number(score) * 10) / 10,
    result: res,
  });
});
on("DELETE", "drills/{id}", (_r, m) => trash("drill", num(m[1])));

// practice log
on("GET", "log", () => store.items("log"));
on("POST", "log", async (req) => {
  const fields = logFields(await body(req));
  return locked(async () => {
    const items = await store.items("log");
    const entry = { id: items.reduce((x, i) => Math.max(x, i.id), 0) + 1, created_at: nowIso(), ...fields };
    items.push(entry);
    await store.saveItems("log", items);
    if (entry.kind === "routine") setTimeout(() => refreshReminder().catch(() => {}), 0);
    return entry;
  });
});
on("PUT", "log/monitor/{date}", async (req, m) => {
  const b = await body(req);
  const fields = logFields({ ...b, kind: "monitor", date: m[1] });
  const device = String(b.device || "phone").slice(0, 60);
  return locked(async () => {
    const items = await store.items("log");
    let e = items.find((i) => i.kind === "monitor" && i.date === fields.date && i.device === device);
    if (!e) {
      e = { id: items.reduce((x, i) => Math.max(x, i.id), 0) + 1, created_at: nowIso(), device };
      items.push(e);
    }
    Object.assign(e, fields, { updated_at: nowIso() });
    await store.saveItems("log", items);
    return e;
  });
});
on("DELETE", "log/{id}", (_r, m) => trash("log", num(m[1])));

// passages
on("GET", "passages", () => passageList());
on("POST", "passages", async (req) => {
  const b = await body(req);
  const [name, text] = passageBody(b);
  return locked(async () => {
    const ps = await store.passages();
    const id = ps.reduce((x, p) => Math.max(x, p.id), 0) + 1;
    ps.push({ id, name, text });
    await store.savePassages(ps);
    if (b.make_default) await writeSettings({ ...(await settings()), default_passage: id });
    return passageList();
  });
});
on("PUT", "passages/{id}", async (req, m) => {
  const b = await body(req);
  return locked(async () => {
    const ps = await store.passages();
    const p = ps.find((x) => x.id === num(m[1]));
    if (!p) throw new HttpError(404, "No such passage");
    if ("text" in b || "name" in b) {
      [p.name, p.text] = passageBody({ ...p, ...b });
      delete p.builtin;
    }
    await store.savePassages(ps);
    if (b.make_default) await writeSettings({ ...(await settings()), default_passage: p.id });
    return passageList();
  });
});
on("DELETE", "passages/{id}", async (_r, m) =>
  locked(async () => {
    const id = num(m[1]);
    const ps = (await store.passages()).filter((p) => p.id !== id);
    await store.savePassages(ps);
    const s = await settings();
    if (s.default_passage === id) await writeSettings({ ...s, default_passage: ps[0]?.id ?? null });
    return passageList();
  }),
);

// ---------------------------------------------- sync with your computers ---
// The same pool as the desktop (sync.ts is a port of sync.py), in the folder
// Syncthing-Fork shares on this phone. Only inside the Android app.
let SYNC: SyncEngine | null = null;
let syncReady: Promise<SyncEngine | null> = Promise.resolve(null); // set at start-up
const sync = async () => {
  const s = await syncReady;
  if (!s) throw new HttpError(404, "Sync works in the Android app.");
  return s;
};
const syncDo = async <T,>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SyncError) throw new HttpError(400, e.message);
    throw e;
  }
};
const backupBeforeSync = () =>
  locked(async () => ((await store.hasUserData()) ? store.backup("auto-before-sync", APP_VERSION) : null));
on("GET", "sync/status", async () => (await sync()).status());
// no Syncthing config to read on a phone: the person picks the folder instead
on("GET", "sync/syncthing", async () => ({ found: false, config_dir: null, folders: [], phone: true }));
on("POST", "sync/pick", async () => {
  await sync();
  const uri = await pickPoolFolder();
  return uri ? { folder: uri, label: androidPoolHost.label(uri) } : { folder: null };
});
on("POST", "sync/inspect", async (req) => {
  const folder = String((await body(req)).folder ?? "");
  const s = await sync();
  return syncDo(() => s.inspect(folder));
});
on("POST", "sync/create", async (req) => {
  const b = await body(req);
  const s = await sync();
  const backup = await backupBeforeSync();
  return { ...(await syncDo(() => s.create(String(b.folder ?? ""), String(b.name ?? ""), String(b.device_name ?? "")))), backup };
});
on("POST", "sync/join", async (req) => {
  const b = await body(req);
  const s = await sync();
  const backup = await backupBeforeSync(); // joining merges the pool into this garden
  return { ...(await syncDo(() => s.join(String(b.folder ?? ""), String(b.device_name ?? "")))), backup };
});
on("POST", "sync/pause", async (req) => (await sync()).setPaused(!!((await body(req)).paused ?? true)));
on("POST", "sync/now", async () => {
  (await sync()).nudge(0);
  return (await sync()).status();
});
on("POST", "sync/leave", async () => (await sync()).leave());
on("POST", "sync/held", async (req) => {
  const action = (await body(req)).action;
  if (action !== "apply" && action !== "restore") throw new HttpError(400, "action must be apply or restore");
  return (await sync()).resolveHeld(action);
});
on("PUT", "sync/device", async (req) => (await sync()).renameDevice(String((await body(req)).name ?? "")));

// export / import / backups / trash
const zipResponse = (blob: Blob, name: string) =>
  new Response(blob, { headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${name}"` } });
async function afterDataChange() {
  exposedOnce.clear();
  await refreshRegisters();
}
on("GET", "export", async () => zipResponse(await locked(() => store.exportZip(APP_VERSION)), `voice-garden-export-${today()}.zip`));
on("POST", "import", async (req) => {
  const form = await req.formData();
  const mode = field(form, "mode", "merge");
  if (mode !== "merge" && mode !== "replace") throw new HttpError(400, "mode must be merge or replace");
  try {
    const result = await locked(() => store.importZip(file(form), mode, APP_VERSION));
    await afterDataChange();
    return result;
  } catch (e) {
    if (e instanceof ImportError) throw new HttpError(422, e.message);
    throw e;
  }
});
on("GET", "backups", async () => ({ dir: "this device", backups: await store.listBackups() }));
on("POST", "backups", async () => ({ name: await locked(() => store.backup("manual", APP_VERSION)), dir: "this device", backups: await store.listBackups() }));
on("GET", "backups/{name}", async (_r, m) => {
  const b = await backups.get(decodeURIComponent(m[1]));
  if (!b) throw new HttpError(404, "No such backup");
  return zipResponse(b.blob, b.name);
});
on("POST", "backups/{name}/restore", async (_r, m) => {
  const b = await backups.get(decodeURIComponent(m[1]));
  if (!b) throw new HttpError(404, "No such backup");
  try {
    const result = await locked(() => store.importZip(b.blob, "replace", APP_VERSION));
    await afterDataChange();
    return result;
  } catch (e) {
    if (e instanceof ImportError) throw new HttpError(422, e.message);
    throw e;
  }
});
on("GET", "trash", () => store.listTrash());
on("POST", "trash/{name}/restore", async (_r, m) => {
  try {
    const r = await locked(() => store.restoreFromTrash(decodeURIComponent(m[1])));
    await exposeNew([r]);
    return r;
  } catch {
    throw new HttpError(404, "Not in the trash");
  }
});

/** Answer one same-origin request, or return null to let the browser fetch it. */
export async function handle(req: Request, path: string, url: URL): Promise<Response | null> {
  try {
    if (path.startsWith("api/")) {
      const sub = path.slice(4);
      for (const [method, re, h] of routes) {
        const m = re.exec(sub);
        if (m && method === req.method) {
          const out = await h(req, m, url);
          // after anything that changes data, let sync send it soon (debounced)
          if (req.method !== "GET" && !sub.startsWith("sync") && !sub.startsWith("live")) SYNC?.nudge(3);
          return out instanceof Response ? out : ok(out);
        }
      }
      return ok({ detail: sub.startsWith("sync") ? "Sync works in the Android app." : "Not found" }, 404);
    }
    if (req.method !== "GET") return null;
    // the data folder's own files (lists, analysis detail, audio) as the desktop serves them
    if (path === "recordings.json") return ok(await list("take"));
    if (path === "targets.json") return ok(await list("target"));
    const top = path.split("/")[0];
    if ([...Object.values(COLLECTIONS).map((c) => c[0]), "passages.json", "settings.json"].includes(path) ||
        ["audio", "analysis", "originals", "targets", "lab", "mimic", "convo", "drills"].includes(top)) {
      const b = await vfs.readBlob(path);
      if (b) return new Response(b, { headers: { "Content-Type": path.endsWith(".json") ? "application/json" : b.type || "application/octet-stream" } });
      return new Response(null, { status: 404 });
    }
    return null;
  } catch (e) {
    if (e instanceof HttpError) return ok({ detail: e.detail }, e.status);
    if (e instanceof CoachError) return ok({ detail: e.message }, e.status);
    console.error("local server", e);
    return ok({ detail: e instanceof Error ? e.message : String(e) }, 500);
  }
}

/** First start: background upkeep the desktop does at launch. */
export async function startup() {
  if (isNative()) syncReady = startSync().catch((e) => {
    console.error("sync start", e);
    return null;
  });
  await store.passages();
  await refreshRegisters();
  await refreshReminder().catch(() => {});
}

async function startSync(): Promise<SyncEngine> {
  SYNC = await new SyncEngine({
    host: androidPoolHost,
    appVersion: () => APP_VERSION,
    platform: "Android",
    defaultName: "Android phone",
    // another device moved the floor: follow it here
    onSettings: async (keys) => {
      if (keys.has("register_floor")) await refreshRegisters();
    },
    onData: async (kinds) => {
      exposedOnce.clear(); // files may have been replaced under the same names
      if (kinds.has("log")) await refreshReminder().catch(() => {});
    },
  }).init();
  SYNC.start();
  return SYNC;
}
