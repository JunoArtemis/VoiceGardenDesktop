// Local mode: the app runs with no desktop server (the phone, or a plain web page).
// The app's own fetch() calls for /api/… and its data files are answered by the
// local server (server.ts) from on-device storage; everything else (the bundled
// app, reference voices) loads normally.

export function isLocalMode(): boolean {
  if (import.meta.env.VITE_LOCAL === "1") return true;
  const w = window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } };
  if (w.Capacitor?.isNativePlatform?.()) return true;
  try {
    if (new URLSearchParams(location.search).has("local")) localStorage.setItem("vg-local", "1");
    return localStorage.getItem("vg-local") === "1";
  } catch {
    return false;
  }
}

export async function installLocalServer(): Promise<void> {
  const { handle, startup } = await import("./server");
  const realFetch = window.fetch.bind(window);
  const basePath = new URL(import.meta.env.BASE_URL, location.href).pathname;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href, location.href);
    if (url.origin === location.origin && url.pathname.startsWith(basePath)) {
      const path = decodeURIComponent(url.pathname.slice(basePath.length));
      const req = input instanceof Request && !init ? input : new Request(url, init ?? (input instanceof Request ? input : undefined));
      const res = await handle(req, path, url);
      if (res) return res;
    }
    return realFetch(input, init);
  };
  startup().catch((e) => console.error("local startup", e));
  // inside the Android app: share sheet + reminders
  import("./native").then((n) => n.installNative()).catch((e) => console.error("native", e));
}
