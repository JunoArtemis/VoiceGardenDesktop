"""Sync engine test: several simulated computers sharing one pool folder.

    uv run python scripts/test_sync.py
    uv run python scripts/test_sync.py --phone windows    # that computer is the phone app

No Syncthing needed — the computers share the same folder directly, which is
what Syncthing makes happen between real machines. Run from the repo root.
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import sync as vsync  # noqa: E402
from datastore import DataStore, read_json, write_json  # noqa: E402

DEFAULTS = {"active_targets": [], "register_floor": 165.0, "register_floor_custom": False, "default_passage": 1,
            "claude_enabled": False, "stt_enabled": False, "convo_custom_prompts": []}


class Computer:
    def __init__(self, base: Path, name: str):
        self.name = name
        self.data = base / name / "data"
        self.data.mkdir(parents=True)
        rj = self.data / "recordings.json"
        write_json(rj, [])
        self.store = DataStore(self.data, base / name / "backups",
                               lambda: read_json(rj, []), lambda r: write_json(rj, r))
        self.lock = threading.Lock()
        self.settings_changed: list[set] = []
        self.eng = vsync.SyncEngine(
            self.store, self.lock,
            read_settings=lambda: {**DEFAULTS, **read_json(self.data / "settings.json", {})},
            write_settings=lambda s: write_json(self.data / "settings.json", s),
            on_settings=self.settings_changed.append,
            app_version=lambda: "test",
        )
        self.eng.device["name"] = name

    # --- helpers that mimic what the server endpoints do
    def add(self, kind: str, audio: bytes | None = None, **fields) -> dict:
        items = self.store.items(kind)
        new_id = max((i["id"] for i in items), default=0) + 1
        pre = self.store.prefix(kind)
        audio = audio if audio is not None else secrets.token_bytes(4000)
        (self.data / f"{pre}audio").mkdir(parents=True, exist_ok=True)
        (self.data / f"{pre}analysis").mkdir(parents=True, exist_ok=True)
        (self.data / f"{pre}audio/{new_id:03d}.webm").write_bytes(audio)
        (self.data / f"{pre}analysis/{new_id}.json").write_text(json.dumps({"frames": [1, 2, new_id]}))
        e = {"id": new_id, "audio": f"{pre}audio/{new_id:03d}.webm", "detail": f"{pre}analysis/{new_id}.json",
             "pitch": {"mean": 180}, **fields}
        items.append(e)
        self.store.save_items(kind, items)
        return e

    def edit(self, kind: str, item_id: int, **fields) -> None:
        items = self.store.items(kind)
        for e in items:
            if e["id"] == item_id:
                e.update(fields)
        self.store.save_items(kind, items)

    def trash(self, kind: str, item_id: int) -> None:
        items = self.store.items(kind)
        e = next(i for i in items if i["id"] == item_id)
        children = []
        if kind == "clip":
            atts = self.store.items("attempt")
            children = [("attempt", a) for a in atts if a.get("clip_id") == item_id]
            self.store.save_items("attempt", [a for a in atts if a.get("clip_id") != item_id])
        self.store.to_trash(kind, e, children)
        self.store.save_items(kind, [i for i in items if i["id"] != item_id])

    def settings(self) -> dict:
        return {**DEFAULTS, **read_json(self.data / "settings.json", {})}

    def put_settings(self, **kw) -> None:
        write_json(self.data / "settings.json", {**self.settings(), **kw})

    def sync(self) -> dict:
        self.eng.sync_once()
        st = self.eng.status()
        assert not st["last_error"], f"{self.name}: {st['last_error']}"
        return st

    def view(self) -> dict:
        """What the person sees, independent of local ids: per kind, sorted normalized records."""
        out = {}
        maps = {k: {e["id"]: e.get("uid") for e in self.eng._items(k)} for k in vsync.KINDS}
        for kind in vsync.KINDS:
            rows = []
            for e in self.eng._items(kind):
                rec, blobs, _ = self.eng._normalize(kind, e, maps)
                rows.append(json.dumps([e.get("uid"), rec, blobs], sort_keys=True))
            out[kind] = sorted(rows)
        s = self.settings()
        out["settings"] = self.eng._settings_out(s, maps)
        return out

    def files_ok(self) -> None:
        for kind in vsync.KINDS[1:]:
            for e in self.store.items(kind):
                for f in ("audio", "original", "detail"):
                    if e.get(f):
                        assert (self.data / e[f]).is_file(), f"{self.name} {kind} #{e['id']} missing {e[f]}"


def _canon(x):
    """Numbers as values (172.0 == 172): the phone app's JSON doesn't keep a trailing .0."""
    if isinstance(x, float) and x.is_integer():
        return int(x)
    if isinstance(x, list):
        return [_canon(v) for v in x]
    if isinstance(x, dict):
        return {k: _canon(v) for k, v in x.items()}
    return x


def _canon_view(v: dict) -> dict:
    return {k: (_canon(rows) if k == "settings" else sorted(json.dumps(_canon(json.loads(r)), sort_keys=True) for r in rows))
            for k, rows in v.items()}


def same(*cs: Computer) -> None:
    views = [_canon_view(c.view()) for c in cs]
    for c, v in zip(cs[1:], views[1:]):
        for k in views[0]:
            if v[k] != views[0][k]:
                print(f"--- {cs[0].name} {k}:", *views[0][k], sep="\n  ")
                print(f"--- {c.name} {k}:", *v[k], sep="\n  ")
                raise AssertionError(f"{cs[0].name} and {c.name} differ in {k}")
    for c in cs:
        c.files_ok()


def rounds(*cs: Computer, n: int = 2) -> None:
    for _ in range(n):
        for c in cs:
            c.sync()


def count(c: Computer, kind: str) -> int:
    return len(c.eng._items(kind))


@contextmanager
def older_version(c, kind: str):
    """`c` acts like an older app that doesn't know `kind` yet."""
    if getattr(c, "is_phone", False):
        c.skip_kind(kind)
        try:
            yield
        finally:
            c.skip_kind(None)
        return
    real_valid = vsync.SyncEngine._valid
    vsync.SyncEngine._valid = staticmethod(lambda op: real_valid(op) and op.get("kind") != kind)
    try:
        yield
    finally:
        vsync.SyncEngine._valid = staticmethod(real_valid)


def main(phones: set[str] = frozenset()) -> None:
    base = Path(tempfile.mkdtemp(prefix="vg-synctest-"))
    made = []

    def computer(name: str):
        if name in phones:
            from phone_peer import PhoneComputer
            c = PhoneComputer(base, name)
        else:
            c = Computer(base, name)
        made.append(c)
        return c

    if phones:
        print("phone:", ", ".join(sorted(phones)))
    try:
        pool_dir = base / "Syncthing" / "VoiceGarden"
        pool_dir.mkdir(parents=True)
        (pool_dir / ".stfolder").mkdir()
        a, b, c = computer("mac"), computer("windows"), computer("laptop")

        # --- A has data before sync starts
        shared_audio = secrets.token_bytes(5000)
        a.add("take", shared_audio, label="first", date="2026-11-01")
        a.add("take", label="second", date="2026-11-02")
        t = a.add("target", name="Target A")
        clip = a.add("clip", name="clip 1", transcript="hello")
        a.add("attempt", clip_id=clip["id"], name="attempt 1")
        a.add("attempt", clip_id=clip["id"], name="attempt 2")
        a.add("answer", session_id="s1", prompt="How was your day?")
        ps = a.store.passages()
        ps.append({"id": 2, "name": "Rainbow", "text": "When the sunlight strikes raindrops in the air"})
        a.store.save_passages(ps)
        a.add("take", label="read rainbow", passage_id=2, passage_name="Rainbow")
        a.put_settings(register_floor=172.0, register_floor_custom=True, active_targets=[t["id"]], default_passage=2)

        # B has its own data, including the same recording as A's first take (e.g. an earlier import)
        b.add("take", label="b only")
        b.add("take", shared_audio, label="first (b's copy)", date="2026-11-01")

        info = a.eng.inspect(str(pool_dir))
        assert info["syncthing_folder"] and not info["has_pool"], info
        a.eng.create(str(pool_dir), "Juno's garden")
        a.sync()
        # phones' gallery apps must not list the audio folders as albums
        assert (Path(a.eng.state["pool_root"]) / "blobs" / ".nomedia").exists()
        info = b.eng.inspect(str(pool_dir))
        assert info["has_pool"] and info["pool"]["name"] == "Juno's garden", info
        b.eng.join(str(pool_dir))
        b.sync()
        rounds(a, b)
        same(a, b)
        assert count(a, "take") == 4, count(a, "take")  # first, second, rainbow, b only — duplicate merged
        assert b.settings()["register_floor"] == 172.0
        bt = b.store.targets()[0]
        assert b.settings()["active_targets"] == [bt["id"]]
        rb = next(r for r in b.store.load_recordings() if r["label"] == "read rainbow")
        bp = next(p for p in b.store.passages() if p["name"] == "Rainbow")
        assert rb["passage_id"] == bp["id"] and b.settings()["default_passage"] == bp["id"]
        assert count(b, "passage") == 2, b.store.passages()  # built-in passage not duplicated
        print("✓ join: everything arrived, duplicate take merged, settings + links mapped")

        # --- edits flow both ways; the newest edit wins
        b.edit("take", rb["id"], label="rainbow (edited on windows)")
        rounds(b, a)
        same(a, b)
        assert any(r["label"] == "rainbow (edited on windows)" for r in a.store.load_recordings())
        a1 = next(r for r in a.store.load_recordings() if r["label"] == "second")
        b1 = next(r for r in b.store.load_recordings() if r["label"] == "second")
        a.edit("take", a1["id"], label="older edit")
        a.sync()
        time.sleep(0.3)  # a real "later" edit (same-millisecond edits count as simultaneous)
        b.edit("take", b1["id"], label="newer edit")
        b.sync()
        rounds(a, b)
        same(a, b)
        assert any(r["label"] == "newer edit" for r in a.store.load_recordings())
        print("✓ edits: both directions, newest wins on a conflict")

        # --- a third computer joins and gets an identical garden
        c.eng.join(str(pool_dir))
        rounds(c, a, b, c)
        same(a, b, c)
        print("✓ third computer joined with an identical garden")

        # --- removing a clip sends it (and its attempts) to the others' trash; restore brings it back
        a_clip = a.store.items("clip")[0]
        a.trash("clip", a_clip["id"])
        rounds(a, b, c)
        same(a, b, c)
        assert count(b, "clip") == 0 and count(b, "attempt") == 0
        tb = [x for x in b.store.list_trash() if x["kind"] == "clip"]
        assert tb, b.store.list_trash()
        b.store.restore_from_trash(tb[0]["name"])
        rounds(b, a, c)
        same(a, b, c)
        assert count(a, "clip") == 1 and count(a, "attempt") == 2 and count(c, "attempt") == 2
        print("✓ removal goes to the other computers' trash; restoring there brings it back everywhere")

        # --- settings + target removal
        b.put_settings(register_floor=180.0, register_floor_custom=True, convo_custom_prompts=["What made you smile?"])
        rounds(b, a, c)
        same(a, b, c)
        assert a.settings()["register_floor"] == 180.0 and {"register_floor"} <= set().union(*a.settings_changed)
        b.edit("take", b1["id"])  # no-op
        c_t = c.store.targets()[0]
        c.trash("target", c_t["id"])
        c.put_settings(active_targets=[])
        rounds(c, a, b)
        same(a, b, c)
        assert a.settings()["active_targets"] == [] and count(a, "target") == 0
        print("✓ settings follow you; a removed target leaves the active list everywhere")

        # --- mass-removal guard: data wiped on one computer is NOT pushed out silently
        for i in range(6):
            a.add("lab", name=f"lab {i}")
        rounds(a, b, c)
        same(a, b, c)
        a.store.save_items("lab", [])
        st = a.sync()
        assert st["held"]["count"] == 6, st["held"]
        rounds(b, c)
        assert count(b, "lab") == 6, "guard failed: removals went out"
        a.eng.resolve_held("restore")
        rounds(a, a)
        assert count(a, "lab") == 6, count(a, "lab")
        same(a, b, c)
        a.store.save_items("lab", [])
        assert a.sync()["held"]["count"] == 6
        a.eng.resolve_held("apply")
        rounds(a, b, c)
        same(a, b, c)
        assert count(b, "lab") == 0 and len([x for x in b.store.list_trash() if x["kind"] == "lab"]) == 6
        print("✓ mass removal is held for confirmation (restore or apply both work)")

        # --- files that haven't arrived yet: the change waits, then lands
        e = a.add("take", label="late audio")
        a.sync()
        sha = a.eng._file_sha(e["audio"])
        blob = Path(a.eng.state["pool_root"]) / "blobs" / sha[:2] / f"{sha}.webm"
        hidden = blob.with_name("hidden")
        os.replace(blob, hidden)
        st = b.sync()
        assert st["waiting"] >= 1, st
        assert not any(r["label"] == "late audio" for r in b.store.load_recordings())
        os.replace(hidden, blob)
        rounds(b, c, a)
        same(a, b, c)
        print("✓ a change waits until its audio has arrived")

        # --- independence: a second person's pool never mixes with this one
        other_dir = base / "Syncthing" / "FriendsGarden"
        other_dir.mkdir()
        d = computer("friend")
        d.add("take", label="friend's take")
        d.eng.create(str(other_dir), "Friend")
        d.sync()
        same(a, b, c)
        assert count(d, "take") == 1 and count(a, "take") == 5
        # pointing a synced computer at another pool's folder stops sync instead of mixing
        a_root = Path(a.eng.state["pool_root"])
        good = json.loads((a_root / vsync.POOL_FILE).read_text())
        (a_root / vsync.POOL_FILE).write_text(json.dumps({**good, "pool_id": "someoneelse"}))
        a.eng.sync_once()
        assert "different pool" in (a.eng.status()["last_error"] or "")
        (a_root / vsync.POOL_FILE).write_text(json.dumps(good))
        a.sync()
        print("✓ pools are independent; a swapped pool folder stops sync")

        # --- pause / leave
        b.eng.set_paused(True)
        assert not b.eng.status()["enabled"]
        b.eng.set_paused(False)
        c.eng.leave()
        assert not c.eng.status()["set_up"] and count(c, "take") == 5  # leaving keeps the data
        c.eng.join(str(pool_dir))
        rounds(c, a, b)
        same(a, b, c)
        devs = {x["name"] for x in a.eng.status()["devices"]}
        assert devs >= {"mac", "windows", "laptop"}, devs
        print("✓ pause, leave (keeps data) and re-join")

        # --- two takes made from one audio file stay two takes everywhere
        twin = secrets.token_bytes(4500)
        a.add("take", twin, label="twin 1")
        a.add("take", twin, label="twin 2")
        rounds(a, b, c)
        same(a, b, c)
        assert sum(1 for r in b.store.load_recordings() if r["label"].startswith("twin")) == 2
        print("✓ two takes from the same audio file stay two takes")

        # --- restoring a backup made BEFORE sync was on (no sync ids in it) doubles nothing
        before = [{k: v for k, v in r.items() if k != "uid"} for r in a.store.load_recordings()]
        n_before = len(before)
        later = a.add("take", label="added after the backup")
        rounds(a, b, c)
        a.store.save_recordings(before)  # what a "replace" restore of that backup does
        st = a.sync()
        assert st["held"]["count"] == 0, st["held"]
        rounds(b, c, a)
        same(a, b, c)
        assert count(b, "take") == n_before, (count(b, "take"), n_before)
        assert not any(r["label"] == "added after the backup" for r in b.store.load_recordings())
        assert later["id"] not in [r["id"] for r in a.store.load_recordings()]
        print("✓ restoring a pre-sync backup re-recognizes its takes (no duplicates)")

        # --- restoring a removed take from the trash (top-level files)
        r0 = next(r for r in a.store.load_recordings() if r["label"] == "first")
        a.trash("take", r0["id"])
        rounds(a, b, c)
        same(a, b, c)
        name = next(x["name"] for x in c.store.list_trash() if x["kind"] == "take" and x["label"] == "first")
        c.store.restore_from_trash(name)
        rounds(c, a, b)
        same(a, b, c)
        assert any(r["label"] == "first" for r in a.store.load_recordings())
        print("✓ a removed take restored on another computer comes back everywhere")

        # --- practice log entries (no audio) and goals travel too
        items = a.store.items("log")
        items.append({"id": max((i["id"] for i in items), default=0) + 1, "kind": "routine", "name": "Daily",
                      "date": "2026-12-01", "dur_s": 600, "data": {"routine": "daily", "daily": True}})
        a.store.save_items("log", items)
        a.put_settings(goals=[{"id": "g1", "kind": "days", "target": 5, "created": "2026-12-01"}])
        rounds(a, b, c)
        for x in (b, c):
            lg = x.store.items("log")
            assert len(lg) == 1 and lg[0]["data"]["daily"] is True, lg
            assert x.settings()["goals"][0]["target"] == 5, x.settings()
        b.edit("log", b.store.items("log")[0]["id"], dur_s=720)
        rounds(b, a, c)
        assert a.store.items("log")[0]["dur_s"] == 720
        print("✓ practice log (no audio) and goals sync")

        # --- an older version skipped changes it didn't know; updating picks them up
        items = a.store.items("log")
        items.append({"id": max(i["id"] for i in items) + 1, "kind": "checkin", "name": "Check-in",
                      "date": "2026-12-02", "dur_s": 0, "data": {"feel": 4}})
        a.store.save_items("log", items)
        rounds(a)
        n_before = len(b.store.items("log"))
        with older_version(b, "log"):
            rounds(b)  # the "old" b reads past the new log entry without applying it
        assert len(b.store.items("log")) == n_before
        rounds(b)
        assert len(b.store.items("log")) == n_before, "same version must not re-read"
        b.eng.app_version = lambda: "test-updated"
        rounds(b)
        assert len(b.store.items("log")) == n_before + 1, "update didn't pick up skipped changes"
        rounds(a, b, c)
        same(a, b, c)
        print("✓ after an update, changes an older version skipped arrive")

        # --- quiet when nothing changes: no new history is written
        root = Path(a.eng.state["pool_root"])
        sizes = {p.name: p.stat().st_size for p in (root / "log").glob("*.jsonl")}
        rounds(a, b, c, n=3)
        assert sizes == {p.name: p.stat().st_size for p in (root / "log").glob("*.jsonl")}, "sync keeps writing"
        print("✓ quiet: extra rounds write nothing")

        logs = sorted((Path(a.eng.state["pool_root"]) / "log").glob("*.jsonl"))
        print(f"\nAll sync checks passed · {len(logs)} logs, "
              f"{sum(p.stat().st_size for p in logs) / 1024:.1f} KB of change history")
    finally:
        for x in made:
            if hasattr(x, "close"):
                x.close()
        shutil.rmtree(base, ignore_errors=True)


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--phone", action="append", default=[],
                    help="this computer (mac, windows, laptop, friend) runs the phone app's sync engine")
    main(set(sum((x.split(",") for x in ap.parse_args().phone), [])))
