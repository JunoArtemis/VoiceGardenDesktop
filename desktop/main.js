// Voice Garden desktop shell (Electron).
//
// Starts the local analysis server (server.py — bundled as a standalone binary
// in the packaged app, or run with `uv` in development), waits for it, then
// shows the dashboard in a window. Everything stays on this computer.
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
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
app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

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

function buildMenu() {
  const isMac = process.platform === "darwin";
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
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
    baseUrl = await startServer();
    await mainWindow.loadURL(baseUrl);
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
  await createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && baseUrl) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  app.quit();
});
app.on("before-quit", stopServer);
app.on("will-quit", stopServer);
process.on("exit", stopServer);
