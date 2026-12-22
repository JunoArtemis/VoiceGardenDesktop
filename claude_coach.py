"""Optional Claude analysis of a take (the original Voice Garden workflow, in-app).

The original project had a coding agent read each take's numbers and hand-write
an insight into the dashboard. The packaged app can't rebuild itself, so this
asks Claude for the same analysis as structured JSON, which the app renders
next to the built-in rules coach so the two can be compared.

Two ways to reach Claude, auto-detected in this order:
  1. an Anthropic API key (pasted in the app, or ANTHROPIC_API_KEY), sent to the
     Messages API with the standard library — no extra dependencies;
  2. Claude Code installed on this computer, run headlessly (`claude -p`) with
     all tools disabled, using the user's existing sign-in.

Only numbers and the take's label/note are sent — never the audio. The API key
lives in <data>/claude-key.json, which is NOT part of exports or backups.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

# ANTHROPIC_BASE_URL is honoured (as by Anthropic's own SDKs), e.g. for a proxy
API_URL = os.environ.get("ANTHROPIC_BASE_URL", "https://api.anthropic.com").rstrip("/") + "/v1/messages"
API_VERSION = "2023-06-01"
API_MODELS = {
    "claude-sonnet-5-5": "Claude Sonnet 5.5 (balanced)",
    "claude-opus-5-5": "Claude Opus 5.5 (most thorough)",
    "claude-haiku-4-5-20251001": "Claude Haiku 4.5 (fastest, cheapest)",
}
DEFAULT_API_MODEL = "claude-sonnet-5-5"
CLI_MODELS = {"": "Claude Code's default", "sonnet": "Sonnet", "opus": "Opus", "haiku": "Haiku"}
TIMEOUT_S = 240
AREAS = ("pitch", "resonance", "weight", "register", "melody", "clarity", "steadiness", "loudness")

SYSTEM_PROMPT = """You are the voice coach inside Voice Garden, a cozy voice-feminization practice app.
You receive the acoustic measurements of one practice take (already computed with Praat's algorithms),
the person's earlier takes, any target voices they chose, and reference norms. You cannot hear the
audio; reason only from the numbers, like a phonetician.

Find the 1–3 most important, most actionable things, roughly by leverage:
- Phrase endings, judged RELATIVE to each phrase: ending_drop_st is the fall from the middle of that
  phrase to its ending, and ending_kind / ending_kinds sort endings into rise / level / soft (a normal
  statement fall, up to ~4.5 st) / drop (bigger) / creak. endings_ok_pct is the share without a big
  drop. A small fall is ordinary English for everyone. Creaky trail-offs are common in women's speech
  (about 1 in 4 endings in the reference women, none in the men), so don't treat creak as a problem.
  In the reference voices the men's endings are low mainly because their whole voice is low, so
  separate "endings drop hard" from "the overall level is low".
- Register floor (secondary): where pitch dips below the floor (onset / mid / offset of phrases) and
  the phrase arc (arc_onset_hz → arc_mid_hz → arc_end_hz). If endings fall below the floor but
  endings_ok_pct is high, the overall level is low, not the endings.
- Is "lively prosody" real or a mirage of register crashes? Compare semitones_sd with
  in_register_semitones_sd. Healthy in-register melody is roughly 2–4 semitones.
- Pitch vs the ~165 Hz threshold where voices start to read feminine.
- Resonance (F2/F3) — usually the biggest lever after pitch.
- Weight (corrected H1*–A3*, lower = lighter) — best read as the person's own trend; it overlaps a lot
  between people.
- Voice quality: breathiness (low HNR) or strain (high jitter/shimmer). Full passages read "worse" than
  sustained-vowel norms, so use these as the person's own trend.
- The take's label (what they were practising) — speak to it directly.
- History: name real progress with numbers; don't inflate it.

Tone: like a supportive trans girl friend who knows voice: sweet and caring, but direct and brief.
Short sentences, no filler, no hype or marketing language, no emoji. The numbers are a guide, not a
judge. Be honest about weaknesses and always pair one with a concrete, doable next step. Address the
person as "you". Never use the word "masculine" as a
judgement of the person; describe pitch/resonance zones neutrally ("below the floor", "deeper zone").

Reply with ONE JSON object and nothing else — no markdown fences, no commentary — with exactly these keys:
{
  "headline": "short title for this take, max 70 characters",
  "summary": "2–4 sentences: the overall read of this take",
  "lead": {"area": one of AREAS, "title": "the single most important thing", "detail": "the moment and the number", "why": "why it matters"},
  "findings": [ {"tone": "win" | "focus" | "note", "area": one of AREAS, "title": "...", "detail": "..."} ],
  "drill": {"name": "...", "steps": ["2–4 short steps"], "target": "a concrete number or sign to aim for next take"},
  "progress": "1–2 sentences comparing with earlier takes, or null if this is the first take",
  "notes": {"pitch": "...", "resonance": "...", "register": "...", "weight": "..."},
  "encouragement": "one warm closing line"
}
AREAS = pitch, resonance, weight, register, melody, clarity, steadiness, loudness.
"findings" has 1–4 items and should include at least one genuine win when there is one.
Each "notes" value is a short personalised note (max 140 characters) for that card; omit a key if you
have nothing specific to say."""

REFERENCE_NORMS = {
    "pitch_mean_hz": "≥165 reads feminine to most ears; 145–165 neutral; <145 deeper zone",
    "f2_hz": "≥1420 bright; 1340–1420 neutral; <1340 deeper (VCTK: women ~1450, men ~1280)",
    "f3_hz": "≥2700 bright; 2560–2700 neutral; <2560 deeper (heavy overlap between sexes)",
    "weight_h1a3c_db": "lower = lighter (VCTK: women ~8.6 dB, men ~12.5 dB); best read as own trend",
    "phrase_landing_hz": "VCTK reference women land 145–275 Hz (median ~176); men ~88 Hz",
    "hnr_db": "higher = clearer; on full passages 8–20 dB is typical",
    "in_register_melody_st": "~2–4 semitones is lively, natural speech",
}


# ------------------------------------------------------------- the request ---
def _metrics(e: dict) -> dict:
    keep = ("pitch", "formants", "voice_quality", "intensity", "weight", "register", "duration_s")
    out = {k: e.get(k) for k in keep if e.get(k) is not None}
    if isinstance(out.get("formants"), dict):
        out["formants"] = {k: v for k, v in out["formants"].items() if k in ("f1_hz", "f2_hz", "f3_hz")}
    return out


def build_request(take: dict, detail: dict | None, history: list[dict], targets: list[dict]) -> str:
    """The user message: everything Claude needs, as compact JSON."""
    phrases = []
    for p in (detail or {}).get("phrases", []):
        phrases.append({
            "t": [p.get("start"), p.get("end")],
            "onset_hz": p.get("onset_hz"),
            "landing_hz": p.get("ending_hz", p.get("offset_hz")),
            "min_hz": p.get("min_hz"),
            "ended_in_register": p.get("ended_in_register"),
            "ending_drop_st": p.get("ending_drop_st"),
            "ending_kind": p.get("ending_kind"),
            "creaky_end": p.get("creaky_end", False),
            "sub_register_pct": p.get("sub_register_pct"),
        })
    earlier = [
        {"date": h.get("date"), "label": h.get("label"), **_metrics(h),
         **({"claude_focus": h["claude"]["result"]["lead"]["title"]}
            if (h.get("claude") or {}).get("result", {}).get("lead") else {})}
        for h in history[-10:]
    ]
    payload = {
        "this_take": {
            "label": take.get("label"), "note": take.get("note"), "date": take.get("date"),
            "passage": take.get("passage_name"), **_metrics(take),
        },
        "phrases": phrases,
        "earlier_takes_oldest_first": earlier,
        "target_voices": [{"name": t.get("name"), **_metrics(t)} for t in targets],
        "reference_norms": REFERENCE_NORMS,
    }
    return (
        "Here is the data for the take to analyze (JSON):\n\n"
        + json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        + "\n\nReply with only the JSON object described in your instructions."
    )


# ------------------------------------------------------------ the response ---
def parse_result(text: str) -> dict:
    """Pull the JSON object out of Claude's reply and check its shape."""
    s = text.strip()
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s)
    start, end = s.find("{"), s.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("Claude didn't return the expected JSON")
    data = json.loads(s[start : end + 1])
    if not isinstance(data, dict) or not data.get("headline") or not data.get("summary"):
        raise ValueError("Claude's reply was missing the headline or summary")

    def area(v):
        return v if v in AREAS else "pitch"

    lead = data.get("lead") if isinstance(data.get("lead"), dict) else None
    if lead:
        lead = {k: str(lead.get(k, "")) for k in ("area", "title", "detail", "why")}
        lead["area"] = area(lead["area"])
    findings = []
    for f in data.get("findings") or []:
        if isinstance(f, dict) and f.get("title"):
            findings.append({
                "tone": f.get("tone") if f.get("tone") in ("win", "focus", "note") else "note",
                "area": area(f.get("area")),
                "title": str(f["title"]),
                "detail": str(f.get("detail", "")),
            })
    drill = data.get("drill") if isinstance(data.get("drill"), dict) else None
    if drill:
        drill = {
            "name": str(drill.get("name", "")),
            "steps": [str(x) for x in drill.get("steps") or []][:6],
            "target": str(drill.get("target", "")),
        }
    notes = data.get("notes") if isinstance(data.get("notes"), dict) else {}
    return {
        "headline": str(data["headline"])[:120],
        "summary": str(data["summary"]),
        "lead": lead,
        "findings": findings[:4],
        "drill": drill,
        "progress": str(data["progress"]) if data.get("progress") else None,
        "notes": {k: str(v) for k, v in notes.items() if k in ("pitch", "resonance", "register", "weight") and v},
        "encouragement": str(data.get("encouragement", "")),
    }


# --------------------------------------------------------- route 1: the API ---
def _ssl_context() -> ssl.SSLContext:
    """Trust the bundled CA list (the packaged app's Python can't always find the
    operating system's, notably on macOS) plus the system's and any configured
    SSL_CERT_FILE / REQUESTS_CA_BUNDLE (e.g. a company proxy's certificate)."""
    ctx = ssl.create_default_context()
    try:
        import certifi

        ctx.load_verify_locations(cafile=certifi.where())
    except (ImportError, OSError):
        pass
    for env in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"):
        path = os.environ.get(env)
        if path and os.path.isfile(path):
            try:
                ctx.load_verify_locations(cafile=path)
            except (OSError, ssl.SSLError):
                pass
    return ctx


def run_api(key: str, model: str, user: str, system: str = SYSTEM_PROMPT, max_tokens: int = 3000) -> tuple[str, str]:
    body = json.dumps({
        "model": model or DEFAULT_API_MODEL,
        "max_tokens": max_tokens,
        "system": system,
        "messages": [{"role": "user", "content": user}],
    }).encode()
    req = urllib.request.Request(API_URL, data=body, method="POST", headers={
        "x-api-key": key, "anthropic-version": API_VERSION, "content-type": "application/json",
    })
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S, context=_ssl_context()) as r:
            resp = json.load(r)
    except urllib.error.HTTPError as exc:
        try:
            msg = json.load(exc)["error"]["message"]
        except Exception:  # noqa: BLE001
            msg = f"HTTP {exc.code}"
        if exc.code == 401:
            msg = "the API key was rejected — check it in the Claude settings"
        raise RuntimeError(f"Anthropic API: {msg}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Couldn't reach the Anthropic API ({exc.reason}) — are you online?") from exc
    if resp.get("stop_reason") == "refusal":
        raise RuntimeError("Claude declined to analyze this take")
    text = "".join(b.get("text", "") for b in resp.get("content", []) if b.get("type") == "text")
    return text, resp.get("model", model)


# --------------------------------------------------- route 2: Claude Code ---
def _cli_candidates() -> list[Path]:
    home = Path.home()
    names = ["claude.exe", "claude.cmd", "claude"] if sys.platform == "win32" else ["claude"]
    dirs = [
        home / ".local" / "bin", home / ".claude" / "local", home / ".claude" / "bin",
        Path("/opt/homebrew/bin"), Path("/usr/local/bin"), home / ".npm-global" / "bin",
        home / ".volta" / "bin", home / ".bun" / "bin", home / "bin",
    ]
    if sys.platform == "win32":
        for env in ("APPDATA", "LOCALAPPDATA"):
            if os.environ.get(env):
                dirs += [Path(os.environ[env]) / "npm", Path(os.environ[env]) / "Programs" / "claude"]
    return [d / n for d in dirs for n in names]


def find_cli() -> str | None:
    """Claude Code's executable. GUI apps on macOS don't inherit the shell's
    PATH, so the usual install locations are checked as well."""
    found = shutil.which("claude")
    if found:
        return found
    for c in _cli_candidates():
        if c.is_file() and (sys.platform == "win32" or os.access(c, os.X_OK)):
            return str(c)
    return None


def _cli_env(cli: str) -> dict:
    env = dict(os.environ)
    extra = [str(Path(cli).parent), "/opt/homebrew/bin", "/usr/local/bin", str(Path.home() / ".local" / "bin")]
    env["PATH"] = os.pathsep.join([*extra, env.get("PATH", "")])
    return env


def _popen_kw() -> dict:
    return {"creationflags": 0x08000000} if sys.platform == "win32" else {}  # CREATE_NO_WINDOW


_CLI_INFO: dict = {"at": 0.0, "info": None}


def cli_info(force: bool = False) -> dict | None:
    """{path, version, logged_in, auth} for Claude Code, cached for a minute."""
    if not force and time.time() - _CLI_INFO["at"] < 60:
        return _CLI_INFO["info"]
    info = None
    cli = find_cli()
    if cli:
        info = {"path": cli, "version": None, "logged_in": None, "auth": None}
        try:
            out = subprocess.run([cli, "--version"], capture_output=True, text=True, timeout=20, check=False,
                                 env=_cli_env(cli), **_popen_kw())
            info["version"] = (out.stdout or out.stderr).strip().splitlines()[0][:60] if out.returncode == 0 else None
        except (OSError, subprocess.TimeoutExpired, IndexError):
            pass
        try:
            out = subprocess.run([cli, "auth", "status"], capture_output=True, text=True, timeout=20, check=False,
                                 env=_cli_env(cli), **_popen_kw())
            info["logged_in"] = out.returncode == 0
            try:
                info["auth"] = json.loads(out.stdout).get("authMethod")
            except (json.JSONDecodeError, AttributeError):
                pass
        except (OSError, subprocess.TimeoutExpired):
            pass
    _CLI_INFO.update(at=time.time(), info=info)
    return info


def run_cli(cli: str, model: str, user: str, system: str = SYSTEM_PROMPT,
            instruction: str = "Analyze the voice-training data on standard input. Reply with only the JSON object.",
            ) -> tuple[str, str]:
    with tempfile.TemporaryDirectory(prefix="vg-claude-") as tmp:
        sp = Path(tmp) / "system.txt"
        sp.write_text(system, encoding="utf-8")
        args = [cli, "-p", "--output-format", "json", "--system-prompt-file", str(sp),
                "--tools", "", "--disallowedTools", "mcp__*", "--no-session-persistence", "--max-turns", "2"]
        if model:
            args += ["--model", model]
        args.append(instruction)
        try:
            out = subprocess.run(args, input=user, capture_output=True, text=True, encoding="utf-8", check=False,
                                 timeout=TIMEOUT_S, cwd=tmp, env=_cli_env(cli), **_popen_kw())
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Claude Code took too long to answer") from exc
    if out.returncode != 0 and not out.stdout.strip():
        err = (out.stderr or "").strip().splitlines()
        raise RuntimeError(f"Claude Code failed: {err[-1] if err else f'exit code {out.returncode}'}")
    try:
        res = json.loads(out.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError("Claude Code returned something unexpected") from exc
    if res.get("is_error"):
        raise RuntimeError(f"Claude Code: {res.get('result') or res.get('subtype') or 'error'}")
    used = model or ""
    usage = res.get("modelUsage")
    if isinstance(usage, dict) and usage:
        # Claude Code also uses a small model for background chores; report the
        # one that wrote the answer (the most output tokens)
        def out_tokens(m: str) -> int:
            return (usage[m] or {}).get("outputTokens", 0) if isinstance(usage[m], dict) else 0

        named = [m for m in usage if model and model in m]
        main = [m for m in usage if "haiku" not in m] or list(usage)
        used = max(named or main, key=out_tokens)
    return str(res.get("result", "")), used or "Claude Code default"


# ------------------------------------------------------------------ config ---
class KeyStore:
    """The API key, kept beside the data but outside exports and backups."""

    def __init__(self, data: Path):
        self.path = data / "claude-key.json"

    def get(self) -> str | None:
        try:
            k = json.loads(self.path.read_text()).get("api_key")
        except (FileNotFoundError, json.JSONDecodeError, AttributeError):
            k = None
        return k or os.environ.get("ANTHROPIC_API_KEY") or None

    def from_env(self) -> bool:
        try:
            json.loads(self.path.read_text())["api_key"]
            return False
        except (FileNotFoundError, json.JSONDecodeError, KeyError, TypeError):
            return bool(os.environ.get("ANTHROPIC_API_KEY"))

    def set(self, key: str | None) -> None:
        if key:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps({"api_key": key.strip()}))
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass
        else:
            self.path.unlink(missing_ok=True)


def hint(key: str | None) -> str | None:
    return f"{key[:7]}…{key[-4:]}" if key and len(key) > 14 else ("set" if key else None)


def analyze(take: dict, detail: dict | None, history: list[dict], targets: list[dict], *,
            key: str | None, api_model: str, cli_model: str) -> dict:
    """Run one analysis. Prefers the API key; falls back to Claude Code."""
    user = build_request(take, detail, history, targets)
    if key:
        text, model = run_api(key, api_model, user)
        via = "api"
    else:
        cli = find_cli()
        if not cli:
            raise RuntimeError("No way to reach Claude yet: add an API key, or install and sign in to Claude Code")
        text, model = run_cli(cli, cli_model, user)
        via = "claude-code"
    try:
        result = parse_result(text)
    except (ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Couldn't read Claude's answer ({exc})") from exc
    return {"via": via, "model": model, "result": result}


# ------------------------------------------------- conversation partner ---
PARTNER_PROMPT = """You are a warm, curious conversation partner inside Voice Garden, a voice-training app.
The person is practising keeping their trained (feminine) voice steady while they think and talk
spontaneously, so the conversation itself is the exercise. Your job is to keep them talking naturally.

How to reply:
- Speak like a person in a relaxed spoken conversation: 1–3 short sentences, plain words, no lists,
  no emoji, no markdown, nothing that sounds odd when read aloud by a speech synthesizer.
- React specifically to what they just said (a detail, a feeling, a surprise), then ask ONE open
  question that invites a 30–60 second answer. Vary question types: stories, opinions, why/how,
  "what was that like", hypotheticals.
- Their words come from automatic speech recognition and may contain mistakes; go with the most
  likely meaning and never point out transcription errors.
- Never mention their voice, pitch, training or this app, and never give voice advice — just converse.
- If they seem stuck or say very little, make the next question easier and more concrete.
- Stay kind and inclusive. If a topic seems uncomfortable for them, gently move to something lighter.
- In a role-play scenario, stay in your role (for example a receptionist or a barista) and keep it
  realistic and friendly; end the scenario politely when it's naturally finished.
- When told this is the final turn, wrap up warmly in one or two sentences without a new question.

Reply with only the words you will say."""


def _partner_request(scenario: dict, turns: list[dict], final: bool) -> str:
    lines = []
    kind = scenario.get("kind", "chat")
    if kind == "roleplay":
        lines.append(f"Role-play scenario: {scenario.get('title', '')}. {scenario.get('setup', '')}")
        lines.append(f"You play: {scenario.get('partner', 'the other person')}.")
    else:
        lines.append(f"Conversation theme: {scenario.get('title', 'getting to know each other')}. "
                     f"{scenario.get('setup', '')}")
    if not turns:
        lines.append("Start the conversation now with a friendly opening line and your first question.")
    else:
        lines.append("Conversation so far:")
        for t in turns[-16:]:
            who = "You" if t.get("who") == "partner" else "Them"
            lines.append(f"{who}: {str(t.get('text', '')).strip() or '(they said very little)'}")
        lines.append("This is the final turn: wrap up warmly." if final else "Your reply:")
    return "\n".join(lines)


def converse(scenario: dict, turns: list[dict], final: bool, *, key: str | None, api_model: str,
             cli_model: str) -> dict:
    """The partner's next line (plain text)."""
    user = _partner_request(scenario, turns, final)
    if key:
        text, model = run_api(key, api_model, user, system=PARTNER_PROMPT, max_tokens=300)
        via = "api"
    else:
        cli = find_cli()
        if not cli:
            raise RuntimeError("No way to reach Claude yet: add an API key, or install and sign in to Claude Code")
        text, model = run_cli(cli, cli_model, user, system=PARTNER_PROMPT,
                              instruction="Reply as the conversation partner described above.")
        via = "claude-code"
    text = re.sub(r"[*_#`]+", "", text).strip().strip('"').strip()
    if not text:
        raise RuntimeError("Claude didn't reply")
    return {"text": text, "model": model, "via": via}
