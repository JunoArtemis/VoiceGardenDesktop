import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { MonitorBackground } from "./monitor/MonitorBackground";

// the desktop app's hidden everyday-monitor window loads the same page at #/monitor-bg
const monitor = window.location.hash === "#/monitor-bg";

createRoot(document.getElementById("root")!).render(
  monitor ? (
    <MonitorBackground />
  ) : (
    <StrictMode>
      <App />
    </StrictMode>
  ),
);
