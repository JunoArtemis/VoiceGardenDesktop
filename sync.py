"""Voice Garden sync: keep ONE person's computers in step through a shared folder.

The folder is meant to be shared by Syncthing (or any file-sync tool) between
that person's own computers only. Sync is off until someone turns it on, and
every pool is independent: it only exists inside the folder its owner shares,
so a friend who installs the app starts with sync off and makes their own pool.

Pool folder layout (only this app writes here):

    voice-garden-pool.json      {"app": "voice-garden", "kind": "sync-pool", "pool_id", "name", ...}
    devices/<device>.json       a little card per computer (name, last seen, app version)
    log/<device>.jsonl          that computer's changes, append-only — each computer
                                writes ONLY its own log, so Syncthing never sees a conflict
    blobs/ab/<sha1><ext>        audio + analysis files, named by content (immutable)

Each change is one JSON line: put (the whole item), del, or set (one setting).
Items carry a global `uid`; local integer ids and file names stay per-computer.
The newest change per item wins (hybrid clock + device id breaks ties). Items
removed on another computer go to this computer's trash, never straight away.
Only new lines and new files ever travel, so updates are differential.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import platform
import re
import secrets
import shutil
import socket
import sys
import threading
import time
import traceback
import xml.etree.ElementTree as ET
from collections import Counter
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

from datastore import NORTH_WIND, read_json, write_json

SYNC_FORMAT = 1
APP_ID = "voice-garden"
POOL_FILE = "voice-garden-pool.json"
POOL_SUBDIR = "Voice Garden Sync"
# dependency order: passages and clips before what refers to them
KINDS = ("passage", "target", "take", "lab", "clip", "attempt", "answer", "drill", "log")
KIND_ORDER = {k: i for i, k in enumerate((*KINDS, "settings"))}
# (entry key, folder, file name) — same layout as DataStore._copy_entry
FILE_KEYS = (
    ("audio", "audio", "{id:03d}{ext}"),
    ("original", "originals", "{id:03d}{ext}"),
    ("detail", "analysis", "{id}{ext}"),
)
LOCAL_ONLY = {"id", "uid", "audio", "original", "detail", "clip_id", "passage_id"}
# settings that follow the person; Claude / speech-engine choices stay per computer
SYNCED_SETTINGS = ("register_floor", "register_floor_custom", "active_targets", "default_passage",
                   "convo_custom_prompts", "goals", "practice_targets")
BUILTIN_PASSAGE_UID = "builtin-north-wind"
INTERVAL_S = 20
BATCH = 20
MASS_REMOVAL_MIN = 5  # this many removals of one kind in one go (and > half of them) → ask first
DEVICE_LOG = re.compile(r"^([0-9a-f]{6,32})\.jsonl$")
UID_OK = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
BLOB_OK = re.compile(r"^[0-9a-f]{40}\.[a-z0-9]{1,8}$")
SYNC_TMP = ".syncthing.{}.tmp"  # Syncthing treats this name as temporary and won't copy it


class SyncError(Exception):
    """A problem the person should see (folder missing, wrong pool, …)."""


class _Stopped(Exception):
    """Pause / leave asked the current round to stop at the next safe point."""


class Defer(Exception):
    """This change can't be applied yet (its files haven't arrived, or what it
    refers to hasn't); try again next round."""


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def computer_name() -> str:
    name = (platform.node() or socket.gethostname() or "").strip()
    for suf in (".local", ".lan", ".home"):
        name = name.removesuffix(suf)
    return name or "this computer"


def _sha1_bytes(b: bytes) -> str:
    return hashlib.sha1(b).hexdigest()  # content fingerprint, not security


def _digest(value) -> str:
    return _sha1_bytes(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode())


def _copy_hashing(src: Path, dest: Path) -> str:
    h = hashlib.sha1()
    with src.open("rb") as fi, dest.open("wb") as fo:
        for chunk in iter(lambda: fi.read(1 << 20), b""):
            h.update(chunk)
            fo.write(chunk)
    return h.hexdigest()


def _rev(x) -> tuple[int, str]:
    return (int(x[0]), str(x[1])) if x else (-1, "")


# ------------------------------------------------------------ folder helpers ---
def _hide_from_gallery(root: Path) -> None:
    """An empty blobs/.nomedia: phones' gallery apps otherwise list every blobs/ab
    folder as a photo album (the audio in them can't be previewed). Harmless elsewhere."""
    marker = root / "blobs" / ".nomedia"
    if not marker.exists():
        try:
            marker.touch()
        except OSError:
            pass


def find_pool(folder: Path) -> Path | None:
    for cand in (folder, folder / POOL_SUBDIR):
        if (cand / POOL_FILE).is_file():
            return cand
    return None


def read_pool(root: Path) -> dict | None:
    p = read_json(root / POOL_FILE, None)
    if not isinstance(p, dict) or p.get("app") != APP_ID or not p.get("pool_id"):
        return None
    return p


def in_syncthing_folder(p: Path) -> Path | None:
    """Syncthing puts a `.stfolder` marker at the top of every folder it shares."""
    for cand in (p, *p.parents):
        if (cand / ".stfolder").exists():
            return cand
    return None


def _write_atomic(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(SYNC_TMP.format(path.name + "." + secrets.token_hex(3)))
    tmp.write_text(json.dumps(value, indent=2))
    os.replace(tmp, path)


def syncthing_folders() -> dict:
    """Folders this computer's Syncthing shares (read from its config.xml), so the
    person can pick one instead of typing a path. Only folder names/paths are read."""
    home = Path.home()
    cands: list[Path] = [Path(os.environ[v]) for v in ("STCONFDIR", "STHOMEDIR") if os.environ.get(v)]
    if sys.platform == "darwin":
        cands.append(home / "Library" / "Application Support" / "Syncthing")
    elif os.name == "nt":
        for v in ("LOCALAPPDATA", "APPDATA"):
            if os.environ.get(v):
                cands.append(Path(os.environ[v]) / "Syncthing")
    else:
        cands.append(Path(os.environ.get("XDG_STATE_HOME") or home / ".local" / "state") / "syncthing")
        cands.append(Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config") / "syncthing")
    for c in cands:
        cfg = c / "config.xml"
        if not cfg.is_file():
            continue
        try:
            root = ET.parse(cfg).getroot()
        except (ET.ParseError, OSError):
            continue
        folders = []
        for f in root.findall("folder"):
            path = f.get("path") or ""
            if path.startswith("~"):
                path = str(home / path[1:].lstrip("/\\"))
            paused = (f.findtext("paused") or "").strip().lower() == "true"
            folders.append({
                "id": f.get("id") or "",
                "label": f.get("label") or f.get("id") or Path(path).name,
                "path": path,
                "type": f.get("type") or "sendreceive",
                "shared_with": max(0, len(f.findall("device")) - 1),  # the list includes this computer
                "paused": paused,
            })
        return {"found": True, "config_dir": str(c), "folders": folders}
    return {"found": False, "config_dir": None, "folders": []}


# ----------------------------------------------------------------- the engine ---
class _Tx:
    """Local lists loaded once per batch of incoming changes, saved together."""

    def __init__(self, eng: SyncEngine):
        self.eng = eng
        self.cache: dict[str, list[dict]] = {}
        self.dirty: set[str] = set()
        self.settings: dict | None = None
        self.settings_keys: set[str] = set()

    def items(self, kind: str) -> list[dict]:
        if kind not in self.cache:
            self.cache[kind] = self.eng._items(kind)
        return self.cache[kind]

    def put(self, kind: str, items: list[dict]) -> None:
        self.cache[kind] = items
        self.dirty.add(kind)

    def local(self, kind: str, uid: str | None) -> dict | None:
        if not uid:
            return None
        u = self.eng._resolve(f"{kind}:{uid}").split(":", 1)[1]
        return next((e for e in self.items(kind) if e.get("uid") == u), None)

    def uid_maps(self) -> dict[str, dict]:
        return {k: {e["id"]: e.get("uid") for e in self.items(k)} for k in ("clip", "passage", "target")}

    def get_settings(self) -> dict:
        if self.settings is None:
            self.settings = dict(self.eng.read_settings())
        return self.settings

    def commit(self) -> None:
        for k in self.dirty:
            self.eng._save_items(k, self.cache[k])
        if self.settings_keys and self.settings is not None:
            self.eng.write_settings(self.settings)


class SyncEngine:
    def __init__(
        self,
        store,
        data_lock: threading.Lock,
        read_settings: Callable[[], dict],
        write_settings: Callable[[dict], None],
        on_settings: Callable[[set[str]], None] | None = None,
        app_version: Callable[[], str] = lambda: "dev",
    ):
        self.store = store
        self.data: Path = store.data
        self.dir = self.data / "sync"  # per-computer sync state (never exported)
        self.incoming = self.data / ".sync-incoming"
        self.lock = data_lock
        self.read_settings = read_settings
        self.write_settings = write_settings
        self.on_settings = on_settings or (lambda keys: None)
        self.app_version = app_version
        self._mu = threading.RLock()
        self._wake = threading.Event()
        self._timer: threading.Timer | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self.device = self._load_device()
        self.state = self._load_state()
        self.hcache: dict[str, list] = read_json(self.dir / "hashes.json", {})
        self.running = False
        self.progress: dict = {}
        self.data_rev = 0  # goes up whenever another computer's changes land here
        self.session = {"sent": 0, "received": 0}
        self.warnings: list[str] = []
        self._card_written = 0.0
        shutil.rmtree(self.incoming, ignore_errors=True)

    # ------------------------------------------------------------ persistence ---
    def _load_device(self) -> dict:
        d = read_json(self.dir / "device.json", None)
        if not d or not DEVICE_LOG.match(f"{d.get('id', '')}.jsonl"):
            d = {"id": secrets.token_hex(5), "name": computer_name(), "created": now_iso()}
            write_json(self.dir / "device.json", d)
        return d

    @staticmethod
    def _fresh_state(clock: int = 0) -> dict:
        return {
            "enabled": False, "pool_id": None, "pool_root": None, "pool_name": "",
            "clock": clock, "initial_done": False, "joined": None,
            "items": {}, "aliases": {}, "offsets": {}, "pending": [], "held": [],
            "allow_removals": False, "last_sync": None, "last_error": None,
        }

    def _load_state(self) -> dict:
        st = self._fresh_state()
        st.update(read_json(self.dir / "state.json", {}))
        return st

    def _save_state(self) -> None:
        with self._mu:
            write_json(self.dir / "state.json", self.state)

    def _save_hashes(self) -> None:
        write_json(self.dir / "hashes.json", self.hcache)

    # ------------------------------------------------------------- data access ---
    def _items(self, kind: str) -> list[dict]:
        return self.store.passages() if kind == "passage" else self.store.items(kind)

    def _save_items(self, kind: str, items: list[dict]) -> None:
        if kind == "passage":
            self.store.save_passages(items)
        else:
            self.store.save_items(kind, items)

    def _prefix(self, kind: str) -> str:
        return self.store.prefix(kind)

    # ------------------------------------------------------------------ clock ---
    def _tick(self) -> int:
        ts = max(int(time.time() * 1000), int(self.state["clock"]) + 1)
        self.state["clock"] = ts
        return ts

    def _observe(self, ts: int) -> None:
        if ts > self.state["clock"]:
            self.state["clock"] = ts

    def _resolve(self, key: str) -> str:
        return self.state["aliases"].get(key, key)

    # ----------------------------------------------------------------- hashing ---
    def _file_sha(self, rel: str) -> str:
        p = self.data / rel
        st = p.stat()  # FileNotFoundError → caller skips this item for now
        c = self.hcache.get(rel)
        if c and c[0] == st.st_size and c[1] == st.st_mtime_ns:
            return c[2]
        h = hashlib.sha1()
        with p.open("rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                h.update(chunk)
        self.hcache[rel] = [st.st_size, st.st_mtime_ns, h.hexdigest()]
        return self.hcache[rel][2]

    def _remember_file(self, rel: str, sha: str) -> None:
        st = (self.data / rel).stat()
        self.hcache[rel] = [st.st_size, st.st_mtime_ns, sha]

    def _normalize(self, kind: str, e: dict, uid_maps: dict) -> tuple[dict, dict, str]:
        """The item as other computers see it: no local ids or paths; files by content."""
        rec = {k: v for k, v in e.items() if k not in LOCAL_ONLY}
        if kind == "attempt":
            rec["clip_uid"] = uid_maps["clip"].get(e.get("clip_id")) or e.get("clip_uid")
        if kind == "take" and e.get("passage_id") is not None:
            pu = uid_maps["passage"].get(e["passage_id"]) or e.get("passage_uid")
            if pu:
                rec["passage_uid"] = pu
        blobs = {}
        if kind != "passage":
            for key, _sub, _fmt in FILE_KEYS:
                rel = e.get(key)
                if rel:
                    blobs[key] = self._file_sha(rel) + Path(rel).suffix.lower()
        return rec, blobs, _digest([rec, blobs])

    def _is_builtin_passage(self, e: dict) -> bool:
        return bool(e.get("builtin")) or (e.get("id") == 1 and e.get("text", "").strip() == NORTH_WIND.strip())

    def _ensure_uids(self) -> None:
        """Give every item a global id (and fix duplicates, e.g. a copied item)."""
        for kind in KINDS:
            items = self._items(kind)
            seen: set[str] = set()
            changed = False
            for e in items:
                u = e.get("uid")
                if not isinstance(u, str) or not UID_OK.match(u) or u in seen:
                    if kind == "passage" and self._is_builtin_passage(e) and BUILTIN_PASSAGE_UID not in seen:
                        u = BUILTIN_PASSAGE_UID
                    else:
                        u = secrets.token_hex(8)
                    e["uid"] = u
                    changed = True
                seen.add(u)
            if changed:
                self._save_items(kind, items)

    # ------------------------------------------------------------- pool setup ---
    def _check_folder(self, folder: str) -> Path:
        if not folder or not str(folder).strip():
            raise SyncError("Choose a folder first.")
        p = Path(str(folder).strip()).expanduser()
        if not p.is_absolute():
            raise SyncError("Please use the folder's full path.")
        if not p.is_dir():
            raise SyncError(f"That folder doesn't exist: {p}")
        p = p.resolve()
        data = self.data.resolve()
        if p == data or data in p.parents or p in data.parents:
            raise SyncError("Pick a folder outside Voice Garden's own data folder.")
        return p

    def inspect(self, folder: str) -> dict:
        p = self._check_folder(folder)
        root = find_pool(p)
        pool = read_pool(root) if root else None
        st_root = in_syncthing_folder(p)
        writable = True
        try:
            t = p / SYNC_TMP.format("vg-write-test")
            t.write_text("ok")
            t.unlink()
        except OSError:
            writable = False
        out = {
            "folder": str(p),
            "writable": writable,
            "syncthing_folder": str(st_root) if st_root else None,
            "has_pool": bool(pool),
            "pool": None,
        }
        if root and not pool:
            out["error"] = "There's a pool file here, but it isn't readable yet (still syncing?)."
        if pool:
            out["pool"] = {
                "id": pool["pool_id"], "name": pool.get("name", ""), "created": pool.get("created"),
                "created_by": pool.get("created_by", ""), "root": str(root),
                "format": pool.get("format", 1), "too_new": pool.get("format", 1) > SYNC_FORMAT,
                "devices": self._pool_devices(root),
                "this_pool": pool["pool_id"] == self.state.get("pool_id"),
            }
        return out

    def create(self, folder: str, pool_name: str, device_name: str | None = None) -> dict:
        p = self._check_folder(folder)
        if find_pool(p):
            raise SyncError("That folder already has a Voice Garden sync pool — join it instead.")
        visible = [c for c in p.iterdir() if not c.name.startswith(".")]
        root = p if not visible else p / POOL_SUBDIR
        for sub in ("log", "blobs", "devices"):
            (root / sub).mkdir(parents=True, exist_ok=True)
        _hide_from_gallery(root)
        name = (pool_name or "").strip()[:80] or f"{self.device_name(device_name)}'s Voice Garden"
        pool = {
            "app": APP_ID, "kind": "sync-pool", "format": SYNC_FORMAT,
            "pool_id": secrets.token_hex(8), "name": name, "created": now_iso(),
            "created_by": self.device_name(device_name),
        }
        _write_atomic(root / POOL_FILE, pool)
        self._start(root, pool, device_name, initial_done=True)
        return self.status()

    def join(self, folder: str, device_name: str | None = None) -> dict:
        p = self._check_folder(folder)
        root = find_pool(p)
        pool = read_pool(root) if root else None
        if not pool:
            raise SyncError("No Voice Garden sync pool in that folder yet. Start one on your first "
                            "computer, and wait for Syncthing to bring the folder here.")
        if pool.get("format", 1) > SYNC_FORMAT:
            raise SyncError("That pool was made by a newer Voice Garden — update this app first.")
        self._start(root, pool, device_name, initial_done=False)
        return self.status()

    def device_name(self, override: str | None = None) -> str:
        return (override or "").strip()[:60] or self.device.get("name") or computer_name()

    def _control(self):
        """Ask a running round to stop at its next safe point, then hold the engine."""
        eng = self

        class _Ctl:
            def __enter__(self):
                eng._stop.set()
                eng._mu.acquire()

            def __exit__(self, *exc):
                eng._stop.clear()
                eng._mu.release()

        return _Ctl()

    def _check_stop(self) -> None:
        if self._stop.is_set():
            raise _Stopped()

    def _start(self, root: Path, pool: dict, device_name: str | None, initial_done: bool) -> None:
        with self._control():
            if device_name and device_name.strip():
                self.device["name"] = device_name.strip()[:60]
                write_json(self.dir / "device.json", self.device)
            st = self._fresh_state(self.state.get("clock", 0))
            st.update(enabled=True, pool_id=pool["pool_id"], pool_root=str(root), pool_name=pool.get("name", ""),
                      initial_done=initial_done, joined=now_iso())
            self.state = st
            self._save_state()
        self._card_written = 0
        self.nudge(0)

    def leave(self) -> dict:
        with self._control():
            root = self.state.get("pool_root")
            if root and self.state.get("pool_id"):
                try:
                    self._write_card(Path(root), left=True)
                except OSError:
                    pass
            self.state = self._fresh_state(self.state.get("clock", 0))
            self._save_state()
        return self.status()

    def set_paused(self, paused: bool) -> dict:
        with self._control():
            if self.state.get("pool_id"):
                self.state["enabled"] = not paused
                self._save_state()
        if not paused:
            self.nudge(0)
        return self.status()

    def rename_device(self, name: str) -> dict:
        name = (name or "").strip()[:60]
        if name:
            self.device["name"] = name
            write_json(self.dir / "device.json", self.device)
            self._card_written = 0
            self.nudge(0)
        return self.status()

    def resolve_held(self, action: str) -> dict:
        """The mass-removal guard tripped: either pass the removals on to the other
        computers, or bring the items back here from the pool."""
        with self._control():
            held = list(self.state.get("held") or [])
            if action == "apply":
                self.state["allow_removals"] = True
            elif action == "restore":
                for key in held:
                    s = self.state["items"].get(key)
                    if s:
                        s.update(rev=[-1, ""], h=None, restore=True)
                self.state["offsets"] = {}  # re-read the logs; only those items change
            self.state["held"] = []
            self._save_state()
        self.nudge(0)
        return self.status()

    # ------------------------------------------------------------------- loop ---
    def start(self) -> None:
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, name="sync", daemon=True)
            self._thread.start()

    def nudge(self, delay: float = 3.0) -> None:
        """Run a round soon (debounced) — after the person changes something."""
        if self._timer:
            self._timer.cancel()
        if delay <= 0:
            self._wake.set()
            return
        self._timer = threading.Timer(delay, self._wake.set)
        self._timer.daemon = True
        self._timer.start()

    def _loop(self) -> None:
        time.sleep(2)
        while True:
            if self.state.get("enabled"):
                self.sync_once()
            self._wake.wait(INTERVAL_S)
            self._wake.clear()

    def sync_once(self) -> None:
        with self._mu:
            if not self.state.get("enabled"):
                return
            self.running = True
            try:
                self._round()
                self.state["last_error"] = None
                self.state["last_sync"] = now_iso()
            except _Stopped:
                pass
            except SyncError as exc:
                self.state["last_error"] = str(exc)
            except Exception as exc:  # noqa: BLE001 - keep the app running; show what happened
                traceback.print_exc()
                self.state["last_error"] = f"Sync hit a problem: {exc}"
            finally:
                self.running = False
                self.progress = {}
                self._save_state()
                self._save_hashes()

    def _round(self) -> None:
        st = self.state
        root = Path(st["pool_root"])
        pool = read_pool(root) if root.is_dir() else None
        if not pool:
            # never write into a folder we can't vouch for (unplugged drive, removed share…)
            raise SyncError(f"Can't find the sync folder ({root}). Is the drive connected and the "
                            "Syncthing folder still there?")
        if pool["pool_id"] != st["pool_id"]:
            raise SyncError("The sync folder now holds a different pool. Sync is stopped so nothing "
                            "mixes — leave this pool and join the right one.")
        if pool.get("format", 1) > SYNC_FORMAT:
            raise SyncError("Another computer upgraded the pool to a newer format — update Voice Garden here.")
        for sub in ("log", "blobs", "devices"):
            (root / sub).mkdir(parents=True, exist_ok=True)
        _hide_from_gallery(root)
        self.warnings = []
        # After an update, read every log again from the start: an older version skipped
        # changes it didn't understand yet (new kinds like drills or the practice log, new
        # synced settings) and moved past them. Changes are idempotent, so this only
        # picks up what was missed.
        ver = str(self.app_version())
        if st.get("read_with") != ver:
            st["offsets"] = {}
            st["read_with"] = ver
        if st["initial_done"]:
            self._export(root)  # stamp local edits first, so a newer local edit wins
            self._import(root)
        else:
            self._import(root)  # joining: take the pool's versions first, then add what's new here
            self._export(root)
            st["initial_done"] = True
        conflicts = sorted(f.name for f in (root / "log").glob("*sync-conflict*"))
        if conflicts:
            self.warnings.append(
                "Syncthing found conflicting copies of a change log — two computers may be sharing one "
                "sync identity (e.g. a copied data folder). On the copy, leave the pool and join again.")
        self._write_card(root)

    # ----------------------------------------------------------------- export ---
    def _export(self, root: Path) -> None:
        st = self.state
        dev = self.device["id"]
        with self.lock:
            self._ensure_uids()
            snap = {k: copy.deepcopy(self._items(k)) for k in KINDS}
            settings = dict(self.read_settings())
            self._recognize_returning(snap)
        uid_maps = {k: {e["id"]: e["uid"] for e in snap[k]} for k in KINDS}
        in_use = {e[f] for k in KINDS for e in snap[k] for f, _s, _n in FILE_KEYS if e.get(f)}
        self.hcache = {rel: v for rel, v in self.hcache.items() if rel in in_use}
        items_state = st["items"]
        present: set[str] = set()
        puts = []
        for kind in KINDS:
            for e in snap[kind]:
                key = f"{kind}:{e['uid']}"
                present.add(key)
                try:
                    rec, blobs, h = self._normalize(kind, e, uid_maps)
                except FileNotFoundError:
                    continue  # its file is still being written / was just removed
                s = items_state.get(key)
                if s and not s.get("del") and s.get("h") == h:
                    continue
                puts.append((kind, e, key, rec, blobs, h))

        gone = [k for k, s in items_state.items()
                if not k.startswith("settings:") and not s.get("del") and not s.get("restore") and k not in present]
        held: list[str] = []
        if gone and not st.get("allow_removals"):
            by_kind = Counter(k.split(":", 1)[0] for k in gone)
            live = Counter(k.split(":", 1)[0] for k, s in items_state.items()
                           if not k.startswith("settings:") and not s.get("del"))
            for kind, n in by_kind.items():
                if n >= MASS_REMOVAL_MIN and n > live[kind] * 0.5:
                    held += [k for k in gone if k.startswith(kind + ":")]
        st["held"] = sorted(held)
        st["allow_removals"] = False
        gone = [k for k in gone if k not in set(held)]

        log = root / "log" / f"{dev}.jsonl"
        batch: list[dict] = []
        updates: dict[str, dict] = {}

        def flush() -> None:
            if not batch:
                return
            with log.open("a", encoding="utf-8") as fh:
                fh.write("".join(json.dumps(op, ensure_ascii=False, separators=(",", ":")) + "\n" for op in batch))
                fh.flush()
            items_state.update(updates)
            self.session["sent"] += len(batch)
            batch.clear()
            updates.clear()
            self._save_state()

        self.progress = {"phase": "sending", "done": 0, "total": len(puts)}
        for kind, e, key, rec, blobs, h in puts:
            if self._stop.is_set():
                flush()
                raise _Stopped()
            try:
                for fkey, name in blobs.items():
                    self._upload_blob(root, e[fkey], name)
            except (FileNotFoundError, Defer):
                continue
            ts = self._tick()
            batch.append({"v": 1, "op": "put", "kind": kind, "uid": e["uid"], "ts": ts, "dev": dev,
                          "rec": rec, "blobs": blobs})
            updates[key] = {"rev": [ts, dev], "h": h, "fp": self._fingerprint_op(kind, {"rec": rec, "blobs": blobs})}
            self.progress["done"] += 1
            if len(batch) >= BATCH:
                flush()
        for key in gone:
            kind, uid = key.split(":", 1)
            ts = self._tick()
            batch.append({"v": 1, "op": "del", "kind": kind, "uid": uid, "ts": ts, "dev": dev})
            updates[key] = {"rev": [ts, dev], "del": True, "fp": items_state[key].get("fp")}
        for name, value in self._settings_out(settings, uid_maps).items():
            key = f"settings:{name}"
            h = _digest(value)
            if (items_state.get(key) or {}).get("h") == h:
                continue
            ts = self._tick()
            batch.append({"v": 1, "op": "set", "kind": "settings", "uid": name, "ts": ts, "dev": dev, "value": value})
            updates[key] = {"rev": [ts, dev], "h": h}
        flush()

    def _recognize_returning(self, snap: dict) -> None:
        """An item that vanished and an unsynced item with the same recording/text
        appeared → it's the same item back under a new id (typically after restoring
        a backup made before sync was on). Give it its old id back instead of
        removing one and adding a duplicate everywhere. Runs under the data lock."""
        items_state = self.state["items"]
        present = {f"{k}:{e['uid']}" for k in KINDS for e in snap[k]}
        gone: dict[tuple[str, str], list[str]] = {}
        for key, s in items_state.items():
            if key.startswith("settings:") or s.get("del") or s.get("restore") or key in present or not s.get("fp"):
                continue
            gone.setdefault((key.split(":", 1)[0], s["fp"]), []).append(key)
        if not gone:
            return
        for kind in KINDS:
            changed = False
            for e in snap[kind]:
                if f"{kind}:{e['uid']}" in items_state:
                    continue
                keys = gone.get((kind, self._fingerprint_local(kind, e) or ""))
                if keys:
                    e["uid"] = keys.pop().split(":", 1)[1]
                    changed = True
            if changed:
                live = self._items(kind)
                by_id = {e["id"]: e["uid"] for e in snap[kind]}
                for x in live:
                    if x["id"] in by_id:
                        x["uid"] = by_id[x["id"]]
                self._save_items(kind, live)

    def _settings_out(self, s: dict, uid_maps: dict) -> dict:
        out = {}
        for k in SYNCED_SETTINGS:
            if k not in s:
                continue
            v = s[k]
            if k == "active_targets":
                v = [uid_maps["target"][i] for i in (v or []) if i in uid_maps["target"]]
            elif k == "default_passage":
                v = uid_maps["passage"].get(v)
            out[k] = v
        return out

    def _upload_blob(self, root: Path, rel: str, name: str) -> None:
        dest = root / "blobs" / name[:2] / name
        if dest.is_file():
            return  # same content is already in the pool
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(SYNC_TMP.format(name + "." + secrets.token_hex(3)))
        try:
            sha = _copy_hashing(self.data / rel, tmp)
        except FileNotFoundError:
            tmp.unlink(missing_ok=True)
            raise
        if sha != Path(name).stem:  # changed since we looked; next round
            tmp.unlink(missing_ok=True)
            self.hcache.pop(rel, None)
            raise Defer("file changed")
        os.replace(tmp, dest)

    # ----------------------------------------------------------------- import ---
    def _read_logs(self, root: Path) -> list[dict]:
        ops = []
        offsets = self.state["offsets"]
        for f in sorted((root / "log").glob("*.jsonl")):
            m = DEVICE_LOG.match(f.name)
            if not m:
                continue
            dev = m.group(1)
            pos = int(offsets.get(dev, 0))
            size = f.stat().st_size
            if size < pos:  # log was replaced — re-read it (changes are idempotent)
                pos = 0
            if size == pos:
                continue
            with f.open("rb") as fh:
                fh.seek(pos)
                chunk = fh.read(size - pos)
            end = chunk.rfind(b"\n")
            if end < 0:
                continue  # only take complete lines
            for line in chunk[: end + 1].splitlines():
                try:
                    op = json.loads(line)
                except (json.JSONDecodeError, UnicodeDecodeError):
                    continue
                if self._valid(op):
                    ops.append(op)
            offsets[dev] = pos + end + 1
        return ops

    @staticmethod
    def _valid(op) -> bool:
        return (
            isinstance(op, dict) and op.get("v", 1) <= SYNC_FORMAT
            and op.get("op") in ("put", "del", "set")
            and (op.get("kind") in KINDS or (op.get("kind") == "settings" and op.get("uid") in SYNCED_SETTINGS))
            and isinstance(op.get("uid"), str) and bool(UID_OK.match(op["uid"]))
            and isinstance(op.get("ts"), int) and isinstance(op.get("dev"), str)
            and (op["op"] != "put" or (
                isinstance(op.get("rec"), dict)
                and isinstance(op.get("blobs", {}), dict)
                and all(k in ("audio", "original", "detail") and isinstance(v, str) and BLOB_OK.match(v)
                        for k, v in (op.get("blobs") or {}).items())))
        )

    def _import(self, root: Path) -> None:
        st = self.state
        with self.lock:
            self._ensure_uids()
        ops = st.get("pending", []) + self._read_logs(root)
        latest: dict[str, dict] = {}
        for op in ops:
            self._observe(op["ts"])
            key = self._resolve(f"{op['kind']}:{op['uid']}")
            if key not in latest or (op["ts"], op["dev"]) > (latest[key]["ts"], latest[key]["dev"]):
                latest[key] = op
        todo = [op for key, op in latest.items()
                if (op["ts"], op["dev"]) > _rev((st["items"].get(key) or {}).get("rev"))]
        todo.sort(key=lambda o: (KIND_ORDER[o["kind"]], o["ts"], o["dev"]))
        pending: list[dict] = []
        changed_settings: set[str] = set()
        self.progress = {"phase": "receiving", "done": 0, "total": len(todo)}
        for i in range(0, len(todo), BATCH):
            if self._stop.is_set():
                st["pending"] = pending + todo[i:]
                raise _Stopped()
            chunk = todo[i: i + BATCH]
            with self.lock:
                have = {f"{k}:{e.get('uid')}": e for k in KINDS for e in self._items(k)}
            tmpfiles: dict[str, Path] = {}
            ready = []
            for op in chunk:  # copy files out of the pool without holding the data lock
                try:
                    if op["op"] == "put":
                        local = have.get(self._resolve(f"{op['kind']}:{op['uid']}"))
                        for fkey, name in (op.get("blobs") or {}).items():
                            if name in tmpfiles or (local and self._local_has(local, fkey, name)):
                                continue
                            tmpfiles[name] = self._fetch_blob(root, name)
                    ready.append(op)
                except Defer:
                    pending.append(op)
            try:
                with self.lock:
                    tx = _Tx(self)
                    for op in ready:
                        try:
                            if self._apply(op, tx, root, tmpfiles):
                                self.session["received"] += 1
                                self.data_rev += 1
                                if op["kind"] == "settings":
                                    changed_settings.add(op["uid"])
                        except Defer:
                            pending.append(op)
                    tx.commit()
            finally:
                for p in tmpfiles.values():
                    p.unlink(missing_ok=True)
            self.progress["done"] += len(chunk)
            self._save_state()
        st["pending"] = pending
        if changed_settings:
            self.on_settings(changed_settings)

    def _local_has(self, local: dict, fkey: str, name: str) -> bool:
        rel = local.get(fkey)
        try:
            return bool(rel) and self._file_sha(rel) == Path(name).stem
        except FileNotFoundError:
            return False

    def _fetch_blob(self, root: Path, name: str) -> Path:
        src = root / "blobs" / name[:2] / name
        if not src.is_file():
            raise Defer("files still arriving")
        self.incoming.mkdir(parents=True, exist_ok=True)
        tmp = self.incoming / f"{secrets.token_hex(6)}{Path(name).suffix}"
        if _copy_hashing(src, tmp) != Path(name).stem:
            tmp.unlink(missing_ok=True)
            raise Defer("file only partly arrived")
        return tmp

    def _fingerprint_local(self, kind: str, e: dict) -> str | None:
        """Same recording (audio bytes) or same passage text → same fingerprint."""
        if kind == "passage":
            t = (e.get("text") or "").strip()
            return _sha1_bytes(t.encode()) if t else None
        rel = e.get("original") or e.get("audio")
        try:
            return self._file_sha(rel) if rel else None
        except FileNotFoundError:
            return None

    @staticmethod
    def _fingerprint_op(kind: str, op: dict) -> str | None:
        if kind == "passage":
            t = (op["rec"].get("text") or "").strip()
            return _sha1_bytes(t.encode()) if t else None
        b = op.get("blobs") or {}
        name = b.get("original") or b.get("audio")
        return Path(name).stem if name else None

    def _apply(self, op: dict, tx: _Tx, root: Path, tmpfiles: dict[str, Path]) -> bool:
        """Apply one newer change from another computer. Returns True if local data changed."""
        items_state = self.state["items"]
        kind = op["kind"]
        rev = [op["ts"], op["dev"]]
        if kind == "settings":
            return self._apply_setting(op, tx)
        key = self._resolve(f"{kind}:{op['uid']}")
        uid = key.split(":", 1)[1]
        items = tx.items(kind)
        local = next((e for e in items if e.get("uid") == uid), None)

        if op["op"] == "del":
            items_state[key] = {"rev": rev, "del": True, "fp": (items_state.get(key) or {}).get("fp")}
            if local is None:
                return False
            self._remove_local(kind, local, tx, rev)
            return True

        # ---- put (never let a stray local field — ids, file paths — in from outside)
        rec = {k: v for k, v in op["rec"].items() if k not in LOCAL_ONLY}
        blobs = op.get("blobs") or {}
        fp = self._fingerprint_op(kind, op)
        if local is None and fp:
            # The same recording / passage is already here but was never synced (e.g. both
            # computers imported the same export before joining): adopt the pool's id for
            # it instead of doubling it. Items already in the pool are never merged — two
            # takes made from one file are still two takes.
            dup = next((e for e in items if f"{kind}:{e.get('uid')}" not in items_state
                        and self._fingerprint_local(kind, e) == fp), None)
            if dup is not None:
                self._rename(kind, dup, uid, tx)
                local = dup

        clip = None
        if kind == "attempt":
            clip = tx.local(kind="clip", uid=rec.get("clip_uid"))
            if clip is None:
                cs = items_state.get(self._resolve(f"clip:{rec.get('clip_uid')}")) or {}
                if cs.get("del"):  # its clip was removed: nothing to attach it to
                    items_state[key] = {"rev": rev, "del": True}
                    return False
                raise Defer("waiting for its clip")

        new_id = local["id"] if local else max((e["id"] for e in items), default=0) + 1
        entry = {**rec, "id": new_id, "uid": uid}
        if clip is not None:
            entry["clip_id"] = clip["id"]
        if kind == "take" and rec.get("passage_uid"):
            p = tx.local("passage", rec["passage_uid"])
            if p is not None:
                entry["passage_id"] = p["id"]
        prefix = self._prefix(kind) if kind != "passage" else ""
        placed: dict[str, str] = {}
        for fkey, sub, fmt in FILE_KEYS:
            name = blobs.get(fkey) if kind != "passage" else None
            old_rel = local.get(fkey) if local else None
            if not name:
                continue
            if old_rel and self._local_has(local, fkey, name):
                entry[fkey] = old_rel
                continue
            ext = Path(name).suffix
            rel = f"{prefix}{sub}/" + fmt.format(id=new_id, ext=ext)
            dest = self.data / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            src = tmpfiles.pop(name, None)
            if src is not None:
                os.replace(src, dest)
            elif name in placed:
                shutil.copy2(self.data / placed[name], dest)
            else:
                tmp = self._fetch_blob(root, name)  # rare: not prefetched
                os.replace(tmp, dest)
            placed[name] = rel
            self._remember_file(rel, Path(name).stem)
            if old_rel and old_rel != rel:
                (self.data / old_rel).unlink(missing_ok=True)
            entry[fkey] = rel
        if local is not None:
            idx = items.index(local)
            items[idx] = entry
        else:
            items.append(entry)
            items.sort(key=lambda e: e["id"])
        tx.put(kind, items)
        _, _, h = self._normalize(kind, entry, tx.uid_maps())
        items_state[key] = {"rev": rev, "h": h, "fp": fp}
        return True

    def _remove_local(self, kind: str, e: dict, tx: _Tx, rev: list) -> None:
        items = tx.items(kind)
        children: list[tuple[str, dict]] = []
        if kind == "clip":
            atts = tx.items("attempt")
            mine = [a for a in atts if a.get("clip_id") == e["id"]]
            children = [("attempt", a) for a in mine]
            tx.put("attempt", [a for a in atts if a.get("clip_id") != e["id"]])
            for a in mine:
                if a.get("uid"):
                    self.state["items"][f"attempt:{a['uid']}"] = {"rev": rev, "del": True}
        if kind != "passage":
            self.store.to_trash(kind, e, children)  # restorable, like any removal
        tx.put(kind, [i for i in items if i is not e])
        if kind == "target":
            s = tx.get_settings()
            if e["id"] in (s.get("active_targets") or []):
                s["active_targets"] = [t for t in s["active_targets"] if t != e["id"]]
                tx.settings_keys.add("active_targets")

    def _rename(self, kind: str, e: dict, new_uid: str, tx: _Tx) -> None:
        old_key, new_key = f"{kind}:{e['uid']}", f"{kind}:{new_uid}"
        e["uid"] = new_uid
        tx.put(kind, tx.items(kind))
        st = self.state
        if old_key in st["items"]:
            st["items"][new_key] = st["items"].pop(old_key)
        st["aliases"][old_key] = new_key
        for a, t in list(st["aliases"].items()):
            if t == old_key:
                st["aliases"][a] = new_key

    def _apply_setting(self, op: dict, tx: _Tx) -> bool:
        name, value = op["uid"], op.get("value")
        key = f"settings:{name}"
        items_state = self.state["items"]
        if name == "active_targets":
            ids = []
            for u in value or []:
                t = tx.local("target", u)
                if t is not None:
                    ids.append(t["id"])
                elif not (items_state.get(self._resolve(f"target:{u}")) or {}).get("del"):
                    raise Defer("waiting for a target voice")
            value = ids
        elif name == "default_passage":
            if value is None:
                pass
            else:
                p = tx.local("passage", value)
                if p is None:
                    if (items_state.get(self._resolve(f"passage:{value}")) or {}).get("del"):
                        items_state[key] = {"rev": [op["ts"], op["dev"]], "h": None}
                        return False
                    raise Defer("waiting for a passage")
                value = p["id"]
        s = tx.get_settings()
        s[name] = value
        tx.settings_keys.add(name)
        out = self._settings_out(s, tx.uid_maps())
        items_state[key] = {"rev": [op["ts"], op["dev"]], "h": _digest(out.get(name))}
        return True

    # ------------------------------------------------------------- device cards ---
    def _write_card(self, root: Path, left: bool = False) -> None:
        if not left and time.time() - self._card_written < 300:
            return
        card = {
            "id": self.device["id"], "name": self.device.get("name") or computer_name(),
            "platform": {"darwin": "Mac", "win32": "Windows"}.get(sys.platform, sys.platform.capitalize()),
            "app_version": self.app_version(), "last_seen": now_iso(),
        }
        if left:
            card["left"] = now_iso()
        _write_atomic(root / "devices" / f"{self.device['id']}.json", card)
        self._card_written = time.time()

    def _pool_devices(self, root: Path) -> list[dict]:
        out = []
        for f in sorted((root / "devices").glob("*.json")):
            d = read_json(f, None)
            if isinstance(d, dict) and d.get("id"):
                d["me"] = d["id"] == self.device["id"]
                out.append(d)
        out.sort(key=lambda d: (not d["me"], d.get("name", "")))
        return out

    # ------------------------------------------------------------------ status ---
    def status(self) -> dict:
        st = self.state
        root = Path(st["pool_root"]) if st.get("pool_root") else None
        devices = []
        if root and (root / "devices").is_dir():
            try:
                devices = self._pool_devices(root)
            except OSError:
                devices = []
        held = st.get("held") or []
        return {
            "set_up": bool(st.get("pool_id")),
            "enabled": bool(st.get("enabled")),
            "running": self.running,
            "progress": self.progress,
            "pool": {"id": st.get("pool_id"), "name": st.get("pool_name"), "root": st.get("pool_root"),
                     "joined": st.get("joined")} if st.get("pool_id") else None,
            "device": {"id": self.device["id"], "name": self.device.get("name") or computer_name()},
            "suggested_name": computer_name(),
            "devices": devices,
            "last_sync": st.get("last_sync"),
            "last_error": st.get("last_error"),
            "warnings": self.warnings,
            "waiting": len(st.get("pending") or []),
            "held": {"count": len(held), "kinds": dict(Counter(k.split(":", 1)[0] for k in held))},
            "session": self.session,
            "data_rev": self.data_rev,
        }
