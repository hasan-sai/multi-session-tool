import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("mst", {
  onSessions: (cb: (sessions: unknown[]) => void) =>
    ipcRenderer.on("sessions", (_e, sessions: unknown[]) => cb(sessions)),
  onStatus: (cb: (connected: boolean) => void) =>
    ipcRenderer.on("status", (_e, connected: boolean) => cb(connected)),
  jump: (target: string, id?: string) => ipcRenderer.send("jump", target, id),
  quit: () => ipcRenderer.send("quit"),
});
