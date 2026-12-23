// Audio decoding for the phone: the browser's own decoder stands in for the
// desktop's ffmpeg (analyze.to_wav_mono / prepare_wav): any format the WebView can
// play → mono, 44.1 kHz, 16-bit (ffmpeg's WAV), as samples for the engine.

export const ANALYSIS_RATE = 44100;

export class DecodeError extends Error {}

/** Decode to mono 44.1 kHz samples (−1…1, quantized to 16 bits like ffmpeg's WAV). */
export async function decodeMono(
  blob: Blob,
  name: string,
  opts: { start?: number | null; end?: number | null; exactDuration?: number | null } = {},
): Promise<Float64Array> {
  let buf: AudioBuffer;
  try {
    // an OfflineAudioContext decodes straight to its own rate (the browser resamples)
    const ctx = new OfflineAudioContext(1, 1, ANALYSIS_RATE);
    buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch (e) {
    throw new DecodeError(`Couldn't decode ${name} as audio (${e instanceof Error ? e.message : e})`);
  }
  const n = buf.length;
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  let a = 0;
  let b = n;
  if (opts.start) a = Math.min(n, Math.max(0, Math.round(opts.start * ANALYSIS_RATE)));
  if (opts.end != null) b = Math.min(n, a + Math.round(Math.max(0.05, opts.end - (opts.start || 0)) * ANALYSIS_RATE));
  let len = b - a;
  if (opts.exactDuration != null) len = Math.round(opts.exactDuration * ANALYSIS_RATE);
  const out = new Float64Array(len); // padded with silence past the end, like ffmpeg's apad
  const k = 1 / chans.length;
  for (let i = 0; i < len && a + i < b; i++) {
    let s = 0;
    for (const ch of chans) s += ch[a + i];
    // ffmpeg's float → s16 conversion, then back the way the WAV reader does
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s * k * 32768))) / 32768;
  }
  return out;
}

/** 16-bit mono PCM WAV (what the desktop stores for Mimic clips and attempts). */
export function encodeWav(samples: Float64Array, rate = ANALYSIS_RATE): Blob {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), true);
  return new Blob([buf], { type: "audio/wav" });
}

/** SHA-1 of a blob, hex (the desktop's content fingerprint for de-duplication). */
export async function sha1(blob: Blob): Promise<string> {
  const d = await crypto.subtle.digest("SHA-1", await blob.arrayBuffer());
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
