"""A phone in the sync test: drives the phone app's own sync engine
(dashboard-react/src/local/sync.ts, run in Node by dashboard-react/scripts/sync-peer.ts)
with the same interface as test_sync.Computer, so any computer in the test can be a phone.
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "dashboard-react"
_BUNDLE: Path | None = None


def _node() -> str:
    return os.environ.get("VG_NODE") or shutil.which("node") or "node"


def bundle(out_dir: Path) -> Path:
    """Build the peer once per test run (esbuild ships with the dashboard's dev tools)."""
    global _BUNDLE
    if _BUNDLE is None:
        out = out_dir / "sync-peer.mjs"
        esbuild = WEB / "node_modules" / ".bin" / "esbuild"
        subprocess.run([str(esbuild), "scripts/sync-peer.ts", "--bundle", "--platform=node", "--format=esm",
                        "--log-level=warning", f"--outfile={out}"], cwd=WEB, check=True)
        _BUNDLE = out
    return _BUNDLE


class PeerError(Exception):
    pass


class _Rpc:
    def __init__(self, script: Path, name: str):
        self.p = subprocess.Popen([_node(), str(script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  text=True, bufsize=1)
        self.name = name

    def __call__(self, cmd: str, **args):
        self.p.stdin.write(json.dumps({"cmd": cmd, "args": args}) + "\n")
        self.p.stdin.flush()
        line = self.p.stdout.readline()
        if not line:
            raise PeerError(f"{self.name}: the phone peer exited")
        out = json.loads(line)
        if not out["ok"]:
            raise PeerError(f"{self.name}: {out['error']}")
        return out["result"]

    def close(self):
        if self.p.poll() is None:
            self.p.stdin.close()
            self.p.wait(timeout=10)


class _Eng:
    def __init__(self, rpc: _Rpc):
        self.rpc = rpc

    def inspect(self, folder):
        return self.rpc("inspect", folder=str(folder))

    def create(self, folder, name="", device_name=None):
        return self.rpc("create", folder=str(folder), name=name)

    def join(self, folder, device_name=None):
        return self.rpc("join", folder=str(folder))

    def leave(self):
        return self.rpc("leave")

    def set_paused(self, paused):
        return self.rpc("pause", paused=paused)

    def resolve_held(self, action):
        return self.rpc("held", action=action)

    def status(self):
        return self.rpc("status")

    def sync_once(self):
        self.rpc("sync")

    def _items(self, kind):
        return self.rpc("items", kind=kind)

    def _file_sha(self, rel):
        return self.rpc("file_sha", rel=rel)

    @property
    def state(self):
        st = self.rpc("state")
        if st.get("pool_root"):  # like sync.py's: the folder that holds the pool file
            st["pool_root"] = str(Path(st["pool_root"]) / st.get("pool_sub", ""))
        return st

    @property
    def app_version(self):
        return lambda: "?"

    @app_version.setter
    def app_version(self, fn):
        self.rpc("set_version", v=fn())


class _Store:
    def __init__(self, rpc: _Rpc):
        self.rpc = rpc

    def items(self, kind):
        return self.rpc("items", kind=kind)

    def save_items(self, kind, items):
        self.rpc("save_items", kind=kind, items=items)

    def passages(self):
        return self.rpc("items", kind="passage")

    def save_passages(self, items):
        self.rpc("save_items", kind="passage", items=items)

    def targets(self):
        return self.items("target")

    def load_recordings(self):
        return self.items("take")

    def save_recordings(self, items):
        self.save_items("take", items)

    def list_trash(self):
        return self.rpc("list_trash")

    def restore_from_trash(self, name):
        return self.rpc("restore_from_trash", name=name)


class PhoneComputer:
    is_phone = True

    def __init__(self, base: Path, name: str):
        self.name = name
        self.rpc = _Rpc(bundle(base), name)
        self.eng = _Eng(self.rpc)
        self.store = _Store(self.rpc)
        self.rpc("rename", name=name)

    def add(self, kind: str, audio: bytes | None = None, **fields) -> dict:
        return self.rpc("add", kind=kind, audio=base64.b64encode(audio).decode() if audio is not None else None,
                        fields=fields)

    def edit(self, kind: str, item_id: int, **fields) -> None:
        self.rpc("edit", kind=kind, id=item_id, fields=fields)

    def trash(self, kind: str, item_id: int) -> None:
        self.rpc("trash", kind=kind, id=item_id)

    def settings(self) -> dict:
        return self.rpc("settings")

    def put_settings(self, **kw) -> None:
        self.rpc("put_settings", values=kw)

    @property
    def settings_changed(self) -> list[set]:
        return [set(x) for x in self.rpc("settings_changed")]

    def sync(self) -> dict:
        st = self.rpc("sync")
        assert not st["last_error"], f"{self.name}: {st['last_error']}"
        return st

    def view(self) -> dict:
        v = self.rpc("view")
        out = {k: sorted(json.dumps(row, sort_keys=True) for row in rows) for k, rows in v.items() if k != "settings"}
        out["settings"] = v["settings"]
        return out

    def files_ok(self) -> None:
        missing = self.rpc("files_ok")
        assert not missing, f"{self.name} missing files: {missing}"

    def skip_kind(self, kind: str | None) -> None:
        self.rpc("skip_kind", kind=kind)

    def close(self):
        self.rpc.close()
