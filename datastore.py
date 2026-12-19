"""Voice Garden data safety: format versioning, backups, export/import, trash.

Everything the user creates lives in ONE data folder (the desktop app uses
~/Library/Application Support/Voice Garden/data), completely separate from the
app itself, so replacing the app never touches it. On top of that:

* every start with a different app version writes an automatic backup first
  ("auto-before-update-…zip" in the sibling `backups/` folder);
* every import or restore writes an automatic backup first;
* removed takes / targets go to `.trash/` (restorable), never straight to /dev/null;
* `export_zip()` / `import_zip()` move everything between installs.

Export format (a plain .zip):
    manifest.json        {"app": "voice-garden", "format": 1, ...}
    recordings.json  targets.json  settings.json  passages.json
    audio/  analysis/  originals/  targets/{audio,analysis,originals}/
"""

from __future__ import annotations

import hashlib
import json
import shutil
import tempfile
import zipfile
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

DATA_FORMAT = 1
APP_ID = "voice-garden"
# user data only — never the bundled reference voices or app files
# Simple collections beyond takes/targets: kind -> (json file, file prefix).
#   lab      — the Analyze tab's one-off clips (never part of trends/coaching)
#   clip     — the Mimic game's sample clips
#   attempt  — the user's recorded attempts at those clips (clip_id links them)
#   answer   — Conversation-tab answers (session_id groups one session's turns)
#   drill    — Live tab intonation-drill attempts (drill_id says which drill)
#   log      — practice log: routines, live practice, check-ins, everyday-monitor
#              day summaries (no audio; feeds the Today calendar)
COLLECTIONS = {
    "lab": ("lab.json", "lab/"),
    "clip": ("mimic_clips.json", "mimic/clips/"),
    "attempt": ("mimic_attempts.json", "mimic/attempts/"),
    "answer": ("convo_answers.json", "convo/answers/"),
    "drill": ("drills.json", "drills/"),
    "log": ("practice_log.json", "log/"),
}
JSON_FILES = (
    "recordings.json", "targets.json", "settings.json", "passages.json",
    *(j for j, _ in COLLECTIONS.values()),
)
DIRS = ("audio", "analysis", "originals", "targets", "lab", "mimic", "convo", "drills")
AUTO_BACKUPS_KEPT = 12

NORTH_WIND = (
    "The North Wind and the Sun were disputing which was the stronger, when a traveler came "
    "along wrapped in a warm cloak. They agreed that the one who first succeeded in making the "
    "traveler take his cloak off should be considered stronger than the other. Then the North "
    "Wind blew as hard as he could, but the more he blew the more closely did the traveler fold "
    "his cloak around him; and at last the North Wind gave up the attempt. Then the Sun shined "
    "out warmly, and immediately the traveler took off his cloak. And so the North Wind was "
    "obliged to confess that the Sun was the stronger of the two."
)
BUILTIN_PASSAGES = [
    {"id": 1, "name": "The North Wind and the Sun", "text": NORTH_WIND, "builtin": True},
]


def now_stamp() -> str:
    return datetime.now().astimezone().strftime("%Y-%m-%d_%H%M%S")


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(value, indent=2))
    tmp.replace(path)


def sha1(path: Path) -> str:
    h = hashlib.sha1()  # content fingerprint for de-duplication, not security
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class DataStore:
    """All on-disk user data, rooted at `data`. Recordings are read/written via
    the callables from analyze.py (they handle the dev-layout mirror)."""

    def __init__(
        self,
        data: Path,
        backups: Path,
        load_recordings: Callable[[], list[dict]],
        save_recordings: Callable[[list[dict]], None],
    ):
        self.data = data
        self.backups = backups
        self.load_recordings = load_recordings
        self.save_recordings = save_recordings
        self.trash = data / ".trash"

    # ------------------------------------------------------------ basics ---
    @property
    def version_file(self) -> Path:
        return self.data / "data_version.json"

    def targets(self) -> list[dict]:
        return read_json(self.data / "targets.json", [])

    def save_targets(self, t: list[dict]) -> None:
        write_json(self.data / "targets.json", t)

    def passages(self) -> list[dict]:
        p = read_json(self.data / "passages.json", None)
        if p is None:  # first run: seed the built-in passage
            p = [dict(x) for x in BUILTIN_PASSAGES]
            write_json(self.data / "passages.json", p)
        return p

    def save_passages(self, p: list[dict]) -> None:
        write_json(self.data / "passages.json", p)

    def items(self, kind: str) -> list[dict]:
        if kind == "take":
            return self.load_recordings()
        if kind == "target":
            return self.targets()
        return read_json(self.data / COLLECTIONS[kind][0], [])

    def save_items(self, kind: str, items: list[dict]) -> None:
        if kind == "take":
            self.save_recordings(items)
        elif kind == "target":
            self.save_targets(items)
        else:
            write_json(self.data / COLLECTIONS[kind][0], items)

    @staticmethod
    def prefix(kind: str) -> str:
        if kind == "take":  # takes live at the top level ("" — so no `or` fallback here)
            return ""
        if kind == "target":
            return "targets/"
        return COLLECTIONS[kind][1]

    def has_user_data(self) -> bool:
        return bool(self.load_recordings() or self.targets() or any(self.items(k) for k in COLLECTIONS))

    # ------------------------------------------------- startup / versions ---
    def startup(self, app_version: str) -> str | None:
        """Run on every server start. Backs up before an app update and records
        the data format. Returns the backup name if one was made."""
        self.data.mkdir(parents=True, exist_ok=True)
        info = read_json(self.version_file, {})
        made = None
        prev_app = info.get("app_version")
        if app_version == "dev":  # plain `uv run server.py`: don't track versions
            return None
        if self.has_user_data() and prev_app != app_version:
            made = self.backup(f"auto-before-update-{prev_app or 'unknown'}-to-{app_version}")
        if info.get("format", 0) > DATA_FORMAT:
            # data written by a NEWER app: leave it alone, but say so
            print(f"⚠️  data format {info['format']} is newer than this app ({DATA_FORMAT})", flush=True)
        # (future migrations go here: if info.get("format", 1) < 2: ...)
        write_json(self.version_file, {
            "format": max(DATA_FORMAT, info.get("format", 0)),
            "app_version": app_version,
            "updated": datetime.now().astimezone().isoformat(timespec="seconds"),
        })
        return made

    # -------------------------------------------------------------- export ---
    def _iter_files(self):
        for d in DIRS:
            root = self.data / d
            if not root.is_dir():
                continue
            for f in sorted(root.rglob("*")):
                if f.is_file() and not f.name.startswith("."):
                    yield f, f.relative_to(self.data).as_posix()

    def export_zip(self, dest: Path, app_version: str = "") -> Path:
        recs = self.load_recordings()
        tg = self.targets()
        manifest = {
            "app": APP_ID,
            "format": DATA_FORMAT,
            "app_version": app_version,
            "exported_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "counts": {
                "recordings": len(recs), "targets": len(tg), "passages": len(self.passages()),
                **{k: len(self.items(k)) for k in COLLECTIONS},
            },
        }
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".part")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest, indent=2))
            z.writestr("recordings.json", json.dumps(recs, indent=2))
            z.writestr("targets.json", json.dumps(tg, indent=2))
            z.writestr("settings.json", json.dumps(read_json(self.data / "settings.json", {}), indent=2))
            z.writestr("passages.json", json.dumps(self.passages(), indent=2))
            for kind, (jname, _) in COLLECTIONS.items():
                z.writestr(jname, json.dumps(self.items(kind), indent=2))
            for f, rel in self._iter_files():
                # audio is already compressed — store it, deflate the JSON
                kind = zipfile.ZIP_DEFLATED if f.suffix == ".json" else zipfile.ZIP_STORED
                z.write(f, rel, compress_type=kind)
        tmp.replace(dest)
        return dest

    # ------------------------------------------------------------- backups ---
    def backup(self, label: str) -> str:
        stem = f"{label}-{now_stamp()}"
        name, n = f"{stem}.zip", 2
        while (self.backups / name).exists():  # never overwrite an earlier backup
            name, n = f"{stem}-{n}.zip", n + 1
        self.export_zip(self.backups / name)
        self._prune_auto()
        return name

    def _prune_auto(self) -> None:
        autos = sorted(self.backups.glob("auto-*.zip"), key=lambda p: p.stat().st_mtime)
        for old in autos[:-AUTO_BACKUPS_KEPT]:
            old.unlink(missing_ok=True)

    def list_backups(self) -> list[dict]:
        if not self.backups.is_dir():
            return []
        out = []
        for f in sorted(self.backups.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
            st = f.stat()
            out.append({
                "name": f.name,
                "bytes": st.st_size,
                "created": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds"),
                "auto": f.name.startswith("auto-"),
            })
        return out

    def backup_path(self, name: str) -> Path:
        p = (self.backups / Path(name).name).resolve()
        if p.parent != self.backups.resolve() or p.suffix != ".zip" or not p.exists():
            raise FileNotFoundError(name)
        return p

    # -------------------------------------------------------------- import ---
    @staticmethod
    def _open_checked(zpath: Path) -> tuple[zipfile.ZipFile, dict]:
        try:
            z = zipfile.ZipFile(zpath)
        except zipfile.BadZipFile as exc:
            raise ValueError("That file isn't a Voice Garden export (.zip).") from exc
        names = z.namelist()
        if "manifest.json" not in names:
            z.close()
            raise ValueError("That zip isn't a Voice Garden export (no manifest.json).")
        manifest = json.loads(z.read("manifest.json"))
        if manifest.get("app") != APP_ID:
            z.close()
            raise ValueError("That zip wasn't made by Voice Garden.")
        if manifest.get("format", 0) > DATA_FORMAT:
            z.close()
            raise ValueError("That export is from a newer version of Voice Garden — update this app first.")
        for n in names:  # refuse anything that could escape the data folder
            p = Path(n)
            top = p.parts[0] if p.parts else ""
            if p.is_absolute() or ".." in p.parts or (top not in DIRS and n not in (*JSON_FILES, "manifest.json")):
                z.close()
                raise ValueError(f"Unexpected file in export: {n}")
        return z, manifest

    def import_zip(self, zpath: Path, mode: str = "merge") -> dict:
        """mode = "merge" (add what's new, keep everything here) or "replace"
        (make this install an exact copy of the export). A backup of the current
        data is always written first."""
        z, manifest = self._open_checked(zpath)
        with z, tempfile.TemporaryDirectory(prefix="vg-import-") as tmpd:
            tmp = Path(tmpd)
            z.extractall(tmp)
            backup = self.backup("auto-before-import") if self.has_user_data() else None
            if mode == "replace" or not self.has_user_data():
                result = self._replace_from(tmp)
                result["mode"] = "replace"
            else:
                result = self._merge_from(tmp)
                result["mode"] = "merge"
        result["backup"] = backup
        result["source_app_version"] = manifest.get("app_version", "")
        return result

    def _replace_from(self, src: Path) -> dict:
        # move current data aside first so a failure can be rolled back
        aside = Path(tempfile.mkdtemp(prefix="vg-aside-", dir=self.data.parent))
        moved = []
        try:
            for name in (*JSON_FILES, *DIRS):
                cur = self.data / name
                if cur.exists():
                    shutil.move(str(cur), aside / name)
                    moved.append(name)
            for d in DIRS:
                if (src / d).is_dir():
                    shutil.copytree(src / d, self.data / d)
            for j in ("targets.json", "settings.json", "passages.json", *(c[0] for c in COLLECTIONS.values())):
                if (src / j).exists():
                    shutil.copy2(src / j, self.data / j)
            recs = read_json(src / "recordings.json", [])
            self.save_recordings(recs)
        except Exception:
            for name in (*JSON_FILES, *DIRS):
                p = self.data / name
                if p.is_dir():
                    shutil.rmtree(p, ignore_errors=True)
                elif p.exists():
                    p.unlink()
            for name in moved:
                shutil.move(str(aside / name), self.data / name)
            raise
        finally:
            shutil.rmtree(aside, ignore_errors=True)
        return {"added_recordings": len(recs), "added_targets": len(self.targets()),
                "added_lab": len(self.items("lab")), "added_clips": len(self.items("clip")),
                "added_attempts": len(self.items("attempt")),
                "added_answers": len(self.items("answer")), "added_drills": len(self.items("drill")),
                "skipped": 0}

    @staticmethod
    def _fingerprint(base: Path, entry: dict) -> str | None:
        rel = entry.get("original") or entry.get("audio")
        p = base / rel if rel else None
        return sha1(p) if p and p.exists() else None

    def _copy_entry(self, src: Path, entry: dict, new_id: int, prefix: str) -> dict:
        """Copy one take/target's files from an extracted export under a new id."""
        out = dict(entry, id=new_id)
        for key, sub, name_fmt in (
            ("audio", "audio", "{id:03d}{ext}"),
            ("original", "originals", "{id:03d}{ext}"),
            ("detail", "analysis", "{id}.json"),
        ):
            rel = entry.get(key)
            if not rel or not (src / rel).exists():
                continue
            ext = Path(rel).suffix
            dest_rel = f"{prefix}{sub}/" + name_fmt.format(id=new_id, ext=ext)
            (self.data / dest_rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src / rel, self.data / dest_rel)
            out[key] = dest_rel
        return out

    def _merge_from(self, src: Path) -> dict:
        added_r = added_t = skipped = 0
        # takes
        recs = self.load_recordings()
        seen = {fp for r in recs if (fp := self._fingerprint(self.data, r))}
        next_id = max((r["id"] for r in recs), default=0) + 1
        incoming = sorted(read_json(src / "recordings.json", []),
                          key=lambda r: (r.get("date", ""), r.get("created_at", ""), r["id"]))
        for r in incoming:
            fp = self._fingerprint(src, r)
            if fp and fp in seen:
                skipped += 1
                continue
            recs.append(self._copy_entry(src, r, next_id, ""))
            seen.add(fp)
            next_id += 1
            added_r += 1
        recs.sort(key=lambda r: r["id"])
        self.save_recordings(recs)
        # target voices
        tg = self.targets()
        seen_t = {fp for t in tg if (fp := self._fingerprint(self.data, t))}
        next_t = max((t["id"] for t in tg), default=0) + 1
        for t in read_json(src / "targets.json", []):
            fp = self._fingerprint(src, t)
            if fp and fp in seen_t:
                skipped += 1
                continue
            tg.append(self._copy_entry(src, t, next_t, "targets/"))
            seen_t.add(fp)
            next_t += 1
            added_t += 1
        self.save_targets(tg)
        # reading passages (by text)
        ps = self.passages()
        texts = {p["text"].strip() for p in ps}
        next_p = max((p["id"] for p in ps), default=0) + 1
        for p in read_json(src / "passages.json", []):
            if p.get("text", "").strip() and p["text"].strip() not in texts:
                ps.append({"id": next_p, "name": p.get("name", f"Passage {next_p}"), "text": p["text"]})
                texts.add(p["text"].strip())
                next_p += 1
        self.save_passages(ps)
        # analysis history + game clips (+ their attempts, re-linked to new clip ids)
        clip_ids: dict[int, int] = {}
        added_k = {"lab": 0, "clip": 0, "attempt": 0, "answer": 0, "drill": 0, "log": 0}
        for kind in ("lab", "clip", "attempt", "answer", "drill", "log"):
            items = self.items(kind)
            # entries without audio (the practice log) are matched by sync id, or by what they say
            def log_key(e: dict) -> str:
                return (f"uid:{e['uid']}" if e.get("uid") else
                        "log:" + json.dumps([e.get("kind"), e.get("date"), e.get("name"), e.get("created_at"),
                                             e.get("device")], sort_keys=True))
            seen_k = {fp for i in items if (fp := self._fingerprint(self.data, i) or (log_key(i) if kind == "log" else None))}
            next_k = max((i["id"] for i in items), default=0) + 1
            for e in read_json(src / COLLECTIONS[kind][0], []):
                if kind == "attempt":
                    if e.get("clip_id") not in clip_ids:
                        continue
                    e = dict(e, clip_id=clip_ids[e["clip_id"]])
                fp = self._fingerprint(src, e) or (log_key(e) if kind == "log" else None)
                if fp and fp in seen_k:
                    if kind == "clip":  # same clip already here: map onto it
                        clip_ids[e["id"]] = next(
                            (i["id"] for i in items if self._fingerprint(self.data, i) == fp), e["id"])
                    skipped += 1
                    continue
                if kind == "clip":
                    clip_ids[e["id"]] = next_k
                items.append(self._copy_entry(src, e, next_k, COLLECTIONS[kind][1]))
                seen_k.add(fp)
                next_k += 1
                added_k[kind] += 1
            self.save_items(kind, items)
        return {"added_recordings": added_r, "added_targets": added_t, "added_lab": added_k["lab"],
                "added_clips": added_k["clip"], "added_attempts": added_k["attempt"],
                "added_answers": added_k["answer"], "added_drills": added_k["drill"],
                "added_log": added_k["log"], "skipped": skipped}

    # --------------------------------------------------------------- trash ---
    def _move_files(self, entry: dict, box: Path) -> None:
        for key in ("audio", "original", "detail"):
            rel = entry.get(key)
            if rel and (self.data / rel).exists():
                dest = box / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                try:
                    shutil.move(str(self.data / rel), dest)
                except OSError:
                    # Windows: a file that's still being played can't be moved.
                    # Keep a copy in the trash; the original is left in place.
                    shutil.copy2(self.data / rel, dest)

    def to_trash(self, kind: str, entry: dict, children: list[tuple[str, dict]] | None = None) -> str:
        """Move a removed item's files into .trash/ instead of deleting. `children`
        (e.g. a game clip's attempts) travel in the same box and come back with it."""
        name = f"{now_stamp()}-{kind}-{entry['id']}"
        box = self.trash / name
        box.mkdir(parents=True, exist_ok=True)
        self._move_files(entry, box)
        for _k, child in children or []:
            self._move_files(child, box)
        write_json(box / "entry.json", {
            "kind": kind, "entry": entry,
            "children": [{"kind": k, "entry": c} for k, c in children or []],
        })
        return name

    def list_trash(self) -> list[dict]:
        if not self.trash.is_dir():
            return []
        out = []
        for box in sorted(self.trash.iterdir(), reverse=True):
            meta = read_json(box / "entry.json", None)
            if not meta:
                continue
            e = meta["entry"]
            out.append({
                "name": box.name,
                "kind": meta["kind"],
                "label": e.get("label") or e.get("name", ""),
                "date": e.get("date", ""),
                "id": e.get("id"),
            })
        return out

    def restore_from_trash(self, name: str) -> dict:
        box = (self.trash / Path(name).name)
        meta = read_json(box / "entry.json", None)
        if not meta:
            raise FileNotFoundError(name)
        kind, entry = meta["kind"], meta["entry"]
        items = self.items(kind)
        prefix = self.prefix(kind)
        fp = self._fingerprint(box, entry)
        if fp:  # already back (e.g. via a backup restore)? don't duplicate it
            for i in items:
                if self._fingerprint(self.data, i) == fp:
                    shutil.rmtree(box, ignore_errors=True)
                    return i
        new_id = entry["id"] if all(i["id"] != entry["id"] for i in items) else max(i["id"] for i in items) + 1
        restored = self._copy_entry(box, entry, new_id, prefix)
        items.append(restored)
        items.sort(key=lambda i: i["id"])
        self.save_items(kind, items)
        for child in meta.get("children", []):
            ck, ce = child["kind"], dict(child["entry"])
            if ck == "attempt":
                ce["clip_id"] = new_id
            citems = self.items(ck)
            cid = max((i["id"] for i in citems), default=0) + 1
            citems.append(self._copy_entry(box, ce, cid, self.prefix(ck)))
            self.save_items(ck, citems)
        shutil.rmtree(box, ignore_errors=True)
        return restored
