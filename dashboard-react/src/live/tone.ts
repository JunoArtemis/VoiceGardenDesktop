// A soft reference tone for pitch floating (PIPM): hold a note, glide slowly
// toward a target, or step a note at a time. Hummed timbre (filtered triangle),
// continuous or as a short reminder every few seconds.

const NOTES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];

/** "E3", "G♯3"… for the nearest equal-tempered note. */
export function noteName(hz: number): string {
  if (!(hz > 0)) return "—";
  const m = Math.round(69 + 12 * Math.log2(hz / 440));
  return `${NOTES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}
/** Snap to the nearest note. */
export const snapHz = (hz: number) => 440 * 2 ** (Math.round(12 * Math.log2(hz / 440)) / 12);
export const stepHz = (hz: number, semis: number) => hz * 2 ** (semis / 12);
export const semisBetween = (a: number, b: number) => 12 * Math.log2(b / a);

export class ToneGen {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private env: GainNode | null = null;
  private master: GainNode | null = null;
  private pulseTimer = 0;

  get playing(): boolean {
    return !!this.ctx;
  }

  start(hz: number, volume: number, pulseEvery: number | null): void {
    this.stop();
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();
    const master = ctx.createGain();
    osc.type = "triangle";
    lp.type = "lowpass";
    lp.frequency.value = 1200;
    osc.frequency.value = hz;
    env.gain.value = 0;
    master.gain.value = volume;
    osc.connect(lp).connect(env).connect(master).connect(ctx.destination);
    osc.start();
    this.ctx = ctx;
    this.osc = osc;
    this.env = env;
    this.master = master;
    this.setPulse(pulseEvery);
  }

  /** Continuous (null) or a ~1.5 s reminder every `every` seconds. */
  setPulse(every: number | null): void {
    window.clearInterval(this.pulseTimer);
    const ctx = this.ctx;
    const env = this.env;
    if (!ctx || !env) return;
    const t = ctx.currentTime;
    env.gain.cancelScheduledValues(t);
    if (every == null) {
      env.gain.setTargetAtTime(1, t, 0.08);
      return;
    }
    const blip = () => {
      const n = ctx.currentTime;
      env.gain.cancelScheduledValues(n);
      env.gain.setTargetAtTime(1, n, 0.08);
      env.gain.setTargetAtTime(0, n + 1.3, 0.15);
    };
    env.gain.setTargetAtTime(0, t, 0.05);
    blip();
    this.pulseTimer = window.setInterval(blip, every * 1000);
  }

  setVolume(v: number): void {
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** Move to a pitch: a quick glide for steps, or a long glide for a ramp. */
  glideTo(hz: number, seconds = 0.08): void {
    if (!this.ctx || !this.osc) return;
    const f = this.osc.frequency;
    const t = this.ctx.currentTime;
    f.cancelScheduledValues(t);
    f.setValueAtTime(f.value, t);
    f.exponentialRampToValueAtTime(hz, t + Math.max(0.02, seconds));
  }

  stop(): void {
    window.clearInterval(this.pulseTimer);
    const ctx = this.ctx;
    if (ctx && this.env) {
      this.env.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
      window.setTimeout(() => ctx.close().catch(() => {}), 200);
    }
    this.ctx = null;
    this.osc = null;
    this.env = null;
    this.master = null;
  }
}
