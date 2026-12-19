// Voice Garden desktop shell (Electron).
//
// Starts the local analysis server (server.py — bundled as a standalone binary
// in the packaged app, or run with `uv` in development), waits for it, then
// shows the dashboard in a window. Everything stays on this computer.
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
  systemPreferences,
} = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const PREFERRED_PORT = 47615; // fixed when free, so the page origin stays stable

let server = null;
let mainWindow = null;
let baseUrl = null;
// User data lives OUTSIDE the app bundle, so replacing/updating the app never
// touches it. Backups sit next to it.
const dataDir = path.join(app.getPath("userData"), "data");
const backupsDir = path.join(app.getPath("userData"), "backups");
const logFile = path.join(app.getPath("userData"), "server.log");

if (!app.requestSingleInstanceLock()) {
  app.quit();
}
app.on("second-instance", () => showMain());

// launched at login by "Start at login": run the monitor in the tray, no window
function launchedHidden() {
  if (process.argv.includes("--hidden")) return true;
  try {
    return process.platform === "darwin" && !!app.getLoginItemSettings().wasOpenedAsHidden;
  } catch {
    return false;
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
}

async function pickPort() {
  if (await portFree(PREFERRED_PORT)) return PREFERRED_PORT;
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function healthy(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/health", timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

// GUI apps on macOS don't inherit your shell PATH — add the usual tool homes so
// `uv` (dev mode) and a Homebrew ffmpeg can be found.
function augmentedPath() {
  const home = os.homedir();
  const extra = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".homebrew", "bin"),
    path.join(home, ".local", "bin"),
    path.join(home, ".cargo", "bin"),
  ];
  if (process.platform === "win32") {
    // where the uv / Node installers put things on Windows (dev mode only)
    extra.push(path.join(home, ".local", "bin"), path.join(home, "AppData", "Local", "Programs", "uv"));
  }
  return [...extra, process.env.PATH || ""].join(path.delimiter);
}

function serverCommand(port) {
  const common = [
    "--port",
    String(port),
    "--data",
    dataDir,
    "--backups",
    backupsDir,
    "--app-version",
    app.getVersion(),
  ];
  if (app.isPackaged) {
    const exe = path.join(
      process.resourcesPath,
      "server",
      process.platform === "win32" ? "voice-garden-server.exe" : "voice-garden-server",
    );
    return {
      cmd: exe,
      args: [...common, "--static", path.join(process.resourcesPath, "web")],
      cwd: path.dirname(exe),
    };
  }
  // development: run the repo's server.py with uv against the built dashboard
  return {
    cmd: "uv",
    args: [
      "run",
      "--project",
      REPO,
      "python",
      path.join(REPO, "server.py"),
      ...common,
      "--static",
      path.join(REPO, "dashboard-react", "dist"),
    ],
    cwd: REPO,
  };
}

let serverStarting = null;
/** Start the analysis server once; later callers get the same URL. */
function ensureServer() {
  if (baseUrl) return Promise.resolve(baseUrl);
  if (!serverStarting)
    serverStarting = startServer().then(
      (url) => {
        baseUrl = url;
        return url;
      },
      (err) => {
        serverStarting = null;
        throw err;
      },
    );
  return serverStarting;
}

async function startServer() {
  fs.mkdirSync(dataDir, { recursive: true });
  const port = await pickPort();
  const { cmd, args, cwd } = serverCommand(port);
  const log = fs.createWriteStream(logFile, { flags: "w" });
  log.write(`$ ${cmd} ${args.join(" ")}\n`);
  server = spawn(cmd, args, {
    cwd,
    env: { ...process.env, PATH: augmentedPath(), PYTHONUNBUFFERED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true, // no console window flashing up on Windows
  });
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  let exited = null;
  server.on("exit", (code) => {
    exited = code;
    server = null;
  });
  server.on("error", (err) => {
    exited = -1;
    log.write(`\nspawn error: ${err.message}\n`);
  });

  const deadline = Date.now() + 90_000; // first launch can be slow (uv sync / AV scan)
  while (Date.now() < deadline) {
    if (exited !== null) break;
    if (await healthy(port)) return `http://127.0.0.1:${port}/`;
    await new Promise((r) => setTimeout(r, 400));
  }
  const tail = fs.existsSync(logFile)
    ? fs.readFileSync(logFile, "utf8").split("\n").slice(-15).join("\n")
    : "";
  throw new Error(
    `The analysis engine didn't start${exited !== null ? ` (exit code ${exited})` : ""}.\n\n${tail}`,
  );
}

function stopServer() {
  if (server && !server.killed) {
    server.kill();
    server = null;
  }
}

// Build info written by the dashboard build (vite.config.ts): version, the git
// commit it was built from, and the build date.
function readBuildInfo() {
  const file = app.isPackaged
    ? path.join(process.resourcesPath, "web", "build-info.json")
    : path.join(REPO, "dashboard-react", "dist", "build-info.json");
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function versionDetails() {
  const info = readBuildInfo();
  const built = info.date ? new Date(info.date) : null;
  const lines = [
    `Version ${app.getVersion()}${app.isPackaged ? "" : " (development)"}`,
    `Build: ${info.commit || "unknown"}${built && !isNaN(built) ? ` · ${built.toLocaleString()}` : ""}`,
    `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · ${process.platform} ${process.arch}`,
    "",
    `Data folder: ${dataDir}`,
    `Backups folder: ${backupsDir}`,
  ];
  return { info, text: lines.join("\n") };
}

function showAbout() {
  const { text } = versionDetails();
  dialog
    .showMessageBox(mainWindow ?? undefined, {
      type: "info",
      title: "About Voice Garden",
      message: `Voice Garden ${app.getVersion()}`,
      detail: text,
      buttons: ["OK", "Copy Version Info"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    .then(({ response }) => {
      if (response === 1) clipboard.writeText(`Voice Garden\n${text}`);
    });
}

// ------------------------------------------------------------ everyday monitor ---
// A hidden window (#/monitor-bg) listens through the mic all day and keeps only
// numbers. A tray / menu-bar icon shows it's on and turns it off. Nothing is recorded.
const prefsFile = path.join(app.getPath("userData"), "monitor.json");
let monitorPrefs = { enabled: false, lastReminder: "" };
let monitorWin = null;
let monitorState = null;
let tray = null;

function loadMonitorPrefs() {
  try {
    monitorPrefs = { ...monitorPrefs, ...JSON.parse(fs.readFileSync(prefsFile, "utf8")) };
  } catch {
    /* first run */
  }
}
function saveMonitorPrefs() {
  try {
    fs.writeFileSync(prefsFile, JSON.stringify(monitorPrefs));
  } catch {
    /* read-only? keep going */
  }
}
function openAtLogin() {
  try {
    return !!app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}
function monitorInfo() {
  return { enabled: !!monitorPrefs.enabled, openAtLogin: openAtLogin(), state: monitorState };
}
function broadcastMonitor() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("vg:monitor-changed", monitorInfo());
  updateTray();
}

async function startMonitor() {
  if (monitorWin) return;
  const url = await ensureServer().catch(() => null);
  if (!url || monitorWin || !monitorPrefs.enabled) return;
  monitorWin = new BrowserWindow({
    show: false,
    width: 360,
    height: 200,
    title: "Voice Garden monitor",
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  monitorWin.on("closed", () => {
    monitorWin = null;
  });
  monitorWin.loadURL(url + "#/monitor-bg");
  updateTray();
}
/** Let the monitor save the day so far, then close it. */
async function stopMonitor() {
  monitorState = null;
  if (monitorWin) {
    const w = monitorWin;
    monitorWin = null;
    try {
      await Promise.race([
        w.webContents.executeJavaScript("window.__vgFlush ? window.__vgFlush() : null"),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    } catch {
      /* page already gone */
    }
    if (!w.isDestroyed()) w.destroy();
  }
  updateTray();
}
function setMonitorEnabled(on) {
  monitorPrefs.enabled = !!on;
  saveMonitorPrefs();
  if (on) startMonitor();
  else
    stopMonitor().then(() => {
      if (!mainWindow) app.quit(); // nothing left on screen
    });
  broadcastMonitor();
}
function setOpenAtLogin(on) {
  try {
    app.setLoginItemSettings({ openAtLogin: !!on, openAsHidden: true, args: ["--hidden"] });
  } catch {
    /* unsupported (Linux AppImage) */
  }
  broadcastMonitor();
}

function trayImage() {
  const mac = process.platform === "darwin";
  const file = path.join(__dirname, mac ? "trayTemplate.png" : "tray.png");
  const img = nativeImage.createFromPath(file);
  if (mac) img.setTemplateImage(true);
  return img;
}
const fmtMin = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);

function updateTray() {
  if (!monitorPrefs.enabled) {
    if (tray) {
      tray.destroy();
      tray = null;
    }
    return;
  }
  if (!tray) {
    tray = new Tray(trayImage());
    tray.on("click", () => {
      if (process.platform !== "darwin") showMain("today");
    });
  }
  const s = monitorState;
  const line = s
    ? `Today: ${fmtMin(s.speak_s)} of voice${s.median_hz ? ` · ~${s.median_hz} Hz` : ""}${s.above_pct != null ? ` · ${s.above_pct}% above floor` : ""}`
    : "Today: nothing heard yet";
  tray.setToolTip(`Voice Garden · monitor on\n${line}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Everyday monitor", type: "checkbox", checked: true, click: () => setMonitorEnabled(false) },
      { label: line, enabled: false },
      ...(s && s.now_hz ? [{ label: `Right now: ~${Math.round(s.now_hz)} Hz`, enabled: false }] : []),
      { type: "separator" },
      { label: "Open Voice Garden", click: () => showMain("today") },
      { label: "Start at login", type: "checkbox", checked: openAtLogin(), click: (item) => setOpenAtLogin(item.checked) },
      { type: "separator" },
      { label: "Quit Voice Garden", click: () => app.quit() },
    ]),
  );
}

const fromDashboard = (event) => !!(baseUrl && event.senderFrame && event.senderFrame.url.startsWith(baseUrl));

ipcMain.handle("vg:monitor-get", (event) => (fromDashboard(event) ? monitorInfo() : null));
ipcMain.handle("vg:monitor-set", (event, on) => {
  if (!fromDashboard(event)) return null;
  setMonitorEnabled(!!on);
  return monitorInfo();
});
ipcMain.handle("vg:monitor-login", (event, on) => {
  if (!fromDashboard(event)) return null;
  setOpenAtLogin(!!on);
  return monitorInfo();
});
ipcMain.on("vg:monitor-report", (event, s) => {
  if (!fromDashboard(event) || !monitorWin || event.sender !== monitorWin.webContents) return;
  if (s && typeof s === "object") {
    monitorState = s;
    broadcastMonitor();
  }
});

// gentle system notifications (monitor nudges, the daily reminder); clicking opens the app
function notify(title, body, tab) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: String(title).slice(0, 80), body: String(body).slice(0, 240) });
  n.on("click", () => showMain(typeof tab === "string" && /^[a-z]+$/.test(tab) ? tab : undefined));
  n.show();
}
ipcMain.on("vg:notify", (event, msg) => {
  if (!fromDashboard(event) || !msg) return;
  notify(msg.title, msg.body, msg.tab);
});

// ---------------------------------------------------------------- daily reminder ---
// At the time set on the Today tab (per computer), if today's daily routine isn't done yet.
function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
async function reminderTick() {
  if (!baseUrl) return;
  try {
    const settings = await (await fetch(`${baseUrl}api/settings`)).json();
    const at = settings.reminder_time;
    if (!at) return;
    const now = new Date();
    const today = localDate(now);
    const [h, m] = at.split(":").map(Number);
    const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
    // fire once, within two hours after the set time (covers a sleeping laptop)
    if (monitorPrefs.lastReminder === today || now < due || now - due > 2 * 3600 * 1000) return;
    const log = await (await fetch(`${baseUrl}api/log`)).json();
    const done = Array.isArray(log) && log.some((e) => e.kind === "routine" && e.date === today && e.data && e.data.daily);
    monitorPrefs.lastReminder = today;
    saveMonitorPrefs();
    if (!done) notify("Daily practice", "Your daily hasn't happened yet. About 12 minutes, whenever you're ready.", "today");
  } catch {
    /* server busy: try next minute */
  }
}
function startReminders() {
  setInterval(reminderTick, 60 * 1000);
  setTimeout(reminderTick, 15 * 1000);
}

// "Choose a folder…" for the sync setup (only the dashboard's own page may ask)
ipcMain.handle("vg:pick-folder", async (event, opts) => {
  if (!fromDashboard(event)) return null;
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
  const res = await dialog.showOpenDialog(win, {
    title: typeof opts?.title === "string" ? opts.title.slice(0, 120) : "Choose a folder",
    defaultPath: typeof opts?.defaultPath === "string" && opts.defaultPath ? opts.defaultPath : app.getPath("home"),
    properties: ["openDirectory", "createDirectory"],
  });
  return res.canceled || !res.filePaths.length ? null : res.filePaths[0];
});

function buildMenu() {
  const isMac = process.platform === "darwin";
  const { info } = versionDetails();
  const versionLabel = `Version ${app.getVersion()}${info.commit ? ` (${info.commit})` : ""}`;
  app.setAboutPanelOptions({
    applicationName: "Voice Garden",
    applicationVersion: app.getVersion(),
    version: info.commit || "",
  });
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "File",
      submenu: [
        { label: "Open Data Folder", click: () => shell.openPath(dataDir) },
        {
          label: "Open Backups Folder",
          click: () => {
            fs.mkdirSync(backupsDir, { recursive: true });
            shell.openPath(backupsDir);
          },
        },
        { label: "Open Server Log", click: () => shell.openPath(logFile) },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "About Voice Garden", click: showAbout },
        { label: versionLabel, enabled: false },
        {
          label: "Copy Version Info",
          click: () => clipboard.writeText(`Voice Garden\n${versionDetails().text}`),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let openTab = null;
/** Bring the main window up (creating it if it was closed), optionally on a tab. */
function showMain(tab) {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (tab && baseUrl) mainWindow.webContents.executeJavaScript(`location.hash = ${JSON.stringify("/" + tab)}`).catch(() => {});
    return;
  }
  openTab = tab || null;
  createWindow();
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 420,
    minHeight: 500,
    title: "Voice Garden",
    backgroundColor: "#fff0f7",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // links to the training resources open in the normal browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && !(baseUrl && url.startsWith(baseUrl))) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (baseUrl && !url.startsWith(baseUrl) && /^https?:/.test(url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  await mainWindow.loadFile(path.join(__dirname, "loading.html"));
  try {
    await ensureServer();
    await mainWindow.loadURL(baseUrl + (openTab ? `#/${openTab}` : ""));
    openTab = null;
  } catch (err) {
    dialog.showErrorBox("Voice Garden couldn't start", String(err.message || err));
    app.quit();
  }
}

app.whenReady().then(async () => {
  buildMenu();
  // only the microphone (for recording takes) is ever allowed
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
    cb(permission === "media"),
  );
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media");
  // exports / backup downloads: always ask where to save (default: Documents)
  session.defaultSession.on("will-download", (_e, item) => {
    item.setSaveDialogOptions({
      title: "Save Voice Garden data",
      defaultPath: path.join(app.getPath("documents"), item.getFilename()),
    });
  });
  if (process.platform === "darwin") {
    try {
      if (systemPreferences.getMediaAccessStatus("microphone") === "not-determined") {
        await systemPreferences.askForMediaAccess("microphone");
      }
    } catch {
      /* older macOS: the page's getUserMedia call will prompt instead */
    }
  }
  loadMonitorPrefs();
  if (launchedHidden() && monitorPrefs.enabled) {
    try {
      await ensureServer();
    } catch (err) {
      dialog.showErrorBox("Voice Garden couldn't start", String(err.message || err));
      app.quit();
      return;
    }
  } else {
    await createWindow();
  }
  if (monitorPrefs.enabled) startMonitor();
  startReminders();
  app.on("activate", () => {
    if (!mainWindow && baseUrl) showMain();
  });
});

// with the everyday monitor on, closing the window keeps Voice Garden in the tray /
// menu bar (the hidden monitor window keeps the app alive); otherwise it quits
app.on("window-all-closed", () => {
  if (!monitorPrefs.enabled) app.quit();
});
// quitting: let the monitor save today's numbers before the server goes away
let quitting = false;
app.on("before-quit", (e) => {
  if (quitting || !monitorWin) return;
  e.preventDefault();
  quitting = true;
  stopMonitor().finally(() => app.quit());
});

app.on("will-quit", stopServer);
process.on("exit", stopServer);
