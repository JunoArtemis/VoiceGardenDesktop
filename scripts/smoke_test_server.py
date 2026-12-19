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
import urllib.error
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
            assert entry["register"].get("v") == 3 and entry["register"].get("endings_ok_pct") is not None and entry["register"]["ending_hz"], entry["register"]
            # moving the floor re-scores stored takes from their saved pitch frames
            req = urllib.request.Request(f"{base}/api/settings", data=json.dumps({"register_floor": 180}).encode(),
                                         headers={"Content-Type": "application/json"}, method="PUT")
            with urllib.request.urlopen(req, timeout=60) as r:
                assert json.load(r)["refreshed"] >= 1
            with urllib.request.urlopen(f"{base}/api/recordings", timeout=30) as r:
                assert json.load(r)[0]["register"]["floor_hz"] == 180.0
            print("floor change ok")
            with urllib.request.urlopen(f"{base}/api/claude/status", timeout=60) as r:
                st = json.load(r)
            assert st["enabled"] is False and "route" in st, st
            print("claude status ok:", st["route"])
            with urllib.request.urlopen(f"{base}/api/stt/status", timeout=60) as r:
                sst = json.load(r)
            assert sst["engine"] is True, sst  # speech engine bundled and importable
            print("speech engine ok, model installed:", sst["installed"])

            def post(url: str, fields: dict[str, str]) -> dict:
                body, ctype = multipart(fields, "file", SAMPLE)
                req = urllib.request.Request(f"{base}{url}", data=body, headers={"Content-Type": ctype})
                with urllib.request.urlopen(req, timeout=120) as r:
                    return json.load(r)

            lab = post("/api/lab", {"name": "ci one-off"})
            print("analyze tab:", lab["id"], lab["pitch"]["mean_hz"])
            clip = post("/api/mimic/clips", {"name": "ci clip", "start": "0.2", "end": "2.0"})
            assert abs(clip["duration_s"] - 1.8) < 0.1, clip["duration_s"]
            att = post(f"/api/mimic/clips/{clip['id']}/attempts", {})
            # attempts are conformed to exactly the clip's length
            assert abs(att["duration_s"] - clip["duration_s"]) < 0.03, (att["duration_s"], clip["duration_s"])
            print("mimic:", clip["duration_s"], att["duration_s"])
            ans = post("/api/convo/answers", {"session_id": "ci-session", "prompt": "ci prompt", "turn": "0"})
            assert ans["session_id"] == "ci-session" and ans["pitch"]["mean_hz"], ans
            print("conversation answer ok")

            out = Path(tmp) / "export.zip"
            with urllib.request.urlopen(f"{base}/api/export", timeout=60) as r:
                out.write_bytes(r.read())
            names = zipfile.ZipFile(out).namelist()
            assert "manifest.json" in names and any(n.startswith("audio/") for n in names), names
            assert "lab.json" in names and "mimic_attempts.json" in names, names
            assert any(n.startswith("mimic/attempts/") for n in names), names
            print("export ok:", len(names), "files")

            # live: the newest ~0.6 s of PCM in, the same measures out
            import numpy as np
            import parselmouth
            snd = parselmouth.Sound(str(SAMPLE)).convert_to_mono().resample(16000)
            pcm = (np.clip(snd.values[0][16000:16000 + 9600], -1, 1) * 32767).astype("<i2").tobytes()
            req = urllib.request.Request(f"{base}/api/live/analyze?sr=16000&step=0.12", data=pcm,
                                         headers={"Content-Type": "application/octet-stream"})
            with urllib.request.urlopen(req, timeout=30) as r:
                live = json.load(r)
            assert live["frames"] and "h1a3c" in live, live
            print("live ok:", live["f0"], live["f2"], live["h1a3c"])
            drill = post("/api/drills", {"drill_id": "question", "name": "A real question", "phrase": "ci",
                                         "score": "77", "result": json.dumps({"score": 77})})
            assert drill["drill_id"] == "question" and drill["score"] == 77.0, drill
            print("drill attempt ok")

            # practice log: routines, check-ins, one everyday-monitor row per computer per day
            def jreq(method: str, url: str, data: dict | None = None):
                req = urllib.request.Request(f"{base}{url}", data=json.dumps(data).encode() if data is not None else None,
                                             headers={"Content-Type": "application/json"}, method=method)
                with urllib.request.urlopen(req, timeout=30) as r:
                    return json.load(r)
            r1 = jreq("POST", "/api/log", {"kind": "routine", "name": "Daily", "date": "2026-12-01", "dur_s": 600,
                                           "data": {"routine": "daily", "daily": True}})
            jreq("POST", "/api/log", {"kind": "checkin", "name": "Check-in", "data": {"feel": 4, "tags": ["calm"]}})
            m1 = jreq("PUT", "/api/log/monitor/2026-12-01", {"dur_s": 300, "data": {"speak_s": 300}, "device": "ci"})
            m2 = jreq("PUT", "/api/log/monitor/2026-12-01", {"dur_s": 420, "data": {"speak_s": 420}, "device": "ci"})
            assert m1["id"] == m2["id"] and m2["dur_s"] == 420, (m1, m2)
            log = jreq("GET", "/api/log")
            assert len(log) == 3 and r1["data"]["daily"] is True, log
            try:
                jreq("POST", "/api/log", {"kind": "nope", "name": "x"})
                raise AssertionError("bad kind accepted")
            except urllib.error.HTTPError as e:
                assert e.code == 400
            jreq("PUT", "/api/settings", {"goals": [{"id": "g1", "kind": "days", "target": 5, "created": "2026-12-01"}],
                                          "reminder_time": "19:30"})
            st = jreq("GET", "/api/settings")
            assert st["goals"][0]["target"] == 5 and st["reminder_time"] == "19:30", st
            print("practice log ok")

            # sync: start a pool in a plain folder and check the first round lands there
            pool = Path(tmp) / "pool"
            pool.mkdir()
            req = urllib.request.Request(f"{base}/api/sync/create", data=json.dumps(
                {"folder": str(pool), "name": "ci pool"}).encode(), headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                assert json.load(r)["set_up"] is True
            for _ in range(60):
                with urllib.request.urlopen(f"{base}/api/sync/status", timeout=10) as r:
                    sync = json.load(r)
                if sync["last_sync"] and not sync["running"]:
                    break
                time.sleep(0.5)
            assert not sync["last_error"] and sync["session"]["sent"] >= 5, sync
            assert any((pool / "blobs").rglob("*.json")), "no files reached the pool"
            print("sync ok:", sync["session"]["sent"], "changes sent")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
    print("smoke test passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
