"""Smoke-test a packaged Voice Garden analysis server (used by CI on every OS).

    uv run python scripts/smoke_test_server.py build/pyinstaller/voice-garden-server/voice-garden-server

Starts the binary on a free port with a throwaway data folder, waits for
/api/health, uploads a bundled reference clip through the real upload API, checks
the analysis came back, exports a backup zip, and shuts the server down. Exits
non-zero on any failure. Standard library only, so it runs anywhere.
"""

from __future__ import annotations

import json
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / "dashboard-react" / "public" / "reference-audio" / "vctk_f294.mp3"


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def multipart(fields: dict[str, str], file_field: str, path: Path) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    out = []
    for k, v in fields.items():
        out.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    out.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{path.name}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n".encode()
    )
    out.append(path.read_bytes())
    out.append(f"\r\n--{boundary}--\r\n".encode())
    return b"".join(out), f"multipart/form-data; boundary={boundary}"


def main() -> int:
    exe = Path(sys.argv[1]).resolve()
    if sys.platform == "win32" and exe.suffix != ".exe":
        exe = exe.with_suffix(".exe")
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    with tempfile.TemporaryDirectory() as tmp:
        data, backups = Path(tmp) / "data", Path(tmp) / "backups"
        proc = subprocess.Popen(
            [str(exe), "--port", str(port), "--data", str(data), "--backups", str(backups),
             "--app-version", "ci", "--static", str(ROOT / "dashboard-react" / "public")],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )
        try:
            for _ in range(240):
                try:
                    with urllib.request.urlopen(f"{base}/api/health", timeout=2) as r:
                        health = json.load(r)
                        break
                except OSError:
                    if proc.poll() is not None:
                        raise SystemExit(f"server exited early:\n{proc.stdout.read().decode(errors='replace')}")
                    time.sleep(0.5)
            else:
                raise SystemExit("server never became healthy")
            print("health:", health)

            body, ctype = multipart({"label": "ci smoke test"}, "file", SAMPLE)
            req = urllib.request.Request(f"{base}/api/recordings", data=body, headers={"Content-Type": ctype})
            with urllib.request.urlopen(req, timeout=120) as r:
                entry = json.load(r)
            pitch = entry["pitch"]["mean_hz"]
            print("analyzed:", entry["id"], pitch, entry["formants"]["f2_hz"], entry["weight"]["h1a3c_db"])
            assert 120 < pitch < 260, pitch
            assert entry["register"]["n_phrases"] > 0

            out = Path(tmp) / "export.zip"
            with urllib.request.urlopen(f"{base}/api/export", timeout=60) as r:
                out.write_bytes(r.read())
            names = zipfile.ZipFile(out).namelist()
            assert "manifest.json" in names and any(n.startswith("audio/") for n in names), names
            print("export ok:", len(names), "files")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
    print("✅ smoke test passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
