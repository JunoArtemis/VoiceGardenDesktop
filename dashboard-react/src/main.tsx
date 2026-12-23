import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { isLocalMode, installLocalServer } from "./local/install";
import { MonitorBackground } from "./monitor/MonitorBackground";

// the desktop app's hidden everyday-monitor window loads the same page at #/monitor-bg
const monitor = window.location.hash === "#/monitor-bg";

async function boot() {
  // the phone / standalone build answers the app's server calls on the device
  if (isLocalMode()) await installLocalServer();
  createRoot(document.getElementById("root")!).render(
    monitor ? (
      <MonitorBackground />
    ) : (
      <StrictMode>
        <App />
      </StrictMode>
    ),
  );
}
boot();
