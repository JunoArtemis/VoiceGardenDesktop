// Live audio for the Conversation tab: one mic stream for the whole session,
// a level meter with an adaptive noise floor (for "end my turn when I go
// quiet"), and a lightweight live pitch tracker for Practice mode.

import { openMic } from "../mic";

export interface LiveFrame {
  /** 0–1 meter level */
  level: number;
  /** is the voice above the noise floor right now */
  speaking: boolean;
  /** smoothed pitch in Hz, or null when unvoiced */
  hz: number | null;
}

/** Normalised autocorrelation pitch (70–500 Hz); null when not clearly voiced. */
export function detectPitch(input: Float32Array, sampleRate: number): number | null {
  // decimate high sample rates by 2 (pairs averaged) — plenty for speech pitch, 4× cheaper
  let buf = input;
  let sr = sampleRate;
  if (sr > 30000) {
    buf = new Float32Array(input.length >> 1);
    for (let i = 0; i < buf.length; i++) buf[i] = 0.5 * (input[2 * i] + input[2 * i + 1]);
    sr /= 2;
  }
  const n = buf.length;
  let rms = 0;
  for (let i = 0; i < n; i++) rms += buf[i] * buf[i];
  rms = Math.sqrt(rms / n);
  if (rms < 0.01) return null;
  const minLag = Math.floor(sr / 500);
  const maxLag = Math.min(Math.floor(sr / 70), n - 1);
  let best = -1;
  let bestLag = 0;
  // energy of the window for normalisation
  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i + lag < n; i += 2) {
      const a = buf[i];
      const b = buf[i + lag];
      num += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const r = num / Math.sqrt(e1 * e2 + 1e-12);
    if (r > best) {
      best = r;
      bestLag = lag;
    }
  }
  if (best < 0.8 || !bestLag) return null;
  // prefer the shortest lag that is nearly as good (avoids octave-down errors)
  for (let div = 4; div >= 2; div--) {
    const lag = Math.round(bestLag / div);
    if (lag < minLag) continue;
    let num = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i + lag < n; i += 2) {
      num += buf[i] * buf[i + lag];
      e1 += buf[i] * buf[i];
      e2 += buf[i + lag] * buf[i + lag];
    }
    if (num / Math.sqrt(e1 * e2 + 1e-12) > best * 0.92) return sr / lag;
  }
  return sr / bestLag;
}

export class LiveMic {
  stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private an: AnalyserNode | null = null;
  private buf = new Float32Array(2048);
  private raf = 0;
  private noise = 0.02;
  private pitches: number[] = [];
  private frame = 0;
  onFrame: ((f: LiveFrame) => void) | null = null;
  wantPitch = false;

  async open(): Promise<void> {
    this.stream = await openMic();
    this.ctx = new AudioContext();
    this.an = this.ctx.createAnalyser();
    this.an.fftSize = 2048;
    this.ctx.createMediaStreamSource(this.stream).connect(this.an);
    this.buf = new Float32Array(this.an.fftSize);
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      if (!this.an || !this.ctx) return;
      this.an.getFloatTimeDomainData(this.buf);
      let s = 0;
      for (const v of this.buf) s += v * v;
      const level = Math.min(1, Math.sqrt(s / this.buf.length) * 6);
      // lower-envelope noise tracker: drops fast, rises slowly
      this.noise = level < this.noise ? level : this.noise + (level - this.noise) * 0.0015;
      const speaking = level > Math.max(0.035, this.noise * 3);
      let hz: number | null = null;
      if (this.wantPitch && speaking && this.frame++ % 2 === 0) {
        const p = detectPitch(this.buf, this.ctx.sampleRate);
        if (p) {
          this.pitches.push(p);
          if (this.pitches.length > 5) this.pitches.shift();
        } else this.pitches = [];
      } else if (!speaking) this.pitches = [];
      if (this.pitches.length >= 3) hz = [...this.pitches].sort((a, b) => a - b)[this.pitches.length >> 1];
      this.onFrame?.({ level, speaking, hz });
    };
    tick();
  }

  close(): void {
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.an = null;
    this.onFrame = null;
  }
}

// ------------------------------------------------------------ speech output
export function ttsAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function listVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!ttsAvailable()) return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

/** Speak `text`; resolves when finished (or after a reading-time fallback if speech is unavailable). */
export function speak(text: string, opts: { voice?: string; rate?: number; muted?: boolean } = {}): Promise<void> {
  const fallback = Math.min(8000, 900 + text.length * 55);
  if (!ttsAvailable() || opts.muted) return new Promise((r) => setTimeout(r, opts.muted ? fallback : 0));
  return new Promise((resolve) => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = speechSynthesis.getVoices().find((x) => x.voiceURI === opts.voice);
    if (v) u.voice = v;
    u.rate = opts.rate ?? 1;
    let finished = false;
    const end = () => {
      if (!finished) {
        finished = true;
        resolve();
      }
    };
    u.onend = end;
    u.onerror = end;
    // some engines never fire onend: don't hang the session
    setTimeout(end, 4000 + text.length * 120);
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking(): void {
  if (ttsAvailable()) speechSynthesis.cancel();
}
