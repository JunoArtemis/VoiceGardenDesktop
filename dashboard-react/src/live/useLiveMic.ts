import { useCallback, useEffect, useRef, useState } from "react";
import { micErrorText } from "../mic";
import { LiveEngine } from "./engine";

/** Owns one live-analysis mic for a view: start on demand, stop on unmount. */
export function useLiveMic() {
  const [engine, setEngine] = useState<LiveEngine | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const engRef = useRef<LiveEngine | null>(null);

  const start = useCallback(async (): Promise<LiveEngine | null> => {
    if (engRef.current) return engRef.current;
    setStarting(true);
    setErr(null);
    const e = new LiveEngine();
    try {
      await e.open();
      engRef.current = e;
      setEngine(e);
      return e;
    } catch (x) {
      e.close();
      setErr(micErrorText(x));
      return null;
    } finally {
      setStarting(false);
    }
  }, []);
  const stop = useCallback(() => {
    engRef.current?.close();
    engRef.current = null;
    setEngine(null);
  }, []);
  useEffect(() => stop, [stop]);
  // re-render once a second so a server that stopped answering shows up
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!engine) return;
    const t = window.setInterval(() => setTick((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, [engine]);
  return { engine, err, starting, start, stop };
}
