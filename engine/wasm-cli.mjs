// The browser build of the engine, run in Node for the parity check. Same interface
// as the native test CLI:  node wasm-cli.mjs take|live <file.wav> [floor]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initSync, analyzeTake, liveFrame, resample } from "../dashboard-react/src/engine/pkg/vg_engine.js";

initSync({ module: readFileSync(fileURLToPath(new URL("../dashboard-react/src/engine/pkg/vg_engine_bg.wasm", import.meta.url))) });

// PCM16 WAV (what ffmpeg writes for analysis) → samples / 32768, like the native decoder
function readWav(p) {
  const b = readFileSync(p);
  let off = 12, sr = 0, data = null;
  while (off < b.length) {
    const id = b.toString("ascii", off, off + 4), len = b.readUInt32LE(off + 4);
    if (id === "fmt ") sr = b.readUInt32LE(off + 12);
    if (id === "data") data = b.subarray(off + 8, off + 8 + len);
    off += 8 + len + (len % 2);
  }
  const x = new Float64Array(data.length / 2);
  for (let i = 0; i < x.length; i++) x[i] = data.readInt16LE(2 * i) / 32768;
  return { x, sr };
}

const [mode, file, floor = "165"] = process.argv.slice(2);
const { x, sr } = readWav(file);
if (mode === "take") {
  const t0 = performance.now();
  const out = JSON.parse(analyzeTake(x, sr, Number(floor)));
  out.secs = (performance.now() - t0) / 1000;
  console.log(JSON.stringify(out));
} else {
  const y = resample(x, sr, 16000);
  const live = [];
  let ref = -9999;
  const t0 = performance.now();
  for (let k = 0; 0.6 + k * 0.25 < y.length / 16000; k++) {
    const end = 0.6 + k * 0.25;
    const a = Math.trunc((end - 0.6) * 16000), b = Math.trunc(end * 16000);
    const seg = Float64Array.from(y.subarray(a, Math.min(b, y.length)), (v) => Math.max(-32768, Math.min(32767, Math.trunc(v * 32767))) / 32767);
    const r = JSON.parse(liveFrame(seg, 16000, 5500, 0.25, ref));
    if (r.db != null) ref = ref === -9999 ? r.db : Math.max(ref, r.db);
    live.push({ f0: r.f0, f1: r.f1, f2: r.f2, h1a3c: r.h1a3c, voiced: r.voiced });
  }
  console.log(JSON.stringify({ live, ms_live: (performance.now() - t0) / Math.max(1, live.length) }));
}
