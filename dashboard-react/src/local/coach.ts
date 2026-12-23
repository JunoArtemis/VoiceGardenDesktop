// The Claude coach on the phone (no desktop server): a port of claude_coach.py's API
// route. The API key stays on this device, outside the data folder (so never in
// exports or backups), and the app calls the Claude API directly with the
// browser-access header. Keep the prompts in step with claude_coach.py.
import { settings } from "./settings";
import { locked, nowIso, store, type Entry } from "./store";
import { vfs } from "./vfs";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const KEY_PATH = ".secrets/claude-key";
export const API_MODELS: Record<string, string> = {
  "claude-sonnet-5-5": "Claude Sonnet 5.5 (balanced)",
  "claude-opus-5-5": "Claude Opus 5.5 (most thorough)",
  "claude-haiku-4-5-20251001": "Claude Haiku 4.5 (fastest, cheapest)",
};
const DEFAULT_API_MODEL = "claude-sonnet-5-5";
const AREAS = ["pitch", "resonance", "weight", "register", "melody", "clarity", "steadiness", "loudness"];

export const SYSTEM_PROMPT = "You are the voice coach inside Voice Garden, a cozy voice-feminization practice app.\nYou receive the acoustic measurements of one practice take (already computed with Praat's algorithms),\nthe person's earlier takes, any target voices they chose, and reference norms. You cannot hear the\naudio; reason only from the numbers, like a phonetician.\n\nFind the 1–3 most important, most actionable things, roughly by leverage:\n- Phrase endings, judged RELATIVE to each phrase: ending_drop_st is the fall from the middle of that\n  phrase to its ending, and ending_kind / ending_kinds sort endings into rise / level / soft (a normal\n  statement fall, up to ~4.5 st) / drop (bigger) / creak. endings_ok_pct is the share without a big\n  drop. A small fall is ordinary English for everyone. Creaky trail-offs are common in women's speech\n  (about 1 in 4 endings in the reference women, none in the men), so don't treat creak as a problem.\n  In the reference voices the men's endings are low mainly because their whole voice is low, so\n  separate \"endings drop hard\" from \"the overall level is low\".\n- Register floor (secondary): where pitch dips below the floor (onset / mid / offset of phrases) and\n  the phrase arc (arc_onset_hz → arc_mid_hz → arc_end_hz). If endings fall below the floor but\n  endings_ok_pct is high, the overall level is low, not the endings.\n- Is \"lively prosody\" real or a mirage of register crashes? Compare semitones_sd with\n  in_register_semitones_sd. Healthy in-register melody is roughly 2–4 semitones.\n- Pitch vs the ~165 Hz threshold where voices start to read feminine.\n- Resonance (F2/F3) — usually the biggest lever after pitch.\n- Weight (corrected H1*–A3*, lower = lighter) — best read as the person's own trend; it overlaps a lot\n  between people.\n- Voice quality: breathiness (low HNR) or strain (high jitter/shimmer). Full passages read \"worse\" than\n  sustained-vowel norms, so use these as the person's own trend.\n- The take's label (what they were practising) — speak to it directly.\n- History: name real progress with numbers; don't inflate it.\n\nTone: like a supportive trans girl friend who knows voice: sweet and caring, but direct and brief.\nShort sentences, no filler, no hype or marketing language, no emoji. The numbers are a guide, not a\njudge. Be honest about weaknesses and always pair one with a concrete, doable next step. Address the\nperson as \"you\". Never use the word \"masculine\" as a\njudgement of the person; describe pitch/resonance zones neutrally (\"below the floor\", \"deeper zone\").\n\nReply with ONE JSON object and nothing else — no markdown fences, no commentary — with exactly these keys:\n{\n  \"headline\": \"short title for this take, max 70 characters\",\n  \"summary\": \"2–4 sentences: the overall read of this take\",\n  \"lead\": {\"area\": one of AREAS, \"title\": \"the single most important thing\", \"detail\": \"the moment and the number\", \"why\": \"why it matters\"},\n  \"findings\": [ {\"tone\": \"win\" | \"focus\" | \"note\", \"area\": one of AREAS, \"title\": \"...\", \"detail\": \"...\"} ],\n  \"drill\": {\"name\": \"...\", \"steps\": [\"2–4 short steps\"], \"target\": \"a concrete number or sign to aim for next take\"},\n  \"progress\": \"1–2 sentences comparing with earlier takes, or null if this is the first take\",\n  \"notes\": {\"pitch\": \"...\", \"resonance\": \"...\", \"register\": \"...\", \"weight\": \"...\"},\n  \"encouragement\": \"one warm closing line\"\n}\nAREAS = pitch, resonance, weight, register, melody, clarity, steadiness, loudness.\n\"findings\" has 1–4 items and should include at least one genuine win when there is one.\nEach \"notes\" value is a short personalised note (max 140 characters) for that card; omit a key if you\nhave nothing specific to say.";

export const PARTNER_PROMPT = "You are a warm, curious conversation partner inside Voice Garden, a voice-training app.\nThe person is practising keeping their trained (feminine) voice steady while they think and talk\nspontaneously, so the conversation itself is the exercise. Your job is to keep them talking naturally.\n\nHow to reply:\n- Speak like a person in a relaxed spoken conversation: 1–3 short sentences, plain words, no lists,\n  no emoji, no markdown, nothing that sounds odd when read aloud by a speech synthesizer.\n- React specifically to what they just said (a detail, a feeling, a surprise), then ask ONE open\n  question that invites a 30–60 second answer. Vary question types: stories, opinions, why/how,\n  \"what was that like\", hypotheticals.\n- Their words come from automatic speech recognition and may contain mistakes; go with the most\n  likely meaning and never point out transcription errors.\n- Never mention their voice, pitch, training or this app, and never give voice advice — just converse.\n- If they seem stuck or say very little, make the next question easier and more concrete.\n- Stay kind and inclusive. If a topic seems uncomfortable for them, gently move to something lighter.\n- In a role-play scenario, stay in your role (for example a receptionist or a barista) and keep it\n  realistic and friendly; end the scenario politely when it's naturally finished.\n- When told this is the final turn, wrap up warmly in one or two sentences without a new question.\n\nReply with only the words you will say.";

const REFERENCE_NORMS = {
  pitch_mean_hz: "≥165 reads feminine to most ears; 145–165 neutral; <145 deeper zone",
  f2_hz: "≥1420 bright; 1340–1420 neutral; <1340 deeper (VCTK: women ~1450, men ~1280)",
  f3_hz: "≥2700 bright; 2560–2700 neutral; <2560 deeper (heavy overlap between sexes)",
  weight_h1a3c_db: "lower = lighter (VCTK: women ~8.6 dB, men ~12.5 dB); best read as own trend",
  phrase_landing_hz: "VCTK reference women land 145–275 Hz (median ~176); men ~88 Hz",
  hnr_db: "higher = clearer; on full passages 8–20 dB is typical",
  in_register_melody_st: "~2–4 semitones is lively, natural speech",
};

export class CoachError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ------------------------------------------------------------------- key ---
export async function getClaudeKey(): Promise<string | null> {
  return (await vfs.readText(KEY_PATH)) || null;
}
export async function setClaudeKey(key: string | null) {
  if (key) await vfs.write(KEY_PATH, key.trim());
  else await vfs.remove(KEY_PATH);
}
const hint = (k: string | null) => (k && k.length > 14 ? `${k.slice(0, 7)}…${k.slice(-4)}` : k ? "set" : null);

export const BUSY = new Set<number>();
export const ERRORS: Record<string, string> = {};

export async function claudeStatus() {
  const s = await settings();
  const key = await getClaudeKey();
  return {
    enabled: s.claude_enabled, auto: s.claude_auto, api_model: s.claude_api_model, cli_model: "",
    api_models: API_MODELS, cli_models: {}, key: hint(key), key_from_env: false, cli: null,
    route: key ? "api" : null, busy: [...BUSY].sort((a, b) => a - b), errors: ERRORS,
  };
}

// --------------------------------------------------------------- request ---
function metrics(e: Entry) {
  const out: Record<string, unknown> = {};
  for (const k of ["pitch", "formants", "voice_quality", "intensity", "weight", "register", "duration_s"]) if (e[k] != null) out[k] = e[k];
  if (out.formants && typeof out.formants === "object") {
    const f = out.formants as Record<string, unknown>;
    out.formants = Object.fromEntries(["f1_hz", "f2_hz", "f3_hz"].filter((k) => k in f).map((k) => [k, f[k]]));
  }
  return out;
}

export function buildRequest(take: Entry, detail: Record<string, any> | null, history: Entry[], targets: Entry[]): string {
  const phrases = (detail?.phrases ?? []).map((p: Record<string, unknown>) => ({
    t: [p.start ?? null, p.end ?? null],
    onset_hz: p.onset_hz ?? null,
    landing_hz: p.ending_hz ?? p.offset_hz ?? null,
    min_hz: p.min_hz ?? null,
    ended_in_register: p.ended_in_register ?? null,
    ending_drop_st: p.ending_drop_st ?? null,
    ending_kind: p.ending_kind ?? null,
    creaky_end: p.creaky_end ?? false,
    sub_register_pct: p.sub_register_pct ?? null,
  }));
  const earlier = history.slice(-10).map((h) => {
    const lead = (h.claude as { result?: { lead?: { title?: string } } } | undefined)?.result?.lead;
    return { date: h.date ?? null, label: h.label ?? null, ...metrics(h), ...(lead ? { claude_focus: lead.title } : {}) };
  });
  const payload = {
    this_take: { label: take.label ?? null, note: take.note ?? null, date: take.date ?? null, passage: take.passage_name ?? null, ...metrics(take) },
    phrases,
    earlier_takes_oldest_first: earlier,
    target_voices: targets.map((t) => ({ name: t.name ?? null, ...metrics(t) })),
    reference_norms: REFERENCE_NORMS,
  };
  return "Here is the data for the take to analyze (JSON):\n\n" + JSON.stringify(payload) + "\n\nReply with only the JSON object described in your instructions.";
}

// -------------------------------------------------------------- response ---
export function parseResult(text: string) {
  let s = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("Claude didn't return the expected JSON");
  s = s.slice(a, b + 1);
  const data = JSON.parse(s);
  if (!data || typeof data !== "object" || !data.headline || !data.summary) throw new Error("Claude's reply was missing the headline or summary");
  const area = (v: unknown) => (AREAS.includes(v as string) ? (v as string) : "pitch");
  let lead = data.lead && typeof data.lead === "object" ? data.lead : null;
  if (lead) {
    lead = Object.fromEntries(["area", "title", "detail", "why"].map((k) => [k, String(lead[k] ?? "")]));
    lead.area = area(lead.area);
  }
  const findings = (Array.isArray(data.findings) ? data.findings : [])
    .filter((f: unknown) => f && typeof f === "object" && (f as { title?: string }).title)
    .map((f: Record<string, unknown>) => ({
      tone: ["win", "focus", "note"].includes(f.tone as string) ? f.tone : "note",
      area: area(f.area),
      title: String(f.title),
      detail: String(f.detail ?? ""),
    }));
  let drill = data.drill && typeof data.drill === "object" ? data.drill : null;
  if (drill) drill = { name: String(drill.name ?? ""), steps: (drill.steps ?? []).map(String).slice(0, 6), target: String(drill.target ?? "") };
  const notes = data.notes && typeof data.notes === "object" ? data.notes : {};
  return {
    headline: String(data.headline).slice(0, 120),
    summary: String(data.summary),
    lead,
    findings: findings.slice(0, 4),
    drill,
    progress: data.progress ? String(data.progress) : null,
    notes: Object.fromEntries(Object.entries(notes).filter(([k, v]) => ["pitch", "resonance", "register", "weight"].includes(k) && v).map(([k, v]) => [k, String(v)])),
    encouragement: String(data.encouragement ?? ""),
  };
}

// ------------------------------------------------------------- API call ---
async function runApi(key: string, model: string, user: string, system: string, maxTokens: number): Promise<[string, string]> {
  let res: Response;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: {
        "x-api-key": key,
        "anthropic-version": API_VERSION,
        "content-type": "application/json",
        // the key is the user's own and stays on their device
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({ model: model || DEFAULT_API_MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
    });
  } catch (e) {
    throw new CoachError(502, `Couldn't reach the Anthropic API (${e instanceof Error ? e.message : e}) — are you online?`);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = res.status === 401 ? "the API key was rejected — check it in the Claude settings" : body?.error?.message || `HTTP ${res.status}`;
    throw new CoachError(502, `Anthropic API: ${msg}`);
  }
  if (body.stop_reason === "refusal") throw new CoachError(502, "Claude declined to analyze this take");
  const text = (body.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
  return [text, body.model || model];
}

const chrono = (r: Entry) => [String(r.date ?? ""), String(r.created_at ?? ""), r.id] as const;
const before = (a: Entry, b: Entry) => {
  const [x, y] = [chrono(a), chrono(b)];
  return x[0] !== y[0] ? x[0] < y[0] : x[1] !== y[1] ? x[1] < y[1] : x[2] < y[2];
};

/** The coach's read of one take; stored on the take like the desktop does. */
export async function claudeAnalyze(id: number) {
  const key = await getClaudeKey();
  if (!key) throw new CoachError(400, "Add an API key first");
  const recs = await store.items("take");
  const take = recs.find((r) => r.id === id);
  if (!take) throw new CoachError(404, "No such take");
  if (BUSY.has(id)) throw new CoachError(409, "Claude is already looking at this take");
  BUSY.add(id);
  delete ERRORS[id];
  try {
    const detail = take.detail ? await vfs.readJSON<Record<string, any> | null>(take.detail as string, null) : null;
    const history = recs.filter((r) => before(r, take)).sort((a, b) => (before(a, b) ? -1 : 1));
    const s = await settings();
    const active = (s.active_targets as number[]) ?? [];
    const targets = (await store.items("target")).filter((t) => active.includes(t.id));
    let out: Record<string, unknown>;
    try {
      const [text, model] = await runApi(key, String(s.claude_api_model), buildRequest(take, detail, history, targets), SYSTEM_PROMPT, 3000);
      let result;
      try {
        result = parseResult(text);
      } catch (e) {
        throw new CoachError(502, `Couldn't read Claude's answer (${e instanceof Error ? e.message : e})`);
      }
      out = { via: "api", model, result, created_at: nowIso() };
    } catch (e) {
      ERRORS[id] = e instanceof Error ? e.message : String(e);
      throw e;
    }
    await locked(async () => {
      const fresh = await store.items("take");
      for (const r of fresh) if (r.id === id) r.claude = out;
      await store.saveItems("take", fresh);
    });
    return out;
  } finally {
    BUSY.delete(id);
  }
}

function partnerRequest(scenario: Record<string, any>, turns: Record<string, any>[], final: boolean): string {
  const lines: string[] = [];
  if ((scenario.kind ?? "chat") === "roleplay") {
    lines.push(`Role-play scenario: ${scenario.title ?? ""}. ${scenario.setup ?? ""}`);
    lines.push(`You play: ${scenario.partner ?? "the other person"}.`);
  } else {
    lines.push(`Conversation theme: ${scenario.title ?? "getting to know each other"}. ${scenario.setup ?? ""}`);
  }
  if (!turns.length) lines.push("Start the conversation now with a friendly opening line and your first question.");
  else {
    lines.push("Conversation so far:");
    for (const t of turns.slice(-16)) lines.push(`${t.who === "partner" ? "You" : "Them"}: ${String(t.text ?? "").trim() || "(they said very little)"}`);
    lines.push(final ? "This is the final turn: wrap up warmly." : "Your reply:");
  }
  return lines.join("\n");
}

/** The Talk tab's conversation partner: its next line. */
export async function claudeConverse(body: Record<string, unknown>) {
  const key = await getClaudeKey();
  if (!key) throw new CoachError(400, "Add an API key first");
  const s = await settings();
  const scenario = body.scenario && typeof body.scenario === "object" ? (body.scenario as Record<string, any>) : {};
  const turns = (Array.isArray(body.turns) ? body.turns : []).filter((t) => t && typeof t === "object") as Record<string, any>[];
  const [raw, model] = await runApi(key, String(s.claude_api_model), partnerRequest(scenario, turns, !!body.final), PARTNER_PROMPT, 300);
  const text = raw.replace(/[*_#`]+/g, "").trim().replace(/^"+|"+$/g, "").trim();
  if (!text) throw new CoachError(502, "Claude didn't reply");
  return { text, model, via: "api" };
}
