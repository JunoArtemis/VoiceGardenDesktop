// Bridges the few desktop-only features the dashboard uses (sandboxed: only
// `electron`'s contextBridge/ipcRenderer are available here).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("voiceGardenDesktop", {
  // native "choose a folder" dialog (for the sync folder); resolves to a path or null
  pickFolder: (opts) => ipcRenderer.invoke("vg:pick-folder", opts || {}),
  // everyday monitor: on/off, start at login, today's numbers so far
  monitor: {
    get: () => ipcRenderer.invoke("vg:monitor-get"),
    setEnabled: (on) => ipcRenderer.invoke("vg:monitor-set", !!on),
    setOpenAtLogin: (on) => ipcRenderer.invoke("vg:monitor-login", !!on),
    report: (s) => ipcRenderer.send("vg:monitor-report", s),
    onChange: (fn) => {
      const h = (_e, m) => fn(m);
      ipcRenderer.on("vg:monitor-changed", h);
      return () => ipcRenderer.removeListener("vg:monitor-changed", h);
    },
  },
  // a system notification; clicking it opens the app (on `tab`)
  notify: (title, body, tab) => ipcRenderer.send("vg:notify", { title, body, tab }),
});
