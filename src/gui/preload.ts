import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("mst", {
  onSessions: (cb: (sessions: unknown[]) => void) =>
    ipcRenderer.on("sessions", (_e, sessions: unknown[]) => cb(sessions)),
  onStatus: (cb: (connected: boolean) => void) =>
    ipcRenderer.on("status", (_e, connected: boolean) => cb(connected)),
  jump: (session: unknown) => ipcRenderer.send("jump", session),
  quit: () => ipcRenderer.send("quit"),
});
