import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("mst", {
  onSessions: (cb: (sessions: unknown[]) => void) =>
    ipcRenderer.on("sessions", (_e, sessions: unknown[]) => cb(sessions)),
  onStatus: (cb: (connected: boolean) => void) =>
    ipcRenderer.on("status", (_e, connected: boolean) => cb(connected)),
  onDock: (cb: (data: unknown) => void) =>
    ipcRenderer.on("dock", (_e, data: unknown) => cb(data)),
  jump: (session: unknown) => ipcRenderer.send("jump", session),
  minimize: () => ipcRenderer.send("minimize"),
  expand: () => ipcRenderer.send("expand"),
  quit: () => ipcRenderer.send("quit"),
});
