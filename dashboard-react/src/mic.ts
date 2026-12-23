import { mediaUrl } from "./media";
// Shared microphone helpers (New take dialog + Mimic game).

export const AUDIO_ACCEPT =
  "audio/*,video/mp4,video/quicktime,.m4a,.mp3,.wav,.flac,.ogg,.oga,.opus,.webm,.aac,.aiff,.aif,.caf,.wma,.mp4,.mov,.3gp,.amr";

export function pickMime(): string {
  const prefs = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const m of prefs) if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  return "";
}

export const extFor = (mime: string) => (mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm");

/** Open the mic with the browser's voice processing OFF — noise suppression and
 *  auto gain reshape the spectrum and would skew resonance / weight numbers. */
export function openMic(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
}

export function micErrorText(e: unknown): string {
  return e instanceof DOMException && e.name === "NotAllowedError"
    ? /Windows/.test(navigator.userAgent)
      ? "Microphone access was blocked. In Windows Settings → Privacy & security → Microphone, turn on microphone access and “Let desktop apps access your microphone”, then try again."
      : "Microphone access was blocked. Allow it in System Settings → Privacy & Security → Microphone, then try again."
    : `Couldn't start the microphone (${String(e)})`;
}

/** Live input level (0–1) for a meter. Returns a stop function. */
export function watchLevel(stream: MediaStream, onLevel: (v: number) => void): () => void {
  const ctx = new AudioContext();
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  let raf = 0;
  const tick = () => {
    an.getFloatTimeDomainData(buf);
    let s = 0;
    for (const v of buf) s += v * v;
    onLevel(Math.min(1, Math.sqrt(s / buf.length) * 6));
    raf = requestAnimationFrame(tick);
  };
  tick();
  return () => {
    cancelAnimationFrame(raf);
    ctx.close().catch(() => {});
  };
}

/** A short soft beep for count-ins (WebAudio, no files). */
export function beep(freq = 880, ms = 120, vol = 0.18) {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(vol, ctx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + ms / 1000);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + ms / 1000 + 0.02);
    o.onended = () => ctx.close().catch(() => {});
  } catch {
    /* no audio output — silent count-in */
  }
}

/** A stored file's playable URL (desktop server, or a blob: URL on the phone). */
export const audioUrl = (path: string) => mediaUrl(path);
