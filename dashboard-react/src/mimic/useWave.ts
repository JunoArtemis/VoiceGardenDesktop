import { useEffect, useState, type RefObject } from "react";
import WaveSurfer, { type WaveSurferOptions } from "wavesurfer.js";

// Pastel waveform styles shared by the Mimic screens.
export const SAMPLE_WAVE = {
  waveColor: "#bfa9e6",
  progressColor: "#8f74cf",
  cursorColor: "#b06a96",
} as const;
export const YOU_WAVE = {
  waveColor: "#ffc2da",
  progressColor: "#ff7fb2",
  cursorColor: "#b06a96",
} as const;

/** A plain wavesurfer instance bound to `container`, recreated when `url`
 *  changes. Options are read once per url. */
export function useWave(
  container: RefObject<HTMLElement>,
  url: string | null,
  opts: Omit<WaveSurferOptions, "container" | "url">,
): { ws: WaveSurfer | null; ready: boolean; error: string | null; duration: number } {
  const [ws, setWs] = useState<WaveSurfer | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!container.current || !url) return;
    const w = WaveSurfer.create({
      height: 64,
      normalize: true,
      cursorWidth: 2,
      barWidth: 2.5,
      barGap: 1.6,
      barRadius: 3,
      ...opts,
      container: container.current,
      url,
    });
    setWs(w);
    setReady(false);
    setError(null);
    w.on("ready", () => {
      setDuration(w.getDuration());
      setReady(true);
    });
    w.on("error", (e) => setError(String(e)));
    return () => {
      w.destroy();
      setWs(null);
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, container]);

  return { ws, ready, error, duration };
}

export const secs = (s: number) => {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, "0")}`;
};
