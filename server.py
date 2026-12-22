"""Voice Garden local server 🌸

Serves the built dashboard plus an API so the app can analyze new takes and
target voices itself — no terminal, no coding agent.

    uv run server.py                       # data in dashboard-react/public (dev layout)
    uv run server.py --data ~/VoiceGarden  # data in its own folder (desktop app)

Endpoints (all JSON unless noted):
    GET    /api/health
    GET    /api/recordings                  POST (multipart: file, label, note?, date?, floor?,
                                                  passage_id?, passage_name?)
    PATCH  /api/recordings/{id}             DELETE /api/recordings/{id}   (→ trash)
    GET    /api/targets                     POST (multipart: file, name, note?)
    PATCH  /api/targets/{id}                DELETE /api/targets/{id}      (→ trash)
    GET    /api/settings                    PUT  /api/settings
    GET    /api/passages                    POST {name, text}
    PUT    /api/passages/{id}               DELETE /api/passages/{id}
    GET    /api/export            (zip download)
    POST   /api/import            (multipart: file=.zip, mode=merge|replace)
    GET    /api/backups           POST /api/backups (back up now)
    GET    /api/backups/{name}    (zip download)   POST /api/backups/{name}/restore
    GET    /api/trash             POST /api/trash/{name}/restore
    POST   /api/live/analyze      (raw 16-bit PCM of the newest ~0.6 s → live numbers)
    GET    /api/drills            POST (multipart: file, drill_id, name, phrase, score, result)
    DELETE /api/drills/{id}       (→ trash)
    GET    /api/log               POST {kind, name, date?, dur_s?, data?}   DELETE /api/log/{id}
    PUT    /api/log/monitor/{date}  (one everyday-monitor summary per computer per day)
    GET    /api/sync/status       GET /api/sync/syncthing   POST /api/sync/{inspect,create,join,
                                  pause,now,leave,held}     PUT /api/sync/device
Static (same URLs the dashboard always fetched):
    /recordings.json  /analysis/*  /audio/*  /originals/*  /targets.json  /targets/*  + the app
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path

# --data must be applied before analyze.py computes its paths.
_pre = argparse.ArgumentParser(add_help=False)
_pre.add_argument("--data")
_pre.add_argument("--backups")
_known, _ = _pre.parse_known_args()
if _known.data:
    os.environ["VOICE_GARDEN_DATA"] = str(Path(_known.data).expanduser().resolve())

import numpy as np
import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

import analyze as az
import claude_coach as cc
import praat_engine
import stt as speech
import sync as vsync
from datastore import DataStore

az.utf8_stdio()  # before anything prints (Windows pipes default to cp1252)

# PyInstaller unpacks bundled files here; otherwise it's the repo root.
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", az.ROOT))
DATA = az.APP_PUBLIC
TARGETS_DIR = DATA / "targets"
TARGETS_JSON = DATA / "targets.json"
SETTINGS_JSON = DATA / "settings.json"
DEFAULT_SETTINGS = {
    "active_targets": [],
    "register_floor": az.DEFAULT_REGISTER_FLOOR,
    "register_floor_custom": False,
    "default_passage": 1,
    # optional Claude analysis (off by default; the API key is NOT stored here)
    "claude_enabled": False,
    "claude_auto": False,
    "claude_api_model": cc.DEFAULT_API_MODEL,
    "claude_cli_model": "",
    # Conversation tab
    "stt_enabled": False,
    "convo_custom_prompts": [],
    # Today tab: goals + drill targets follow you; the reminder and monitor settings are per computer
    "goals": [],
    "practice_targets": {},
    "reminder_time": "",
    "monitor_nudges": True,
    "monitor_nudge_minutes": 2,
}
FLOOR_RANGE = (100.0, 250.0)
# Backups live NEXT TO the data folder (desktop: …/Voice Garden/backups), or in
# <repo>/backups for the dev layout. Override with --backups.
if _known.backups:
    BACKUPS = Path(_known.backups).expanduser().resolve()
elif os.environ.get("VOICE_GARDEN_DATA"):
    BACKUPS = DATA.parent / "backups"
else:
    BACKUPS = az.ROOT / "backups"
STORE = DataStore(DATA, BACKUPS, az.load_recordings, az.save_recordings)
APP_VERSION = os.environ.get("VOICE_GARDEN_APP_VERSION", "dev")

_lock = threading.Lock()  # one writer at a time for the JSON stores

app = FastAPI(title="Voice Garden")


# ------------------------------------------------- sync between computers ---
# Off until the person sets it up. Their computers share one pool folder
# (via Syncthing); see sync.py for the format.
def _sync_settings_changed(keys: set[str]) -> None:
    if "register_floor" in keys:  # another computer moved the floor: follow it here
        _refresh_registers()


SYNC = vsync.SyncEngine(
    STORE, _lock,
    read_settings=lambda: _settings(),
    write_settings=lambda s: _write_json(SETTINGS_JSON, s),
    on_settings=_sync_settings_changed,
    app_version=lambda: APP_VERSION,
)


@app.middleware("http")
async def _nudge_sync(request, call_next):
    """After anything that changes data, let sync send it soon (debounced)."""
    response = await call_next(request)
    path = request.url.path
    if (request.method in ("POST", "PUT", "PATCH", "DELETE") and path.startswith("/api/")
            and not path.startswith(("/api/sync", "/api/live")) and response.status_code < 400):
        SYNC.nudge(3)
    return response


# ------------------------------------------------- background re-analysis ---
# When the analysis itself improves (az.ANALYSIS_VERSION goes up), stored takes
# and target voices are re-measured from their own audio in the background so
# old and new takes stay comparable. Labels, notes, dates and files are kept.
REANALYSIS = {"running": False, "done": 0, "total": 0, "failed": 0, "version": az.ANALYSIS_VERSION,
              "task": "analysis"}
_METRIC_KEYS = ("duration_s", "pitch", "formants", "voice_quality", "intensity", "weight",
                "register", "analysis_version")


ALL_KINDS = ("take", "target", "lab", "clip", "attempt", "answer", "drill")


def _pending_work() -> list[tuple[str, int]]:
    return [(k, e["id"]) for k in ALL_KINDS for e in STORE.items(k) if az.needs_reanalysis(e)]


def _refresh_registers(floor: float | None = None, *, track: bool = False) -> int:
    """Recompute register numbers from the stored pitch frames (no audio) for
    every entry measured with another floor or an older register format."""
    floor = floor or _floor()
    work = [(k, e["id"]) for k in ALL_KINDS for e in STORE.items(k) if az.needs_register_refresh(e, floor)]
    if track and work:
        REANALYSIS.update(running=True, done=0, total=len(work), failed=0, task="register")
    for kind in ALL_KINDS:
        ids = {i for k, i in work if k == kind}
        if not ids:
            continue
        fresh: dict[int, dict] = {}
        for e in STORE.items(kind):
            if e["id"] in ids:
                head = az.refresh_register(DATA / e["detail"], floor)
                if head:
                    fresh[e["id"]] = head
                if track:
                    REANALYSIS["done"] += 1
        with _lock:  # merge into the current list so edits made meanwhile survive
            items = STORE.items(kind)
            for e in items:
                if e["id"] in fresh:
                    e["register"] = fresh[e["id"]]
            STORE.save_items(kind, items)
    if track and work:
        REANALYSIS["running"] = False
    return len(work)


def _after_data_change() -> None:
    """After an import / restore: settings may have come from an older install,
    and clips may have been measured with another floor."""
    _migrate_settings()
    _refresh_registers()


def _background_upkeep() -> None:
    n = _refresh_registers(track=True)
    if n:
        print(f"🎚️  Updated register numbers for {n} stored clip(s).", flush=True)
    _reanalyze_all()


def _reanalyze_all() -> None:
    work = _pending_work()
    if not work:
        return
    REANALYSIS.update(running=True, done=0, total=len(work), failed=0, task="analysis")
    with _lock:
        STORE.backup(f"auto-before-reanalysis-v{az.ANALYSIS_VERSION}")
    print(f"🔬 Re-analyzing {len(work)} stored clip(s) with analysis v{az.ANALYSIS_VERSION}…", flush=True)
    for kind, item_id in work:
        entry = next((e for e in STORE.items(kind) if e["id"] == item_id), None)
        if entry is None or not az.needs_reanalysis(entry):
            REANALYSIS["done"] += 1
            continue
        try:
            fresh = az.reanalyze_entry(entry, DATA, _floor())
            patch = {k: fresh[k] for k in _METRIC_KEYS if k in fresh}
            patch.pop("analysis_note", None)
        except Exception as exc:  # noqa: BLE001 - any failure: keep old numbers, don't retry forever
            REANALYSIS["failed"] += 1
            patch = {"analysis_version": az.ANALYSIS_VERSION, "analysis_note": f"kept older analysis ({exc})"}
        with _lock:  # merge into the CURRENT list so edits made meanwhile survive
            items = STORE.items(kind)
            for e in items:
                if e["id"] == item_id:
                    e.update(patch)
            STORE.save_items(kind, items)
        REANALYSIS["done"] += 1
    REANALYSIS["running"] = False
    print("🔬 Re-analysis complete.", flush=True)


# ---------------------------------------------------------------- helpers ---
def _read_json(path: Path, default):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def _write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=2))
    tmp.replace(path)


def _save_upload(upload: UploadFile) -> Path:
    name = Path(upload.filename or "recording.webm").name
    tmpdir = Path(tempfile.mkdtemp(prefix="vg-upload-"))
    dest = tmpdir / name
    with dest.open("wb") as fh:
        shutil.copyfileobj(upload.file, fh)
    if dest.stat().st_size == 0:
        raise HTTPException(400, "The uploaded file is empty.")
    return dest


def _analyze(src: Path, **kw) -> dict:
    try:
        return az.analyze_into(src, **kw)
    except ValueError as exc:  # undecodable / too short
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:  # pragma: no cover - surfaced to the UI
        raise HTTPException(500, f"Analysis failed: {exc}") from exc
    finally:
        shutil.rmtree(src.parent, ignore_errors=True)


def _settings() -> dict:
    return {**DEFAULT_SETTINGS, **_read_json(SETTINGS_JSON, {})}


def _floor() -> float:
    try:
        return float(_settings()["register_floor"])
    except (TypeError, ValueError):
        return az.DEFAULT_REGISTER_FLOOR


def _migrate_settings() -> None:
    """The register floor used to default to 130 Hz with no way to change it.
    Move installs still on that old default to the new one (165 Hz); a floor the
    user picked themselves (register_floor_custom) is never touched."""
    raw = _read_json(SETTINGS_JSON, None)
    if raw and not raw.get("register_floor_custom") and raw.get("register_floor") == 130.0:
        raw["register_floor"] = az.DEFAULT_REGISTER_FLOOR
        _write_json(SETTINGS_JSON, raw)


# --------------------------------------------------------------- API: misc ---
@app.get("/api/health")
def health():
    return {
        "ok": True,
        "data_dir": str(DATA),
        "backups_dir": str(BACKUPS),
        "app_version": APP_VERSION,
        "ffmpeg": az.ffmpeg_exe(),
        "engine": praat_engine.engine_name(),
    }


@app.get("/api/reanalysis")
def reanalysis_status():
    return REANALYSIS


@app.get("/api/settings")
def get_settings():
    return _settings()


@app.put("/api/settings")
def put_settings(body: dict):
    body = {k: v for k, v in body.items() if k in DEFAULT_SETTINGS and k != "register_floor_custom"}
    if "register_floor" in body:
        try:
            fl = round(float(body["register_floor"]))
        except (TypeError, ValueError) as exc:
            raise HTTPException(400, "register_floor must be a number") from exc
        if not FLOOR_RANGE[0] <= fl <= FLOOR_RANGE[1]:
            raise HTTPException(400, f"register_floor must be between {FLOOR_RANGE[0]:.0f} and {FLOOR_RANGE[1]:.0f} Hz")
        body["register_floor"] = float(fl)
        body["register_floor_custom"] = True
    if "convo_custom_prompts" in body:
        cp = body["convo_custom_prompts"]
        if not isinstance(cp, list):
            raise HTTPException(400, "convo_custom_prompts must be a list")
        body["convo_custom_prompts"] = [str(x).strip()[:400] for x in cp if str(x).strip()][:500]
    for k in ("claude_enabled", "claude_auto", "stt_enabled", "monitor_nudges"):
        if k in body:
            body[k] = bool(body[k])
    if "goals" in body:
        g = body["goals"]
        if not isinstance(g, list) or len(g) > 50 or not all(isinstance(x, dict) for x in g):
            raise HTTPException(400, "goals must be a list of objects")
        if len(json.dumps(g)) > 20000:
            raise HTTPException(400, "goals are too large")
    if "practice_targets" in body and not isinstance(body["practice_targets"], dict):
        raise HTTPException(400, "practice_targets must be an object")
    for k, lo, hi in (("monitor_nudge_minutes", 1, 30),):
        if k in body:
            try:
                body[k] = int(max(lo, min(hi, int(body[k]))))
            except (TypeError, ValueError) as exc:
                raise HTTPException(400, f"{k} must be a number") from exc
    if "reminder_time" in body:
        rt = str(body["reminder_time"] or "")
        if rt and not (len(rt) == 5 and rt[2] == ":" and rt[:2].isdigit() and rt[3:].isdigit()):
            raise HTTPException(400, "reminder_time must be HH:MM")
        body["reminder_time"] = rt
    if body.get("claude_api_model", cc.DEFAULT_API_MODEL) not in cc.API_MODELS:
        raise HTTPException(400, "Unknown Claude model")
    if body.get("claude_cli_model", "") not in cc.CLI_MODELS:
        raise HTTPException(400, "Unknown Claude Code model")
    with _lock:
        before = _floor()
        merged = {**_settings(), **body}
        _write_json(SETTINGS_JSON, merged)
    if merged["register_floor"] != before:
        # every stored clip's register numbers follow the new floor (from the
        # saved pitch frames — fast, no audio needed)
        merged = {**merged, "refreshed": _refresh_registers(merged["register_floor"])}
    return merged


# --------------------------------------------------------- API: recordings ---
@app.get("/api/recordings")
def list_recordings():
    return az.load_recordings()


@app.post("/api/recordings")
def add_recording(
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    label: str = Form(...),
    note: str = Form(""),
    date: str = Form(""),
    floor: float | None = Form(None),
    passage_id: int | None = Form(None),
    passage_name: str = Form(""),
):
    src = _save_upload(file)
    with _lock:
        recordings = az.load_recordings()
        rec_id = max((r["id"] for r in recordings), default=0) + 1
        entry = _analyze(
            src, rec_id=rec_id, audio_dir=az.AUDIO_DIR, analysis_dir=az.ANALYSIS_DIR,
            floor=floor or _floor(),
        )
        entry.update({
            "label": label.strip() or "practice",
            "note": note.strip(),
            "date": date or datetime.now().astimezone().strftime("%Y-%m-%d"),
            "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        })
        if passage_id is not None:
            entry["passage_id"] = passage_id
            entry["passage_name"] = passage_name.strip()
        recordings.append(entry)
        recordings.sort(key=lambda r: r["id"])
        az.save_recordings(recordings)
    s = _settings()
    if s["claude_enabled"] and s["claude_auto"] and _claude_route():
        threading.Thread(target=_claude_run_safe, args=(entry["id"],), daemon=True).start()
    return entry


@app.patch("/api/recordings/{rec_id}")
def edit_recording(rec_id: int, body: dict):
    with _lock:
        recordings = az.load_recordings()
        entry = next((r for r in recordings if r["id"] == rec_id), None)
        if not entry:
            raise HTTPException(404, "No such recording")
        for k in ("label", "note", "date"):
            if k in body:
                entry[k] = str(body[k])
        az.save_recordings(recordings)
    return entry


@app.delete("/api/recordings/{rec_id}")
def delete_recording(rec_id: int):
    with _lock:
        recordings = az.load_recordings()
        entry = next((r for r in recordings if r["id"] == rec_id), None)
        if not entry:
            raise HTTPException(404, "No such recording")
        STORE.to_trash("take", entry)  # files kept, restorable
        recordings.remove(entry)
        az.save_recordings(recordings)
    return {"deleted": rec_id}


# ------------------------------------------------------------ API: targets ---
@app.get("/api/targets")
def list_targets():
    return _read_json(TARGETS_JSON, [])


@app.post("/api/targets")
def add_target(
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    name: str = Form(...),
    note: str = Form(""),
):
    src = _save_upload(file)
    with _lock:
        targets = _read_json(TARGETS_JSON, [])
        tid = max((t["id"] for t in targets), default=0) + 1
        entry = _analyze(
            src, rec_id=tid, audio_dir=TARGETS_DIR / "audio",
            analysis_dir=TARGETS_DIR / "analysis", url_prefix="targets/", floor=_floor(),
        )
        entry.update({
            "name": name.strip() or f"Target {tid}",
            "note": note.strip(),
            "date": datetime.now().astimezone().strftime("%Y-%m-%d"),
        })
        targets.append(entry)
        _write_json(TARGETS_JSON, targets)
        # a freshly added target becomes active by default
        s = _settings()
        if tid not in s["active_targets"]:
            s["active_targets"] = [*s["active_targets"], tid]
            _write_json(SETTINGS_JSON, s)
    return entry


@app.patch("/api/targets/{tid}")
def edit_target(tid: int, body: dict):
    with _lock:
        targets = _read_json(TARGETS_JSON, [])
        entry = next((t for t in targets if t["id"] == tid), None)
        if not entry:
            raise HTTPException(404, "No such target")
        for k in ("name", "note"):
            if k in body:
                entry[k] = str(body[k])
        _write_json(TARGETS_JSON, targets)
    return entry


@app.delete("/api/targets/{tid}")
def delete_target(tid: int):
    with _lock:
        targets = _read_json(TARGETS_JSON, [])
        entry = next((t for t in targets if t["id"] == tid), None)
        if not entry:
            raise HTTPException(404, "No such target")
        STORE.to_trash("target", entry)
        targets.remove(entry)
        _write_json(TARGETS_JSON, targets)
        s = _settings()
        s["active_targets"] = [t for t in s["active_targets"] if t != tid]
        _write_json(SETTINGS_JSON, s)
    return {"deleted": tid}


# ------------------------------------------------- API: Analyze tab (lab) ---
# One-off clips analyzed with the same engine but kept OUT of takes, trends and
# coaching: a friend's voice, a non-goal clip, an experiment.
def _now() -> datetime:
    return datetime.now().astimezone()


def _add_to(kind: str, src: Path, fields: dict) -> dict:
    """Analyze `src` into collection `kind` (files under its own folder)."""
    with _lock:
        items = STORE.items(kind)
        new_id = max((i["id"] for i in items), default=0) + 1
        base = DATA / STORE.prefix(kind)
        entry = _analyze(
            src, rec_id=new_id, audio_dir=base / "audio", analysis_dir=base / "analysis",
            url_prefix=STORE.prefix(kind), floor=_floor(),
        )
        entry.update({
            "date": _now().strftime("%Y-%m-%d"),
            "created_at": _now().isoformat(timespec="seconds"),
            **fields,
        })
        items.append(entry)
        STORE.save_items(kind, items)
    return entry


def _find(kind: str, item_id: int) -> dict:
    e = next((i for i in STORE.items(kind) if i["id"] == item_id), None)
    if e is None:
        raise HTTPException(404, "Not found")
    return e


def _patch(kind: str, item_id: int, body: dict, keys: tuple[str, ...]) -> dict:
    with _lock:
        items = STORE.items(kind)
        e = next((i for i in items if i["id"] == item_id), None)
        if e is None:
            raise HTTPException(404, "Not found")
        for k in keys:
            if k in body:
                e[k] = str(body[k])
        STORE.save_items(kind, items)
    return e


def _trash(kind: str, item_id: int, children_kind: str | None = None) -> dict:
    with _lock:
        items = STORE.items(kind)
        e = next((i for i in items if i["id"] == item_id), None)
        if e is None:
            raise HTTPException(404, "Not found")
        children: list[tuple[str, dict]] = []
        if children_kind:
            kids = STORE.items(children_kind)
            mine = [c for c in kids if c.get("clip_id") == item_id]
            children = [(children_kind, c) for c in mine]
            STORE.save_items(children_kind, [c for c in kids if c.get("clip_id") != item_id])
        STORE.to_trash(kind, e, children)
        STORE.save_items(kind, [i for i in items if i["id"] != item_id])
    return {"deleted": item_id}


@app.get("/api/lab")
def list_lab():
    return STORE.items("lab")


@app.post("/api/lab")
def add_lab(
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    name: str = Form(""),
    note: str = Form(""),
):
    src = _save_upload(file)
    return _add_to("lab", src, {"name": name.strip() or Path(file.filename or "clip").stem, "note": note.strip()})


@app.patch("/api/lab/{item_id}")
def edit_lab(item_id: int, body: dict):
    return _patch("lab", item_id, body, ("name", "note"))


@app.delete("/api/lab/{item_id}")
def delete_lab(item_id: int):
    return _trash("lab", item_id)


@app.post("/api/lab/{item_id}/to-target")
def lab_to_target(item_id: int):
    """Copy an analyzed one-off into the target voices (same numbers, no re-run)."""
    src = _find("lab", item_id)
    with _lock:
        targets = STORE.items("target")
        tid = max((t["id"] for t in targets), default=0) + 1
        entry = STORE._copy_entry(DATA, src, tid, "targets/")
        entry.pop("uid", None)  # a new item in its own right (gets its own sync id)
        entry["name"] = src.get("name") or f"Target {tid}"
        targets.append(entry)
        STORE.save_items("target", targets)
        s = _settings()
        s["active_targets"] = [*s["active_targets"], tid]
        _write_json(SETTINGS_JSON, s)
    return entry


# ------------------------------------------------------ API: Mimic game ---
MAX_CLIP_S = 30.0


@app.get("/api/mimic/clips")
def list_clips():
    return STORE.items("clip")


@app.post("/api/mimic/clips")
def add_clip(
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    name: str = Form(""),
    transcript: str = Form(""),
    start: float | None = Form(None),
    end: float | None = Form(None),
):
    raw = _save_upload(file)
    if start is not None and end is not None and end - start > MAX_CLIP_S + 0.05:
        shutil.rmtree(raw.parent, ignore_errors=True)
        raise HTTPException(400, f"Clips can be at most {MAX_CLIP_S:.0f} seconds — choose a shorter section.")
    wav = raw.parent / "clip.wav"
    try:
        az.prepare_wav(raw, wav, start=start, end=end)
    except ValueError as exc:
        shutil.rmtree(raw.parent, ignore_errors=True)
        raise HTTPException(422, str(exc)) from exc
    raw.unlink(missing_ok=True)
    dur = az.load_sound(wav).duration if wav.exists() else 0
    if dur > MAX_CLIP_S + 0.5:
        shutil.rmtree(wav.parent, ignore_errors=True)
        raise HTTPException(400, f"That clip is {dur:.0f} s long — pick a section of {MAX_CLIP_S:.0f} s or less.")
    return _add_to("clip", wav, {
        "name": name.strip() or Path(file.filename or "clip").stem,
        "transcript": transcript.strip(),
        "source_file": file.filename or "",
    })


@app.patch("/api/mimic/clips/{item_id}")
def edit_clip(item_id: int, body: dict):
    return _patch("clip", item_id, body, ("name", "transcript"))


@app.delete("/api/mimic/clips/{item_id}")
def delete_clip(item_id: int):
    return _trash("clip", item_id, children_kind="attempt")


@app.get("/api/mimic/attempts")
def list_attempts(clip_id: int | None = None):
    items = STORE.items("attempt")
    return [a for a in items if clip_id is None or a.get("clip_id") == clip_id]


@app.post("/api/mimic/clips/{item_id}/attempts")
def add_attempt(item_id: int, file: UploadFile = File(...)):  # noqa: B008 - FastAPI idiom
    clip = _find("clip", item_id)
    raw = _save_upload(file)
    wav = raw.parent / "attempt.wav"
    try:  # exactly as long as the clip, so the two line up second for second
        az.prepare_wav(raw, wav, exact_duration=float(clip.get("duration_s") or 0) or None)
    except ValueError as exc:
        shutil.rmtree(raw.parent, ignore_errors=True)
        raise HTTPException(422, str(exc)) from exc
    raw.unlink(missing_ok=True)
    return _add_to("attempt", wav, {"clip_id": item_id, "name": f"attempt at {clip.get('name', '')}"})


@app.delete("/api/mimic/attempts/{item_id}")
def delete_attempt(item_id: int):
    return _trash("attempt", item_id)


# ------------------------------------------------- API: Claude analysis ---
KEYS = cc.KeyStore(DATA)
CLAUDE_BUSY: set[int] = set()
CLAUDE_ERRORS: dict[int, str] = {}


def _claude_route() -> str | None:
    if KEYS.get():
        return "api"
    info = cc.cli_info()
    return "claude-code" if info else None


def _chrono(r: dict) -> tuple:
    return (r.get("date") or "", r.get("created_at") or "", r["id"])


def _claude_run(rec_id: int) -> dict:
    recs = az.load_recordings()
    take = next((r for r in recs if r["id"] == rec_id), None)
    if take is None:
        raise HTTPException(404, "No such take")
    if rec_id in CLAUDE_BUSY:
        raise HTTPException(409, "Claude is already looking at this take")
    CLAUDE_BUSY.add(rec_id)
    CLAUDE_ERRORS.pop(rec_id, None)
    try:
        detail = _read_json(DATA / take["detail"], None) if take.get("detail") else None
        history = sorted((r for r in recs if _chrono(r) < _chrono(take)), key=_chrono)
        s = _settings()
        targets = [t for t in _read_json(TARGETS_JSON, []) if t["id"] in s["active_targets"]]
        try:
            out = cc.analyze(take, detail, history, targets, key=KEYS.get(),
                             api_model=s["claude_api_model"], cli_model=s["claude_cli_model"])
        except RuntimeError as exc:
            CLAUDE_ERRORS[rec_id] = str(exc)
            raise HTTPException(502, str(exc)) from exc
        out["created_at"] = _now().isoformat(timespec="seconds")
        with _lock:  # merge into the current list
            recs = az.load_recordings()
            for r in recs:
                if r["id"] == rec_id:
                    r["claude"] = out
            az.save_recordings(recs)
        return out
    finally:
        CLAUDE_BUSY.discard(rec_id)


def _claude_run_safe(rec_id: int) -> None:
    try:
        _claude_run(rec_id)
    except HTTPException:
        pass  # kept in CLAUDE_ERRORS for the UI


@app.get("/api/claude/status")
def claude_status(refresh: bool = False):
    s = _settings()
    key = KEYS.get()
    cli = cc.cli_info(force=refresh)
    return {
        "enabled": s["claude_enabled"],
        "auto": s["claude_auto"],
        "api_model": s["claude_api_model"],
        "cli_model": s["claude_cli_model"],
        "api_models": cc.API_MODELS,
        "cli_models": cc.CLI_MODELS,
        "key": cc.hint(key),
        "key_from_env": KEYS.from_env(),
        "cli": cli,
        "route": "api" if key else ("claude-code" if cli else None),
        "busy": sorted(CLAUDE_BUSY),
        "errors": CLAUDE_ERRORS,
    }


@app.put("/api/claude/key")
def claude_key(body: dict):
    key = (body.get("api_key") or "").strip()
    if key and not key.startswith("sk-"):
        raise HTTPException(400, "That doesn't look like an Anthropic API key (they start with sk-ant-)")
    KEYS.set(key or None)
    return claude_status()


@app.post("/api/recordings/{rec_id}/claude")
def claude_analyze(rec_id: int):
    if not _claude_route():
        raise HTTPException(400, "Add an API key or install Claude Code first")
    return _claude_run(rec_id)


@app.delete("/api/recordings/{rec_id}/claude")
def claude_forget(rec_id: int):
    with _lock:
        recs = az.load_recordings()
        for r in recs:
            if r["id"] == rec_id:
                r.pop("claude", None)
        az.save_recordings(recs)
    CLAUDE_ERRORS.pop(rec_id, None)
    return {"ok": True}


# ------------------------------------------------- API: Conversation tab ---
# Models (speech-to-text) live beside the data and backups folders, never in
# the data folder, so exports and backups stay small.
MODELS = Path(os.environ.get("VOICE_GARDEN_MODELS") or (BACKUPS.parent / "models")).expanduser()
STT = speech.SpeechToText(MODELS)
MAX_ANSWER_S = 150.0


@app.get("/api/convo/answers")
def list_answers():
    return STORE.items("answer")


@app.post("/api/convo/answers")
def add_answer(
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    session_id: str = Form(...),
    session_started: str = Form(""),
    mode: str = Form("test"),
    deck: str = Form(""),
    prompt: str = Form(""),
    prompt_by: str = Form("deck"),
    turn: int = Form(0),
    think_s: float = Form(0.0),
    transcript: str = Form(""),
):
    src = _save_upload(file)
    return _add_to("answer", src, {
        "name": prompt.strip()[:120] or f"answer {turn + 1}",
        "session_id": session_id.strip()[:64],
        "session_started": session_started.strip(),
        "mode": "practice" if mode == "practice" else "test",
        "deck": deck.strip()[:80],
        "prompt": prompt.strip(),
        "prompt_by": prompt_by if prompt_by in ("deck", "claude", "script", "custom") else "deck",
        "turn": int(turn),
        "think_s": round(float(think_s), 1),
        "transcript": transcript.strip(),
    })


@app.patch("/api/convo/answers/{item_id}")
def edit_answer(item_id: int, body: dict):
    return _patch("answer", item_id, body, ("transcript", "note"))


@app.delete("/api/convo/answers/{item_id}")
def delete_answer(item_id: int):
    return _trash("answer", item_id)


@app.delete("/api/convo/sessions/{session_id}")
def delete_session(session_id: str):
    ids = [a["id"] for a in STORE.items("answer") if a.get("session_id") == session_id]
    if not ids:
        raise HTTPException(404, "No such session")
    for i in ids:
        _trash("answer", i)
    return {"deleted": len(ids)}


@app.get("/api/stt/status")
def stt_status():
    return {**STT.status(), "enabled": bool(_settings().get("stt_enabled"))}


@app.post("/api/stt/install")
def stt_install():
    if not speech.engine_available():
        raise HTTPException(500, "The speech engine isn't included in this build")
    STT.install_async()
    return stt_status()


@app.delete("/api/stt")
def stt_remove():
    STT.remove()
    return stt_status()


@app.post("/api/stt/transcribe")
def stt_transcribe(file: UploadFile = File(...)):  # noqa: B008 - FastAPI idiom
    if not STT.installed():
        raise HTTPException(409, "The speech model isn't installed")
    src = _save_upload(file)
    try:
        wav = src.parent / "speech.wav"
        az.prepare_wav(src, wav)
        sound = az.load_sound(wav)
        dur = sound.duration
        if dur > MAX_ANSWER_S + 5:
            raise HTTPException(400, "That recording is too long to transcribe here")
        t0 = time.perf_counter()
        text = STT.transcribe(sound)
        return {"text": text, "audio_s": round(dur, 1), "took_s": round(time.perf_counter() - t0, 1)}
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        shutil.rmtree(src.parent, ignore_errors=True)


@app.post("/api/convo/reply")
def convo_reply(body: dict):
    """The Claude conversation partner's next line."""
    if not _claude_route():
        raise HTTPException(400, "Add an API key or install Claude Code first")
    s = _settings()
    scenario = body.get("scenario") if isinstance(body.get("scenario"), dict) else {}
    turns = [t for t in body.get("turns") or [] if isinstance(t, dict)]
    try:
        return cc.converse(scenario, turns, bool(body.get("final")), key=KEYS.get(),
                           api_model=s["claude_api_model"], cli_model=s["claude_cli_model"])
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc


# --------------------------------------------------------------- API: Live tab ---
# Real-time numbers: the page streams the newest ~0.6 s of mic audio (16-bit PCM)
# a few times a second; the same Praat measures as a stored take come back for
# the newest moment. Nothing is stored.
LIVE_MAX_S = 4.0


def _live_ceiling() -> float:
    """Formant ceiling most of the person's takes were measured with (so live
    resonance matches the Garden's numbers)."""
    counts: dict[float, int] = {}
    for r in az.load_recordings()[-20:]:
        c = (r.get("formants") or {}).get("ceiling_hz")
        if c:
            counts[float(c)] = counts.get(float(c), 0) + 1
    return max(counts, key=lambda c: counts[c]) if counts else az.FORMANT_CEILING


_LIVE_CEILING = {"value": None, "at": 0.0}


@app.post("/api/live/analyze")
async def live_analyze(request: Request, sr: int = 16000, step: float = 0.12, ref_db: float | None = None):
    if not 8000 <= sr <= 48000:
        raise HTTPException(400, "sr must be 8000–48000")
    body = await request.body()
    if len(body) > LIVE_MAX_S * sr * 2 or len(body) % 2:
        raise HTTPException(400, "Send up to 4 s of mono 16-bit PCM.")
    x = np.frombuffer(body, dtype="<i2").astype(np.float32) / 32768.0
    now = time.time()
    if _LIVE_CEILING["value"] is None or now - _LIVE_CEILING["at"] > 60:
        _LIVE_CEILING.update(value=_live_ceiling(), at=now)
    return await run_in_threadpool(az.live_frame, x, sr, _LIVE_CEILING["value"], min(max(step, 0.02), 1.0), ref_db)


# ------------------------------------------------- API: intonation drills ---
@app.get("/api/drills")
def list_drills():
    return STORE.items("drill")


@app.post("/api/drills")
def add_drill(
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    drill_id: str = Form(...),
    name: str = Form(""),
    phrase: str = Form(""),
    score: float | None = Form(None),
    result: str = Form("{}"),
):
    try:
        res = json.loads(result) if result else {}
        if not isinstance(res, dict):
            raise ValueError
    except ValueError as exc:
        raise HTTPException(400, "result must be a JSON object") from exc
    if len(result) > 20000:
        raise HTTPException(400, "result is too large")
    src = _save_upload(file)
    return _add_to("drill", src, {
        "name": name.strip()[:80] or drill_id,
        "drill_id": drill_id.strip()[:40],
        "phrase": phrase.strip()[:200],
        "score": None if score is None else round(float(score), 1),
        "result": res,
    })


@app.delete("/api/drills/{item_id}")
def delete_drill(item_id: int):
    return _trash("drill", item_id)


# ------------------------------------------------------- API: practice log ---
# Routines, live practice, check-ins and everyday-monitor day summaries. No audio.
LOG_KINDS = ("routine", "practice", "checkin", "monitor")


def _log_fields(body: dict) -> dict:
    kind = str(body.get("kind", ""))
    if kind not in LOG_KINDS:
        raise HTTPException(400, f"kind must be one of {', '.join(LOG_KINDS)}")
    data = body.get("data") or {}
    if not isinstance(data, dict) or len(json.dumps(data)) > 20000:
        raise HTTPException(400, "data must be a small object")
    date = str(body.get("date") or _now().strftime("%Y-%m-%d"))[:10]
    try:
        datetime.strptime(date, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(400, "date must be YYYY-MM-DD") from exc
    return {
        "kind": kind,
        "name": str(body.get("name", ""))[:80],
        "date": date,
        "dur_s": round(max(0.0, min(86400.0, float(body.get("dur_s") or 0))), 1),
        "data": data,
    }


@app.get("/api/log")
def list_log():
    return STORE.items("log")


@app.post("/api/log")
def add_log(body: dict):
    fields = _log_fields(body)
    with _lock:
        items = STORE.items("log")
        entry = {"id": max((i["id"] for i in items), default=0) + 1,
                 "created_at": _now().isoformat(timespec="seconds"), **fields}
        items.append(entry)
        STORE.save_items("log", items)
    return entry


@app.put("/api/log/monitor/{date}")
def upsert_monitor_day(date: str, body: dict):
    """One everyday-monitor summary per computer per day, updated as the day goes."""
    fields = _log_fields({**body, "kind": "monitor", "date": date})
    device = str(body.get("device") or SYNC.device_name())[:60]
    with _lock:
        items = STORE.items("log")
        entry = next((i for i in items if i.get("kind") == "monitor" and i.get("date") == fields["date"]
                      and i.get("device") == device), None)
        if entry is None:
            entry = {"id": max((i["id"] for i in items), default=0) + 1,
                     "created_at": _now().isoformat(timespec="seconds"), "device": device}
            items.append(entry)
        entry.update(fields, updated_at=_now().isoformat(timespec="seconds"))
        STORE.save_items("log", items)
    return entry


@app.delete("/api/log/{item_id}")
def delete_log(item_id: int):
    return _trash("log", item_id)


# ----------------------------------------------------------- API: passages ---
@app.get("/api/passages")
def list_passages():
    return {"passages": STORE.passages(), "default_id": _settings()["default_passage"]}


def _passage_body(body: dict) -> tuple[str, str]:
    name = str(body.get("name", "")).strip()
    text = str(body.get("text", "")).strip()
    if not text:
        raise HTTPException(400, "A passage needs some text to read.")
    return name or text[:40], text


@app.post("/api/passages")
def add_passage(body: dict):
    name, text = _passage_body(body)
    with _lock:
        ps = STORE.passages()
        pid = max((p["id"] for p in ps), default=0) + 1
        ps.append({"id": pid, "name": name, "text": text})
        STORE.save_passages(ps)
        if body.get("make_default"):
            _write_json(SETTINGS_JSON, {**_settings(), "default_passage": pid})
    return list_passages()


@app.put("/api/passages/{pid}")
def edit_passage(pid: int, body: dict):
    with _lock:
        ps = STORE.passages()
        p = next((x for x in ps if x["id"] == pid), None)
        if not p:
            raise HTTPException(404, "No such passage")
        if "text" in body or "name" in body:
            p["name"], p["text"] = _passage_body({**p, **body})
            p.pop("builtin", None)
        STORE.save_passages(ps)
        if body.get("make_default"):
            _write_json(SETTINGS_JSON, {**_settings(), "default_passage": pid})
    return list_passages()


@app.delete("/api/passages/{pid}")
def delete_passage(pid: int):
    with _lock:
        ps = [p for p in STORE.passages() if p["id"] != pid]
        STORE.save_passages(ps)
        s = _settings()
        if s["default_passage"] == pid:
            _write_json(SETTINGS_JSON, {**s, "default_passage": ps[0]["id"] if ps else None})
    return list_passages()


# ---------------------------------------------------- API: export / import ---
def _zip_response(path: Path, filename: str, cleanup: bool) -> FileResponse:
    return FileResponse(
        path,
        media_type="application/zip",
        filename=filename,
        background=BackgroundTask(lambda: shutil.rmtree(path.parent, ignore_errors=True)) if cleanup else None,
    )


@app.get("/api/export")
def export_data():
    tmp = Path(tempfile.mkdtemp(prefix="vg-export-"))
    name = f"voice-garden-export-{datetime.now().astimezone().strftime('%Y-%m-%d')}.zip"
    with _lock:
        STORE.export_zip(tmp / name, APP_VERSION)
    return _zip_response(tmp / name, name, cleanup=True)


@app.post("/api/import")
def import_data(
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    mode: str = Form("merge"),
):
    if mode not in ("merge", "replace"):
        raise HTTPException(400, "mode must be merge or replace")
    src = _save_upload(file)
    try:
        with _lock:
            result = STORE.import_zip(src, mode)
        _after_data_change()
        return result
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        shutil.rmtree(src.parent, ignore_errors=True)


@app.get("/api/backups")
def list_backups():
    return {"dir": str(BACKUPS), "backups": STORE.list_backups()}


@app.post("/api/backups")
def make_backup():
    with _lock:
        name = STORE.backup("manual")
    return {"name": name, **list_backups()}


@app.get("/api/backups/{name}")
def download_backup(name: str):
    try:
        p = STORE.backup_path(name)
    except FileNotFoundError as exc:
        raise HTTPException(404, "No such backup") from exc
    return _zip_response(p, p.name, cleanup=False)


@app.post("/api/backups/{name}/restore")
def restore_backup(name: str):
    try:
        p = STORE.backup_path(name)
    except FileNotFoundError as exc:
        raise HTTPException(404, "No such backup") from exc
    # copy first: the pre-restore backup may prune old auto backups
    tmp = Path(tempfile.mkdtemp(prefix="vg-restore-")) / p.name
    shutil.copy2(p, tmp)
    try:
        with _lock:
            result = STORE.import_zip(tmp, "replace")
        _after_data_change()
        return result
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        shutil.rmtree(tmp.parent, ignore_errors=True)


@app.get("/api/trash")
def list_trash():
    return STORE.list_trash()


@app.post("/api/trash/{name}/restore")
def restore_trash(name: str):
    try:
        with _lock:
            result = STORE.restore_from_trash(name)
        _after_data_change()
        return result
    except FileNotFoundError as exc:
        raise HTTPException(404, "Not in the trash") from exc


# --------------------------------------------------------------- API: sync ---
def _sync_do(fn, *args):
    try:
        return fn(*args)
    except vsync.SyncError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/sync/status")
def sync_status():
    return SYNC.status()


@app.get("/api/sync/syncthing")
def sync_syncthing():
    return vsync.syncthing_folders()


@app.post("/api/sync/inspect")
def sync_inspect(body: dict):
    return _sync_do(SYNC.inspect, str(body.get("folder", "")))


def _backup_before_sync(label: str) -> str | None:
    with _lock:
        return STORE.backup(label) if STORE.has_user_data() else None


@app.post("/api/sync/create")
def sync_create(body: dict):
    backup = _backup_before_sync("auto-before-sync")
    out = _sync_do(SYNC.create, str(body.get("folder", "")), str(body.get("name", "")),
                   str(body.get("device_name", "")))
    return {**out, "backup": backup}


@app.post("/api/sync/join")
def sync_join(body: dict):
    backup = _backup_before_sync("auto-before-sync")  # joining merges the pool into this garden
    out = _sync_do(SYNC.join, str(body.get("folder", "")), str(body.get("device_name", "")))
    return {**out, "backup": backup}


@app.post("/api/sync/pause")
def sync_pause(body: dict):
    return SYNC.set_paused(bool(body.get("paused", True)))


@app.post("/api/sync/now")
def sync_now():
    SYNC.nudge(0)
    return SYNC.status()


@app.post("/api/sync/leave")
def sync_leave():
    return SYNC.leave()


@app.post("/api/sync/held")
def sync_held(body: dict):
    action = body.get("action")
    if action not in ("apply", "restore"):
        raise HTTPException(400, "action must be apply or restore")
    return SYNC.resolve_held(action)


@app.put("/api/sync/device")
def sync_device(body: dict):
    return SYNC.rename_device(str(body.get("name", "")))


# ------------------------------------------------------------- static data ---
@app.get("/recordings.json")
def recordings_json():
    return JSONResponse(az.load_recordings(), headers={"Cache-Control": "no-store"})


@app.get("/targets.json")
def targets_json():
    return JSONResponse(_read_json(TARGETS_JSON, []), headers={"Cache-Control": "no-store"})


def mount_static(static_dir: Path | None) -> None:
    for sub in ("audio", "analysis", "originals", "targets", "lab", "mimic", "convo", "drills"):
        (DATA / sub).mkdir(parents=True, exist_ok=True)
        app.mount(f"/{sub}", StaticFiles(directory=DATA / sub), name=sub)
    if static_dir and static_dir.is_dir():
        index = static_dir / "index.html"

        @app.get("/")
        def root():
            return FileResponse(index, headers={"Cache-Control": "no-store"})

        app.mount("/", StaticFiles(directory=static_dir, html=True), name="web")


def main() -> None:
    p = argparse.ArgumentParser(description="Voice Garden local server 🌸")
    p.add_argument("--data", help="Data folder (default: dashboard-react/public)")
    p.add_argument("--backups", help="Backups folder (default: next to the data folder)")
    p.add_argument("--app-version", default=None, help="Version of the app (triggers a backup when it changes)")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument(
        "--static", default=None,
        help="Built dashboard to serve (default: dashboard-react/dist if present)",
    )
    args = p.parse_args()

    static = Path(args.static) if args.static else None
    if static is None:
        for cand in (BUNDLE_ROOT / "web", az.ROOT / "dashboard-react" / "dist"):
            if cand.is_dir():
                static = cand
                break
    global APP_VERSION
    if args.app_version:
        APP_VERSION = args.app_version
    DATA.mkdir(parents=True, exist_ok=True)
    if not az.RECORDINGS_JSON.exists():
        az.save_recordings([])
    made = STORE.startup(APP_VERSION)
    if made:
        print(f"🗂️  Backed up your data before this update → {BACKUPS / made}", flush=True)
    _migrate_settings()
    mount_static(static)
    threading.Thread(target=_background_upkeep, name="upkeep", daemon=True).start()
    SYNC.start()
    print(f"🌸 Voice Garden on http://{args.host}:{args.port}  (data: {DATA})", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
