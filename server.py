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
from datetime import datetime
from pathlib import Path

# --data must be applied before analyze.py computes its paths.
_pre = argparse.ArgumentParser(add_help=False)
_pre.add_argument("--data")
_pre.add_argument("--backups")
_known, _ = _pre.parse_known_args()
if _known.data:
    os.environ["VOICE_GARDEN_DATA"] = str(Path(_known.data).expanduser().resolve())

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

import analyze as az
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
    "default_passage": 1,
}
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


# ------------------------------------------------- background re-analysis ---
# When the analysis itself improves (az.ANALYSIS_VERSION goes up), stored takes
# and target voices are re-measured from their own audio in the background so
# old and new takes stay comparable. Labels, notes, dates and files are kept.
REANALYSIS = {"running": False, "done": 0, "total": 0, "failed": 0, "version": az.ANALYSIS_VERSION}
_METRIC_KEYS = ("duration_s", "pitch", "formants", "voice_quality", "intensity", "weight",
                "register", "analysis_version")


def _pending_work() -> list[tuple[str, int]]:
    work = [("take", r["id"]) for r in az.load_recordings() if az.needs_reanalysis(r)]
    work += [("target", t["id"]) for t in _read_json(TARGETS_JSON, []) if az.needs_reanalysis(t)]
    return work


def _reanalyze_all() -> None:
    work = _pending_work()
    if not work:
        return
    REANALYSIS.update(running=True, done=0, total=len(work), failed=0)
    with _lock:
        STORE.backup(f"auto-before-reanalysis-v{az.ANALYSIS_VERSION}")
    print(f"🔬 Re-analyzing {len(work)} stored clip(s) with analysis v{az.ANALYSIS_VERSION}…", flush=True)
    for kind, item_id in work:
        load = az.load_recordings if kind == "take" else (lambda: _read_json(TARGETS_JSON, []))
        entry = next((e for e in load() if e["id"] == item_id), None)
        if entry is None or not az.needs_reanalysis(entry):
            REANALYSIS["done"] += 1
            continue
        try:
            fresh = az.reanalyze_entry(entry, DATA)
            patch = {k: fresh[k] for k in _METRIC_KEYS if k in fresh}
            patch.pop("analysis_note", None)
        except Exception as exc:  # noqa: BLE001 - any failure: keep old numbers, don't retry forever
            REANALYSIS["failed"] += 1
            patch = {"analysis_version": az.ANALYSIS_VERSION, "analysis_note": f"kept older analysis ({exc})"}
        with _lock:  # merge into the CURRENT list so edits made meanwhile survive
            items = load()
            for e in items:
                if e["id"] == item_id:
                    e.update(patch)
            if kind == "take":
                az.save_recordings(items)
            else:
                _write_json(TARGETS_JSON, items)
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


# --------------------------------------------------------------- API: misc ---
@app.get("/api/health")
def health():
    return {
        "ok": True,
        "data_dir": str(DATA),
        "backups_dir": str(BACKUPS),
        "app_version": APP_VERSION,
        "ffmpeg": az.ffmpeg_exe(),
    }


@app.get("/api/reanalysis")
def reanalysis_status():
    return REANALYSIS


@app.get("/api/settings")
def get_settings():
    return _settings()


@app.put("/api/settings")
def put_settings(body: dict):
    with _lock:
        merged = {**_settings(), **{k: v for k, v in body.items() if k in DEFAULT_SETTINGS}}
        _write_json(SETTINGS_JSON, merged)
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
            floor=floor or _settings()["register_floor"],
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
            analysis_dir=TARGETS_DIR / "analysis", url_prefix="targets/",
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
            return STORE.import_zip(src, mode)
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
            return STORE.import_zip(tmp, "replace")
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
            return STORE.restore_from_trash(name)
    except FileNotFoundError as exc:
        raise HTTPException(404, "Not in the trash") from exc


# ------------------------------------------------------------- static data ---
@app.get("/recordings.json")
def recordings_json():
    return JSONResponse(az.load_recordings(), headers={"Cache-Control": "no-store"})


@app.get("/targets.json")
def targets_json():
    return JSONResponse(_read_json(TARGETS_JSON, []), headers={"Cache-Control": "no-store"})


def mount_static(static_dir: Path | None) -> None:
    for sub in ("audio", "analysis", "originals", "targets"):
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
    mount_static(static)
    threading.Thread(target=_reanalyze_all, name="reanalysis", daemon=True).start()
    print(f"🌸 Voice Garden on http://{args.host}:{args.port}  (data: {DATA})", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
