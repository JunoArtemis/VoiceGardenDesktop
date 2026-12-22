/* tslint:disable */
/* eslint-disable */

/**
 * Full take analysis → JSON string {metrics, register, detail}.
 */
export function analyzeTake(samples: Float64Array | number[], sample_rate: number, floor: number): string;

export function engineVersion(): string;

/**
 * One Live frame from the newest ~0.6 s of mic audio → JSON string.
 * `ref_db` < -1000 means "none".
 */
export function liveFrame(samples: Float64Array | number[], sample_rate: number, ceiling: number, step_s: number, ref_db: number): string;

/**
 * Register numbers from stored frames (a new floor needs no audio).
 * `frames_hz`: NaN = unvoiced. `spans`: flat [start, end, start, end, …].
 * Returns JSON [phrases, headline].
 */
export function registerFromFrames(times: Float64Array | number[], frames_hz: Float64Array | number[], spans: Float64Array | number[], floor: number): string;

/**
 * Praat's FFT-based resampling (what the desktop does before Live analysis).
 */
export function resample(samples: Float64Array | number[], sample_rate: number, new_rate: number): Float64Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly analyzeTake: (a: number, b: number, c: number, d: number) => [number, number];
    readonly engineVersion: () => [number, number];
    readonly liveFrame: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly registerFromFrames: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly resample: (a: number, b: number, c: number, d: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
