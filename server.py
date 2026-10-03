"""Voice Garden local server 🌸

Serves the built dashboard plus an API so the app can analyze new takes and
target voices itself — no terminal, no coding agent.

    uv run server.py                       # data in dashboard-react/public (dev layout)
    uv run server.py --data ~/VoiceGarden  # data in its own folder (desktop app)

Endpoints (all JSON):
    GET    /api/health
    GET    /api/recordings                  POST (multipart: file, label, note?, date?, floor?)
    PATCH  /api/recordings/{id}             DELETE /api/recordings/{id}
    GET    /api/targets                     POST (multipart: file, name, note?)
    PATCH  /api/targets/{id}                DELETE /api/targets/{id}
    GET    /api/settings                    PUT  /api/settings
Static (same URLs the dashboard always fetched):
    /recordings.json  /analysis/*  /audio/*  /targets.json  /targets/*  + the built app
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
_known, _ = _pre.parse_known_args()
if _known.data:
    os.environ["VOICE_GARDEN_DATA"] = str(Path(_known.data).expanduser().resolve())

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import analyze as az

# PyInstaller unpacks bundled files here; otherwise it's the repo root.
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", az.ROOT))
DATA = az.APP_PUBLIC
TARGETS_DIR = DATA / "targets"
TARGETS_JSON = DATA / "targets.json"
SETTINGS_JSON = DATA / "settings.json"
DEFAULT_SETTINGS = {"active_targets": [], "register_floor": az.DEFAULT_REGISTER_FLOOR}

_lock = threading.Lock()  # one writer at a time for the JSON stores

app = FastAPI(title="Voice Garden")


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
    return {"ok": True, "data_dir": str(DATA), "ffmpeg": az.ffmpeg_exe()}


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
        recordings.remove(entry)
        az.save_recordings(recordings)
        for key in ("audio", "detail"):
            if entry.get(key):
                (DATA / entry[key]).unlink(missing_ok=True)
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
        targets.remove(entry)
        _write_json(TARGETS_JSON, targets)
        for key in ("audio", "detail"):
            if entry.get(key):
                (DATA / entry[key]).unlink(missing_ok=True)
        s = _settings()
        s["active_targets"] = [t for t in s["active_targets"] if t != tid]
        _write_json(SETTINGS_JSON, s)
    return {"deleted": tid}


# ------------------------------------------------------------- static data ---
@app.get("/recordings.json")
def recordings_json():
    return JSONResponse(az.load_recordings(), headers={"Cache-Control": "no-store"})


@app.get("/targets.json")
def targets_json():
    return JSONResponse(_read_json(TARGETS_JSON, []), headers={"Cache-Control": "no-store"})


def mount_static(static_dir: Path | None) -> None:
    for sub in ("audio", "analysis", "targets"):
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
    DATA.mkdir(parents=True, exist_ok=True)
    if not az.RECORDINGS_JSON.exists():
        az.save_recordings([])
    mount_static(static)
    print(f"🌸 Voice Garden on http://{args.host}:{args.port}  (data: {DATA})", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
