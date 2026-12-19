// Live tab audio engine: one mic stream, three things done with it.
//
// 1. The newest ~0.6 s, resampled to 16 kHz, is posted to the local server a
//    few times a second (/api/live/analyze); the server answers with the SAME
//    Praat measures a stored take gets (pitch, vowel-gated F1–F3, corrected
//    H1*–A3* weight, intensity) for the newest moment.
// 2. A 5 ms loudness envelope at the native rate (for onset softness).
// 3. A small FFT per block to spot /s/-like frication and its brightness.
//
// Everything stays on this computer; nothing is stored unless a drill attempt
// is recorded and saved.

import * as api from "../api";
import { openMic, pickMime } from "../mic";

export interface LivePoint {
  t: number; // seconds on the engine's audio clock
  f0: number | null;
  db: number | null;
}
export interface LiveSnap {
  t: number;
  f0: number | null;
  f1: number | null;
  f2: number | null;
  f3: number | null;
  h1a3c: number | null;
  db: number | null;
  voiced: boolean;
}
export interface EnvPoint {
  t: number;
  rms: number;
}
export interface SibReading {
  t: number;
  khz: number;
}

const OUT_SR = 16000;
const WINDOW_S = 0.6;
const KEEP_S = 45;
const SEND_EVERY_MS = 90;

const WORKLET = `
class VgTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(1024); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("vg-tap", VgTap);
`;

// ------------------------------------------------------------------ helpers ---
/** In-place radix-2 FFT (re/im arrays of power-of-two length). */
export function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Windowed-sinc low-pass taps (cutoff as a fraction of the sample rate). */
function lowpass(cutoff: number, taps = 63): Float32Array {
  const h = new Float32Array(taps);
  const m = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};

// ------------------------------------------------------------------- engine ---
export class LiveEngine {
  stream: MediaStream | null = null;
  ctx: AudioContext | null = null;
  sr = 48000;
  points: LivePoint[] = [];
  snaps: LiveSnap[] = [];
  env: EnvPoint[] = [];
  sib: SibReading[] = [];
  level = 0; // 0–1 meter
  noise = 0.01;
  error: string | null = null;
  /** newest moment the server has described (seconds, engine clock) */
  latestT = 0;
  private node: AudioWorkletNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private samplesIn = 0;
  private taps = lowpass(7000 / 48000);
  private hist = new Float32Array(0); // last taps-1 raw samples (filter state)
  private filtered: number[] = []; // filtered samples not yet resampled
  private filtStart = 0; // native-sample index of filtered[0]
  private nextOut = 0; // next output sample position, in native samples
  private out = new Float32Array(Math.round(OUT_SR * 2)); // 16 kHz ring
  private outLen = 0;
  private outTotal = 0;
  private timer = 0;
  private inflight = false;
  private lastSentT = 0;
  private envAcc = 0;
  private envN = 0;
  private hop = 240;
  private rec: MediaRecorder | null = null;
  private recChunks: Blob[] = [];
  private listeners = new Set<() => void>();
  private fails = 0;
  private everyMs: number;
  private quietDb: number | null;
  /** windows skipped as silence (monitor mode) */
  skipped = 0;

  /** everyMs: how often to analyze (the window is 0.6 s, so ≤600 covers everything).
   *  quietDb: skip windows quieter than this (dBFS), so a silent room costs nothing. */
  constructor(opts: { everyMs?: number; quietDb?: number } = {}) {
    this.everyMs = opts.everyMs ?? SEND_EVERY_MS;
    this.quietDb = opts.quietDb ?? null;
  }

  get now(): number {
    return this.samplesIn / this.sr;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async open(): Promise<void> {
    this.stream = await openMic();
    this.ctx = new AudioContext();
    this.sr = this.ctx.sampleRate;
    this.taps = lowpass(Math.min(7000, OUT_SR * 0.45) / this.sr);
    this.hist = new Float32Array(this.taps.length - 1);
    this.hop = Math.round(this.sr * 0.005);
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    try {
      await this.ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "vg-tap");
    this.node.port.onmessage = (e) => this.onBlock(e.data as Float32Array);
    this.src.connect(this.node);
    // keep the graph pulled without making any sound
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);
    this.timer = window.setInterval(() => this.send(), this.everyMs);
  }

  close(): void {
    window.clearInterval(this.timer);
    try {
      this.rec?.stop();
    } catch {
      /* already stopped */
    }
    this.node?.disconnect();
    this.src?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.stream = null;
    this.ctx = null;
    this.listeners.clear();
  }

  // ------------------------------------------------------------- recording ---
  startRecording(): void {
    if (!this.stream) return;
    const mime = pickMime();
    this.recChunks = [];
    this.rec = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.rec.ondataavailable = (e) => e.data.size && this.recChunks.push(e.data);
    this.rec.start();
  }

  stopRecording(): Promise<Blob | null> {
    const rec = this.rec;
    this.rec = null;
    if (!rec || rec.state === "inactive") return Promise.resolve(null);
    return new Promise((resolve) => {
      rec.onstop = () => resolve(new Blob(this.recChunks, { type: rec.mimeType || "audio/webm" }));
      rec.stop();
    });
  }

  // ----------------------------------------------------------------- input ---
  private onBlock(x: Float32Array): void {
    const t0 = this.samplesIn / this.sr;
    this.samplesIn += x.length;
    // level + adaptive noise floor (drops fast, rises slowly)
    let s = 0;
    for (let i = 0; i < x.length; i++) s += x[i] * x[i];
    const rms = Math.sqrt(s / x.length);
    this.level = Math.min(1, rms * 6);
    this.noise = rms < this.noise ? rms : this.noise + (rms - this.noise) * 0.002;
    // 5 ms loudness envelope
    for (let i = 0; i < x.length; i++) {
      this.envAcc += x[i] * x[i];
      if (++this.envN === this.hop) {
        const t = t0 + (i + 1) / this.sr;
        this.env.push({ t, rms: Math.sqrt(this.envAcc / this.hop) });
        this.envAcc = 0;
        this.envN = 0;
      }
    }
    this.detectSibilant(x, t0 + x.length / this.sr / 2, rms);
    this.resample(x);
    this.trim();
  }

  private detectSibilant(x: Float32Array, t: number, rms: number): void {
    if (this.sr < 32000 || rms < Math.max(0.004, this.noise * 3)) return;
    let zc = 0;
    for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 !== x[i] < 0) zc++;
    if (zc / x.length < 0.25) return; // voiced/vowel-like blocks cross zero far less often
    const n = x.length;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
    fft(re, im);
    const binHz = this.sr / n;
    let low = 0;
    let high = 0;
    let num = 0;
    const top = Math.min(11000, this.sr / 2 - 200);
    for (let k = 1; k < n / 2; k++) {
      const f = k * binHz;
      const p = re[k] * re[k] + im[k] * im[k];
      if (f < 1000) low += p;
      else if (f >= 2500 && f <= top) {
        high += p;
        num += p * f;
      }
    }
    if (high < 6 * low || high <= 0) return; // /s/ and /ʃ/ put almost all energy up high
    this.sib.push({ t, khz: num / high / 1000 });
  }

  private resample(x: Float32Array): void {
    const taps = this.taps;
    const m = taps.length - 1;
    const buf = new Float32Array(m + x.length);
    buf.set(this.hist, 0);
    buf.set(x, m);
    for (let i = 0; i < x.length; i++) {
      let acc = 0;
      for (let k = 0; k <= m; k++) acc += taps[k] * buf[i + m - k];
      this.filtered.push(acc);
    }
    this.hist = buf.slice(buf.length - m);
    const step = this.sr / OUT_SR;
    const end = this.filtStart + this.filtered.length - 1;
    while (this.nextOut < end) {
      const p = this.nextOut - this.filtStart;
      const i = Math.floor(p);
      const f = p - i;
      const v = this.filtered[i] * (1 - f) + this.filtered[i + 1] * f;
      if (this.outLen === this.out.length) {
        this.out.copyWithin(0, this.out.length >> 1);
        this.outLen = this.out.length - (this.out.length >> 1);
      }
      this.out[this.outLen++] = v;
      this.outTotal++;
      this.nextOut += step;
    }
    const drop = Math.max(0, Math.floor(this.nextOut - this.filtStart) - 1);
    if (drop > 0) {
      this.filtered.splice(0, drop);
      this.filtStart += drop;
    }
  }

  private trim(): void {
    const cut = this.now - KEEP_S;
    const shift = <T extends { t: number }>(a: T[]) => {
      let i = 0;
      while (i < a.length && a[i].t < cut) i++;
      if (i) a.splice(0, i);
    };
    shift(this.points);
    shift(this.snaps);
    shift(this.env);
    shift(this.sib);
  }

  // ------------------------------------------------------------- analysis ---
  private async send(): Promise<void> {
    if (this.inflight || this.outLen < OUT_SR * 0.15) return;
    const n = Math.min(this.outLen, Math.round(OUT_SR * WINDOW_S));
    const win = this.out.subarray(this.outLen - n, this.outLen);
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(win[i] * 32767)));
    const endT = this.outTotal / OUT_SR;
    const step = Math.min(0.6, Math.max(0.03, endT - this.lastSentT));
    if (this.quietDb != null) {
      let ss = 0;
      for (let i = 0; i < n; i++) ss += win[i] * win[i];
      const dbfs = 10 * Math.log10(ss / n + 1e-12);
      if (dbfs < this.quietDb) {
        this.lastSentT = endT;
        this.latestT = Math.max(this.latestT, endT);
        this.skipped++;
        this.snaps.push({ t: endT, f0: null, f1: null, f2: null, f3: null, h1a3c: null, db: null, voiced: false });
        this.trim();
        this.listeners.forEach((fn) => fn());
        return;
      }
    }
    this.inflight = true;
    try {
      let ref: number | null = null;
      for (const sn of this.snaps) if (sn.db != null && sn.t > endT - 30) ref = ref == null ? sn.db : Math.max(ref, sn.db);
      const r = await api.liveAnalyze(pcm, OUT_SR, step, ref);
      this.fails = 0;
      this.error = null;
      this.lastSentT = endT;
      for (const f of r.frames) {
        const t = endT + f.dt;
        if (t > this.latestT) this.points.push({ t, f0: f.f0, db: f.db });
      }
      this.latestT = Math.max(this.latestT, endT);
      this.snaps.push({ t: endT, f0: r.f0, f1: r.f1, f2: r.f2, f3: r.f3, h1a3c: r.h1a3c, db: r.db, voiced: r.voiced });
      this.listeners.forEach((fn) => fn());
    } catch (e) {
      if (++this.fails >= 5) this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.inflight = false;
    }
  }

  // ------------------------------------------------------------- readings ---
  /** Trimmed mean (middle 60%) over the last `secs` of voiced snapshots: steadier than
   *  the median for slow meters like weight. */
  steady(field: "f2" | "h1a3c", secs: number, minN = 3): number | null {
    const cut = this.latestT - secs;
    const xs: number[] = [];
    for (let i = this.snaps.length - 1; i >= 0 && this.snaps[i].t >= cut; i--) {
      const v = this.snaps[i][field];
      if (v != null && this.snaps[i].voiced) xs.push(v);
    }
    if (xs.length < minN) return null;
    xs.sort((a, b) => a - b);
    const lo = Math.floor(xs.length * 0.2);
    const mid = xs.slice(lo, Math.max(lo + 1, xs.length - lo));
    return mid.reduce((a, b) => a + b, 0) / mid.length;
  }

  /** Median of a snapshot field over the last `secs` (voiced snapshots only). */
  recent(field: "f0" | "f1" | "f2" | "f3" | "h1a3c" | "db", secs: number, minN = 1): number | null {
    const cut = this.latestT - secs;
    const xs: number[] = [];
    for (let i = this.snaps.length - 1; i >= 0 && this.snaps[i].t >= cut; i--) {
      const v = this.snaps[i][field];
      if (v != null && (field === "db" || this.snaps[i].voiced)) xs.push(v);
    }
    return xs.length >= minN ? median(xs) : null;
  }
}
