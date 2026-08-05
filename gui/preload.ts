import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("mst", {
  connect: (url: string) => ipcRenderer.send("ws:connect", url),
  onMessage: (cb: (msg: unknown) => void) =>
    ipcRenderer.on("ws:message", (_e, msg) => cb(msg)),
  onStatus: (cb: (connected: boolean) => void) =>
    ipcRenderer.on("ws:status", (_e, connected: boolean) => cb(connected)),
  jump: (target: string) => ipcRenderer.send("jump", target),
});
