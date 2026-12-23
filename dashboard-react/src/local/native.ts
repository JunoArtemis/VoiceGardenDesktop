// The few phone-only features, through Capacitor plugins. Loaded only inside the
// Android app (the desktop and the plain web build never import these).
//   • exports and backups go out through Android's share sheet (save to Files,
//     Drive, send to yourself…)
//   • the daily reminder is a local notification at the time set on the Today tab,
//     skipped on days the daily is already done

import type { PoolEntry, PoolFs, PoolHost } from "./sync";

type Cap = { isNativePlatform?: () => boolean };
/** Inside the Android app (its bridge is there from the first line of the page,
 *  before Capacitor's own JavaScript has loaded). */
export const isNative = () => {
  const w = window as unknown as { Capacitor?: Cap; androidBridge?: unknown };
  return !!(w.androidBridge || w.Capacitor?.isNativePlatform?.());
};

const REMINDER_IDS = [101, 102, 103, 104, 105, 106, 107, 108];

function toBase64(buf: ArrayBuffer): string {
  const u = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function installNative(): Promise<void> {
  if (!isNative()) return;
  const [{ Filesystem, Directory }, { Share }, { LocalNotifications }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
    import("@capacitor/local-notifications"),
  ]);

  // api.saveDownload() hands files here instead of an <a download> the WebView can't do
  (window as unknown as { voiceGardenShare: (b: Blob, n: string) => Promise<boolean> }).voiceGardenShare = async (blob, name) => {
    const { uri } = await Filesystem.writeFile({ path: name, data: toBase64(await blob.arrayBuffer()), directory: Directory.Cache });
    await Share.share({ title: name, files: [uri], dialogTitle: "Save or send your Voice Garden file" });
    return true;
  };

  // tapping the reminder opens Today
  LocalNotifications.addListener("localNotificationActionPerformed", () => {
    location.hash = "#/today";
  }).catch(() => {});
}

/** (Re)schedule the next week of daily reminders. `time` "HH:MM" or "" for off;
 *  `doneToday` skips today's. Called when the time changes, after a daily, and at
 *  start-up, so a finished day never nags. */
export async function scheduleReminders(time: string, doneToday: boolean): Promise<void> {
  if (!isNative()) return;
  const { LocalNotifications } = await import("@capacitor/local-notifications");
  await LocalNotifications.cancel({ notifications: REMINDER_IDS.map((id) => ({ id })) }).catch(() => {});
  if (!/^\d\d:\d\d$/.test(time)) return;
  const perm = await LocalNotifications.checkPermissions();
  if (perm.display !== "granted" && (await LocalNotifications.requestPermissions()).display !== "granted") return;
  const [h, m] = time.split(":").map(Number);
  const now = new Date();
  const notifications = [];
  for (let d = 0; d < 8 && notifications.length < 7; d++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, h, m);
    if (at <= now || (d === 0 && doneToday)) continue;
    notifications.push({
      id: REMINDER_IDS[notifications.length],
      title: "Daily practice",
      body: "Your daily hasn't happened yet. About ten minutes, whenever you're ready.",
      schedule: { at, allowWhileIdle: true },
      smallIcon: "ic_stat_voice_garden",
    });
  }
  if (notifications.length) await LocalNotifications.schedule({ notifications });
}

// ------------------------------------------------------------ the sync folder ---
// The folder Syncthing-Fork shares, reached through Android's folder picker and
// PoolFolderPlugin.java. sync.ts sees it as a PoolFs.

interface PoolFolderPlugin {
  pick(): Promise<{ uri?: string; cancelled?: boolean }>;
  stat(o: { uri: string; path: string }): Promise<{ exists: boolean; dir?: boolean; size?: number }>;
  list(o: { uri: string; path: string }): Promise<{ entries: PoolEntry[] }>;
  read(o: { uri: string; path: string; offset?: number; length?: number }): Promise<{ data: string }>;
  write(o: { uri: string; path: string; data: string }): Promise<void>;
  append(o: { uri: string; path: string; data: string }): Promise<void>;
  mkdirs(o: { uri: string; path: string }): Promise<void>;
  remove(o: { uri: string; path: string }): Promise<void>;
  replace(o: { uri: string; from: string; to: string }): Promise<void>;
}
// (kept in a box: a Capacitor plugin proxy answers to `then`, so a promise
// resolving to the bare proxy would never settle)
let poolPlugin: Promise<{ p: PoolFolderPlugin }> | null = null;
const pool = () =>
  (poolPlugin ??= import("@capacitor/core").then(({ registerPlugin }) => ({ p: registerPlugin<PoolFolderPlugin>("PoolFolder") })));

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
const bytesB64 = (u: Uint8Array) => toBase64(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer);

/** Let the person pick the Syncthing folder (permission kept across restarts). */
export async function pickPoolFolder(): Promise<string | null> {
  const r = await (await pool()).p.pick();
  return r.uri ?? null;
}

/** "content://…/tree/primary%3ASync%2FVoice" → "Sync/Voice" (an SD card gets "SD card/…"). */
export function poolLabel(uri: string): string {
  const m = /\/tree\/([^/]+)/.exec(uri);
  if (!m) return uri;
  const id = decodeURIComponent(m[1]);
  const [vol, ...rest] = id.split(":");
  const path = rest.join(":");
  const where = vol === "primary" ? "" : "SD card";
  return [where, path].filter(Boolean).join("/") || "Phone storage";
}

export const androidPoolHost: PoolHost = {
  label: poolLabel,
  open(uri: string): PoolFs {
    return {
      async stat(path) {
        const r = await (await pool()).p.stat({ uri, path });
        return r.exists ? { dir: !!r.dir, size: Number(r.size ?? 0) } : null;
      },
      async list(path) {
        return (await (await pool()).p.list({ uri, path })).entries;
      },
      async read(path, offset, length) {
        return fromBase64((await (await pool()).p.read({ uri, path, offset, length })).data);
      },
      write: async (path, data) => (await pool()).p.write({ uri, path, data: bytesB64(data) }),
      append: async (path, data) => (await pool()).p.append({ uri, path, data: bytesB64(data) }),
      mkdirs: async (path) => (await pool()).p.mkdirs({ uri, path }),
      remove: async (path) => (await pool()).p.remove({ uri, path }),
      replace: async (from, to) => (await pool()).p.replace({ uri, from, to }),
    };
  },
};
