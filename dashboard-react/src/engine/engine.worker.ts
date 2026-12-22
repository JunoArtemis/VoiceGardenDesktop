// Runs the voice engine (engine/, Rust → WebAssembly) off the main thread.
import init, { analyzeTake, engineVersion, liveFrame, registerFromFrames, resample } from "./pkg/vg_engine.js";
import wasmUrl from "./pkg/vg_engine_bg.wasm?url";

export type EngineRequest =
  | { id: number; op: "version" }
  | { id: number; op: "take"; samples: Float64Array; sampleRate: number; floor: number }
  | { id: number; op: "live"; samples: Float64Array; sampleRate: number; ceiling: number; stepS: number; refDb: number | null }
  | { id: number; op: "register"; times: Float64Array; hz: Float64Array; spans: Float64Array; floor: number }
  | { id: number; op: "resample"; samples: Float64Array; sampleRate: number; newRate: number };

const ready = init({ module_or_path: wasmUrl });

self.onmessage = async (e: MessageEvent<EngineRequest>) => {
  const m = e.data;
  try {
    await ready;
    let result: unknown;
    switch (m.op) {
      case "version":
        result = engineVersion();
        break;
      case "take":
        result = JSON.parse(analyzeTake(m.samples, m.sampleRate, m.floor));
        break;
      case "live":
        result = JSON.parse(liveFrame(m.samples, m.sampleRate, m.ceiling, m.stepS, m.refDb ?? -9999));
        break;
      case "register":
        result = JSON.parse(registerFromFrames(m.times, m.hz, m.spans, m.floor));
        break;
      case "resample": {
        const out = resample(m.samples, m.sampleRate, m.newRate);
        (self as unknown as Worker).postMessage({ id: m.id, ok: true, result: out }, [out.buffer]);
        return;
      }
    }
    (self as unknown as Worker).postMessage({ id: m.id, ok: true, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: m.id, ok: false, error: String(err) });
  }
};
