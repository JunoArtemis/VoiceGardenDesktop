// Stamped at build time by vite.config.ts.
export const APP_VERSION = __APP_VERSION__;
export const BUILD_COMMIT = __BUILD_COMMIT__;
export const BUILD_DATE = __BUILD_DATE__;

export function buildDateLabel(): string {
  const d = new Date(BUILD_DATE);
  return isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** One line for bug reports, e.g. "Voice Garden v0.8.3 (a1b2c3d, Nov 14, 2026)". */
export function versionLine(): string {
  const date = buildDateLabel();
  return `Voice Garden v${APP_VERSION} (${BUILD_COMMIT}${date ? `, ${date}` : ""})`;
}
