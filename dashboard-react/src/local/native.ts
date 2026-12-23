// The few phone-only features, through Capacitor plugins. Loaded only inside the
// Android app (the desktop and the plain web build never import these).
//   • exports and backups go out through Android's share sheet (save to Files,
//     Drive, send to yourself…)
//   • the daily reminder is a local notification at the time set on the Today tab,
//     skipped on days the daily is already done

type Cap = { isNativePlatform?: () => boolean };
export const isNative = () => !!(window as unknown as { Capacitor?: Cap }).Capacitor?.isNativePlatform?.();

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
