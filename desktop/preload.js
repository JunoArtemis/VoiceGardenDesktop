// Bridges the few desktop-only features the dashboard uses (sandboxed: only
// `electron`'s contextBridge/ipcRenderer are available here).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("voiceGardenDesktop", {
  // native "choose a folder" dialog (for the sync folder); resolves to a path or null
  pickFolder: (opts) => ipcRenderer.invoke("vg:pick-folder", opts || {}),
});
