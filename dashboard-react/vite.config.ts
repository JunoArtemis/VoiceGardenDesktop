import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base: './' so the production build can also be opened from the filesystem.
// In `npm run dev`, /api is proxied to the local analysis server
// (`uv run server.py`, port 8765) so recording/uploading works with hot reload.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    proxy: { "/api": "http://127.0.0.1:8765" },
  },
});
