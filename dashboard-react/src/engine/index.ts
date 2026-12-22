// The on-device voice engine: the same analysis as the desktop's analyze.py, compiled
// from Rust (engine/) to WebAssembly and run in a Web Worker. Every number matches the
// desktop exactly (scripts/engine_parity.py --wasm). Not wired into the screens yet:
// it is the base for the phone version's local back end.
import type { EndingKind } from "../types";
import type { EngineRequest } from "./engine.worker";

/** What analyze.py stores for one take. */
export interface TakeAnalysis {
  metrics: Record<string, unknown>;
  register: Record<string, unknown> & { v: number; ending_kinds: Record<EndingKind, number> };
  detail: {
    frames: { t: number[]; hz: (number | null)[] };
    phrases: Record<string, unknown>[];
    summary: Record<string, unknown>;
    duration_s: number;
    register_floor_hz: number;
  };
}

/** One Live tab frame (same shape as POST /api/live/analyze). */
export interface LiveFrame {
  dur: number;
  frames: { dt: number; f0: number | null; db: number }[];
  f0: number | null;
  f1: number | null;
  f2: number | null;
  f3: number | null;
  h1a3c: number | null;
  db: number | null;
  voiced: boolean;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Req = EngineRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function call<T>(req: Req, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error));
    };
  }
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ id, ...req }, transfer);
  });
}

export const engineVersion = () => call<string>({ op: "version" });

/** Full take analysis. `samples`: mono, −1…1, at `sampleRate` (the desktop uses 44.1 kHz). */
export const analyzeTake = (samples: Float64Array, sampleRate: number, floor: number) =>
  call<TakeAnalysis>({ op: "take", samples, sampleRate, floor });

/** One Live frame from the newest ~0.6 s of mic audio (16 kHz like the desktop). */
export const liveFrame = (samples: Float64Array, sampleRate: number, refDb: number | null, ceiling = 5500, stepS = 0.12) =>
  call<LiveFrame>({ op: "live", samples, sampleRate, ceiling, stepS, refDb });

/** Register numbers for a new floor from stored frames (no audio needed). */
export async function registerFromFrames(t: number[], hz: (number | null)[], spans: [number, number][], floor: number) {
  const r = await call<[Record<string, unknown>[], TakeAnalysis["register"]]>({
    op: "register",
    times: Float64Array.from(t),
    hz: Float64Array.from(hz, (h) => (h == null ? NaN : h)),
    spans: Float64Array.from(spans.flat()),
    floor,
  });
  return { phrases: r[0], headline: r[1] };
}

/** Praat's resampling (e.g. 48 kHz mic audio → 16 kHz for Live). */
export const resample = (samples: Float64Array, sampleRate: number, newRate: number) =>
  call<Float64Array>({ op: "resample", samples, sampleRate, newRate });
