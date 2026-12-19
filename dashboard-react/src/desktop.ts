// The few desktop-only features (desktop/preload.js). Absent in the plain web view.

export interface MonitorDay {
  date: string;
  /** seconds of voice heard today */
  speak_s: number;
  median_hz: number | null;
  /** % of voiced time at or above your floor */
  above_pct: number | null;
  f2: number | null;
  weight: number | null;
  /** minutes the monitor was listening today */
  on_min: number;
  nudges: number;
  /** pitch right now (last few seconds), for the tray */
  now_hz?: number | null;
}

export interface MonitorInfo {
  enabled: boolean;
  openAtLogin: boolean;
  state: MonitorDay | null;
}

export interface DesktopBridge {
  pickFolder: (opts?: { title?: string; defaultPath?: string }) => Promise<string | null>;
  monitor?: {
    get: () => Promise<MonitorInfo>;
    setEnabled: (on: boolean) => Promise<MonitorInfo>;
    setOpenAtLogin: (on: boolean) => Promise<MonitorInfo>;
    /** background window → main: today's numbers so far */
    report: (s: MonitorDay) => void;
    onChange: (fn: (m: MonitorInfo) => void) => () => void;
  };
  notify?: (title: string, body: string, tab?: string) => void;
}

declare global {
  interface Window {
    voiceGardenDesktop?: DesktopBridge;
  }
}

export const desktop = (): DesktopBridge | undefined => window.voiceGardenDesktop;
