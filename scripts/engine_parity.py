"""Compare the two analysis engines (parselmouth vs praatfan-gpl) on real voices.

    .venv/bin/python scripts/engine_parity.py [extra audio files...]
    .venv/bin/python scripts/engine_parity.py --rust [extra audio files...]
    .venv/bin/python scripts/engine_parity.py --wasm [extra audio files...]

The second form checks the Rust port (engine/, built with
`cargo build --release --features file-io` in engine/) against the Python running
on praatfan-gpl, on the same decoded WAV files; the third runs the browser build
(dashboard-react/src/engine/pkg, rebuilt by engine/build-wasm.sh) in Node.

Runs the full take analysis, the register/phrase analysis, the per-frame pitch track
and the Live tab's rolling-window frames on the 21 reference voices (plus any files
given) once with each engine, in separate processes, and reports the differences
against the gate from the Android plan:

    pitch within 1 Hz · formants within 3% · weight within 0.5 dB ·
    register and phrase endings unchanged

Exit code 0 when every clip passes the gate.
"""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REFS = sorted((ROOT / "dashboard-react" / "public" / "reference-audio").glob("*.mp3"))
FLOOR = 165.0


def run_engine(engine: str, files: list[Path], out: Path) -> None:
    env = dict(os.environ, VG_ENGINE=engine, PYTHONPATH=str(ROOT))
    subprocess.run([sys.executable, __file__, "--worker", str(out), *map(str, files)],
                   check=True, env=env, cwd=ROOT)


def worker(out: Path, files: list[str]) -> None:
    import time

    import numpy as np

    import analyze as az
    from praat_engine import Snd, engine_name

    res: dict = {"engine": engine_name(), "clips": {}}
    for f in files:
        t0 = time.perf_counter()
        sound = az.load_sound(Path(f))
        cp = az.clean_pitch(sound)
        metrics = az.analyze(sound, cp)
        detail, register = az.analyze_register(sound, FLOOR, cp)
        t_full = time.perf_counter() - t0
        # Live: 0.6 s windows every 0.25 s over the clip, as the Live tab sends them
        x = sound.resample(16000).samples
        live = []
        t1 = time.perf_counter()
        ref_db = None
        for end in np.arange(0.6, len(x) / 16000, 0.25):
            seg = x[int((end - 0.6) * 16000): int(end * 16000)]
            r = az.live_frame((seg * 32767).astype(np.int16).astype(np.float64) / 32767, 16000,
                              step_s=0.25, ref_db=ref_db)
            if r.get("db") is not None:
                ref_db = r["db"] if ref_db is None else max(ref_db, r["db"])
            live.append({k: r.get(k) for k in ("f0", "f1", "f2", "h1a3c", "voiced")})
        n_live = max(1, len(live))
        res["clips"][Path(f).name] = {
            "metrics": metrics, "register": register,
            "phrases": [{k: p.get(k) for k in ("start", "end", "ending_kind", "ending_drop_st")}
                        for p in detail["phrases"]],
            "frames": detail["frames"]["hz"], "live": live,
            "secs_full": round(t_full, 2), "ms_live": round(1000 * (time.perf_counter() - t1) / n_live, 1),
        }
        print(f"  {engine_name()}: {Path(f).name} {t_full:.1f}s", flush=True)
    out.write_text(json.dumps(res))


def num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def compare(a: dict, b: dict) -> bool:
    print(f"\nreference: {a['engine']}   candidate: {b['engine']}\n")
    hdr = f"{'clip':<16}{'pitch Hz':>10}{'F1 %':>7}{'F2 %':>7}{'F3 %':>7}{'weight dB':>11}{'phrases':>9}{'endings':>9}{'frames':>9}{'live F0':>9}{'live F2 %':>10}{'time x':>8}  ok"
    print(hdr)
    print("-" * len(hdr))
    all_ok = True
    worst: dict[str, float] = {}
    for name, ra in a["clips"].items():
        rb = b["clips"][name]
        ma, mb = ra["metrics"], rb["metrics"]

        def d(path, rel=False):
            va, vb = ma, mb
            for k in path:
                va, vb = (va or {}).get(k), (vb or {}).get(k)
            va, vb = num(va), num(vb)
            if va is None and vb is None:
                return 0.0
            if va is None or vb is None:
                return float("inf")
            return abs(vb - va) / abs(va) * 100 if rel else abs(vb - va)

        dp = max(d(("pitch", k)) for k in ("median_hz", "mean_hz", "min_hz", "max_hz") if k in (ma.get("pitch") or {}))
        df = [d(("formants", f"f{n}_hz"), rel=True) for n in (1, 2, 3)]
        dw = d(("weight", "h1a3c_db"))
        ph_a, ph_b = ra["phrases"], rb["phrases"]
        same_ph = len(ph_a) == len(ph_b) and all(abs(x["start"] - y["start"]) < 0.06 and abs(x["end"] - y["end"]) < 0.06
                                                for x, y in zip(ph_a, ph_b))
        same_end = [x.get("ending_kind") for x in ph_a] == [y.get("ending_kind") for y in ph_b]
        fa, fb = ra["frames"], rb["frames"]
        n = min(len(fa), len(fb))
        agree = sum(1 for i in range(n) if (fa[i] is None) == (fb[i] is None)
                    and (fa[i] is None or abs(fa[i] - fb[i]) <= 1.0)) / max(1, n) * 100
        la, lb = ra["live"], rb["live"]
        lf0 = [abs(x["f0"] - y["f0"]) for x, y in zip(la, lb) if x["f0"] and y["f0"]]
        lf2 = [abs(x["f2"] - y["f2"]) / x["f2"] * 100 for x, y in zip(la, lb) if x["f2"] and y["f2"]]
        lf0m = max(lf0) if lf0 else 0.0
        lf2m = max(lf2) if lf2 else 0.0
        speed = rb["secs_full"] / max(0.01, ra["secs_full"])
        ok = dp <= 1.0 and max(df) <= 3.0 and dw <= 0.5 and same_ph and same_end
        all_ok &= ok
        for k, v in (("pitch", dp), ("f1", df[0]), ("f2", df[1]), ("f3", df[2]), ("weight", dw),
                     ("live_f0", lf0m), ("live_f2", lf2m)):
            worst[k] = max(worst.get(k, 0.0), v)
        print(f"{name[:15]:<16}{dp:>10.2f}{df[0]:>7.2f}{df[1]:>7.2f}{df[2]:>7.2f}{dw:>11.2f}"
              f"{('same' if same_ph else 'DIFF'):>9}{('same' if same_end else 'DIFF'):>9}{agree:>8.1f}%"
              f"{lf0m:>9.2f}{lf2m:>10.2f}{speed:>8.2f}  {'✓' if ok else '✗'}")
    print("\nworst:", ", ".join(f"{k} {v:.2f}" for k, v in worst.items()))
    sa = sum(c["secs_full"] for c in a["clips"].values())
    sb = sum(c["secs_full"] for c in b["clips"].values())
    la = sum(c["ms_live"] for c in a["clips"].values()) / len(a["clips"])
    lb = sum(c["ms_live"] for c in b["clips"].values()) / len(b["clips"])
    print(f"time: full analysis {sa:.1f}s vs {sb:.1f}s · live frame {la:.1f} ms vs {lb:.1f} ms")
    print("\nPASS" if all_ok else "\nFAIL: see ✗ rows")
    return all_ok


def run_rust(wavs: list[Path], names: list[str], wasm: bool = False) -> dict:
    if wasm:
        cmd = ["node", str(ROOT / "engine" / "wasm-cli.mjs")]
        label = "vg-engine (WebAssembly, in Node)"
    else:
        exe = ROOT / "engine" / "target" / "release" / "vg-analyze"
        if not exe.exists():
            sys.exit("build the Rust engine first: cd engine && cargo build --release --features file-io")
        cmd = [str(exe)]
        label = "vg-engine (Rust, native)"
    res: dict = {"engine": label, "clips": {}}
    for wav, name in zip(wavs, names):
        take = json.loads(subprocess.run([*cmd, "take", str(wav), str(FLOOR)], check=True,
                                         capture_output=True, text=True).stdout)
        live = json.loads(subprocess.run([*cmd, "live", str(wav)], check=True,
                                         capture_output=True, text=True).stdout)
        res["clips"][name] = {
            "metrics": take["metrics"], "register": take["register"],
            "phrases": [{k: p.get(k) for k in ("start", "end", "ending_kind", "ending_drop_st")}
                        for p in take["detail"]["phrases"]],
            "frames": take["detail"]["frames"]["hz"], "live": live["live"],
            "secs_full": round(take["secs"], 2), "ms_live": round(live["ms_live"], 1),
            "_full": take,
        }
        print(f"  rust: {name} {take['secs']:.1f}s", flush=True)
    return res


def deep_diff(a: dict, b: dict) -> int:
    """Every field of the stored results, not just the gate's: prints what differs."""
    worst: dict = {}

    def walk(x, y, path):
        if isinstance(x, dict):
            for k in x:
                walk(x[k], (y or {}).get(k) if isinstance(y, dict) else None, f"{path}.{k}")
        elif isinstance(x, list):
            if not isinstance(y, list) or len(x) != len(y):
                worst[path] = ("length", len(x), len(y) if isinstance(y, list) else y)
                return
            for u, v in zip(x, y):
                walk(u, v, path + "[]")
        elif isinstance(x, (int, float)) and not isinstance(x, bool):
            if not isinstance(y, (int, float)) or isinstance(y, bool):
                worst[path] = ("missing", x, y)
                return
            d = abs(x - y)
            if d > 0 and (path not in worst or worst[path][0] == "diff" and d > worst[path][1]):
                worst[path] = ("diff", d, x, y)
        elif x != y:
            worst[path] = ("not equal", x, y)

    for name, ra in a["clips"].items():
        rb = b["clips"][name]
        walk({"metrics": ra["metrics"], "register": ra["register"], "frames": ra["frames"], "live": ra["live"]},
             {"metrics": rb["metrics"], "register": rb["register"], "frames": rb["frames"], "live": rb["live"]}, "")
    for k, v in sorted(worst.items()):
        print(f"  {k}: {v}")
    print(f"fields that differ anywhere: {len(worst)}")
    return len(worst)


def main() -> None:
    if len(sys.argv) > 2 and sys.argv[1] == "--worker":
        worker(Path(sys.argv[2]), sys.argv[3:])
        return
    if len(sys.argv) > 1 and sys.argv[1] in ("--rust", "--wasm"):
        sys.path.insert(0, str(ROOT))
        from analyze import to_wav_mono
        files = REFS + [Path(f).resolve() for f in sys.argv[2:]]
        with tempfile.TemporaryDirectory() as td:
            wavs, names = [], []
            for f in files:  # decode once, so both sides analyze the very same samples
                w = to_wav_mono(f)
                dst = Path(td) / (f.stem + ".wav")
                w.replace(dst)
                wavs.append(dst)
                names.append(dst.name)
            pa = Path(td) / "a.json"
            run_engine("praatfan", wavs, pa)
            a = json.loads(pa.read_text())
            b = run_rust(wavs, names, wasm=sys.argv[1] == "--wasm")
        ok = compare(a, b)
        print()
        deep_diff(a, b)
        sys.exit(0 if ok else 1)
    files = REFS + [Path(f).resolve() for f in sys.argv[1:]]
    with tempfile.TemporaryDirectory() as td:
        pa, pb = Path(td) / "a.json", Path(td) / "b.json"
        run_engine("parselmouth", files, pa)
        run_engine("praatfan", files, pb)
        a, b = json.loads(pa.read_text()), json.loads(pb.read_text())
    sys.exit(0 if compare(a, b) else 1)


if __name__ == "__main__":
    main()
