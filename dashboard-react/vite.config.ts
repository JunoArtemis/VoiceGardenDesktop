import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Build info stamped into every dashboard build: the app version (from the
// desktop shell's package.json), the git commit it was built from, and when.
// The footer shows it, and the desktop app's About box reads build-info.json.
function readVersion(): string {
  try {
    const pkg = fileURLToPath(new URL("../desktop/package.json", import.meta.url));
    return JSON.parse(readFileSync(pkg, "utf8")).version ?? "dev";
  } catch {
    return "dev";
  }
}
function readCommit(): string {
  // VG_COMMIT: when the build runs outside the repo's own git (e.g. a copy)
  if (process.env.VG_COMMIT) return process.env.VG_COMMIT;
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}
const BUILD = {
  version: readVersion(),
  commit: readCommit(),
  date: new Date().toISOString(),
};

function buildInfoFile(): Plugin {
  return {
    name: "build-info",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "build-info.json", source: JSON.stringify(BUILD, null, 2) });
    },
  };
}

// base: './' so the production build can also be opened from the filesystem.
// In `npm run dev`, /api is proxied to the local analysis server
// (`uv run server.py`, port 8765) so recording/uploading works with hot reload.
export default defineConfig({
  base: "./",
  plugins: [react(), buildInfoFile()],
  define: {
    __APP_VERSION__: JSON.stringify(BUILD.version),
    __BUILD_COMMIT__: JSON.stringify(BUILD.commit),
    __BUILD_DATE__: JSON.stringify(BUILD.date),
  },
  server: {
    proxy: { "/api": "http://127.0.0.1:8765" },
  },
});
