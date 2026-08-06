import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  ipcMain,
  screen as scr,
} from "electron";
import { join } from "node:path";
import { DaemonClient } from "../api/client";
import { tmuxJump } from "../adapters/tmux";

const DEFAULT_URL = process.env.MST_URL ?? "ws://127.0.0.1:37890/ws";
const SMOKE = process.argv.includes("--smoke");

app.disableHardwareAcceleration();

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let client: DaemonClient | null = null;

function createIcon(size: number): Electron.NativeImage {
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
       <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 2}" fill="#4ADE80"/>
       <circle cx="${size / 2}" cy="${size / 2}" r="${size / 6}" fill="#0D0E12"/>
     </svg>`
  );
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${svg.toString("base64")}`
  );
}

function createWindow(): void {
  const { width, height } = scr.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: 480,
    height: 660,
    x: width - 500,
    y: height - 680,
    alwaysOnTop: true,
    frame: false,
    resizable: false,
    transparent: true,
    backgroundColor: "#00000000",
    skipTaskbar: true,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
    },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  void win.loadFile(join(__dirname, "..", "..", "gui", "index.html"));
  win.on("closed", () => {
    win = null;
  });
}

function createTray(): void {
  tray = new Tray(createIcon(22));
  tray.setToolTip("mst — multi-session dashboard");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Show dashboard", click: () => (win ? win.show() : createWindow()) },
      { label: "Hide", click: () => win?.hide() },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ])
  );
  tray.on("click", () => {
    if (win) {
      win.isVisible() ? win.hide() : win.show();
    } else {
      createWindow();
    }
  });
}

function connect(): void {
  client = new DaemonClient({ url: DEFAULT_URL });
  client.sessions((sessions) => {
    send("sessions", sessions);
  });
  client.on("session:remove", () => {
    /* snapshot-driven; full list resent on reconnect */
  });
  client.on("open", () => send("status", true));
  client.on("close", () => send("status", false));
  client.connect();
}

function send(channel: string, payload: unknown): void {
  win?.webContents.send(channel, payload);
}

ipcMain.on("jump", (_e, target: string, id?: string) => {
  if (id) client?.markSeen(id);
  tmuxJump(target);
});

ipcMain.on("quit", () => app.quit());

app.whenReady().then(() => {
  createTray();
  createWindow();
  connect();
  app.on("activate", () => {
    if (!win) createWindow();
  });
  if (SMOKE) {
    setTimeout(() => {
      console.log("[mst] gui smoke test: ok");
      app.quit();
    }, 2500);
  }
});

app.on("window-all-closed", () => {
  // keep running in the tray
});

app.on("before-quit", () => {
  client?.close();
});

export {};
