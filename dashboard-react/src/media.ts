// Where a stored audio file can be played from. On the desktop that's the local
// server's URL; on the phone (local mode) files live in IndexedDB, so the local
// server hands out blob: URLs and registers them here as it serves each list.
const urls = new Map<string, string>();

export function mediaUrl(path: string): string {
  if (/^(blob:|https?:|data:)/.test(path)) return path;
  return urls.get(path) ?? `${import.meta.env.BASE_URL}${path}`;
}

export function setMediaUrl(path: string, url: string | null) {
  const old = urls.get(path);
  if (old && old !== url) URL.revokeObjectURL(old);
  if (url) urls.set(path, url);
  else urls.delete(path);
}

export const hasMediaUrl = (path: string) => urls.has(path);
