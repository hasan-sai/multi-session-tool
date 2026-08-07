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
import { Session } from "../core/session";
import { jumpToSession } from "../adapters/jump";
import { focusTmuxTerminal } from "../adapters/focus";

const DEFAULT_URL = process.env.MST_URL ?? "ws://127.0.0.1:37890/ws";
const SMOKE = process.argv.includes("--smoke");

app.disableHardwareAcceleration();

let win: BrowserWindow | null = null;
let dock: BrowserWindow | null = null;
let tray: Tray | null = null;
let client: DaemonClient | null = null;
let connected = false;

const DOCK_W = 168;
const DOCK_H = 50;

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

// Small always-on-top pill pinned to the bottom-right corner that appears when
// the dashboard is hidden, so there is always a way back without the tray.
function createDock(): void {
  dock = new BrowserWindow({
    width: DOCK_W,
    height: DOCK_H,
    frame: false,
    resizable: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
    },
  });
  dock.setAlwaysOnTop(true, "screen-saver");
  dock.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  void dock.loadFile(join(__dirname, "..", "..", "gui", "dock.html"));
  const { workArea } = scr.getPrimaryDisplay();
  dock.setPosition(
    workArea.x + workArea.width - DOCK_W - 18,
    workArea.y + workArea.height - DOCK_H - 18
  );
  dock.on("closed", () => {
    dock = null;
  });
}

function showDock(): void {
  if (!dock) createDock();
  dock?.show();
}

function hideDock(): void {
  dock?.hide();
}

function expandFromDock(): void {
  hideDock();
  if (!win) createWindow();
  win?.show();
}

function updateDock(): void {
  const list = [...allSessions.values()];
  dock?.webContents.send("dock", {
    connected,
    count: list.length,
    attention: list.filter(
      (s) => s.status === "needs-attention" || s.status === "error"
    ).length,
  });
}

function createTray(): void {
  tray = new Tray(createIcon(22));
  tray.setToolTip("mst — multi-session dashboard");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Show dashboard", click: () => expandFromDock() },
      { label: "Hide", click: () => { win?.hide(); showDock(); } },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ])
  );
  tray.on("click", () => {
    if (win && win.isVisible()) {
      win.hide();
      showDock();
    } else {
      expandFromDock();
    }
  });
}

function connect(): void {
  client = new DaemonClient({ url: DEFAULT_URL });
  client.on("snapshot", (list: Session[]) => {
    const ids = new Set(list.map((s) => s.id));
    for (const id of [...allSessions.keys()]) {
      if (!ids.has(id)) allSessions.delete(id);
    }
    for (const s of list) allSessions.set(s.id, s);
    forward();
  });
  client.on("session:update", (s: Session) => {
    allSessions.set(s.id, s);
    forward();
  });
  client.on("open", () => {
    connected = true;
    send("status", true);
    updateDock();
  });
  client.on("close", () => {
    connected = false;
    send("status", false);
    updateDock();
  });
  client.connect();
}

// Aggregate daemon snapshot + per-session updates into one full list and only
// forward it to the renderer when something actually changed (no idle churn,
// so the DOM is not rebuilt every poll tick).
const allSessions = new Map<string, Session>();
let lastSig = "";

function forward(): void {
  const list = [...allSessions.values()];
  const sig = list
    .map(
      (s) =>
        `${s.id}\u0000${s.status}\u0000${s.lastActivityAt}\u0000${s.messageCount}\u0000${s.lastLine ?? ""}`
    )
    .join("\u0001");
  if (sig === lastSig) return;
  lastSig = sig;
  send("sessions", list);
  updateDock();
}

function send(channel: string, payload: unknown): void {
  win?.webContents.send(channel, payload);
}

ipcMain.on("jump", async (_e, session: Session) => {
  if (!session || typeof session.id !== "string") return;
  client?.markSeen(session.id);
  const res = jumpToSession(session);
  let focused = false;
  if (res.kind === "tmux" && res.detail) {
    // Bring the terminal window hosting the tmux client to the foreground so
    // the jump is visible even when another app (e.g. a browser) has focus.
    focused = await focusTmuxTerminal(res.detail);
  }
  if (!win || win.isDestroyed()) return;
  win.webContents.send("jump-result", { ...res, focused });
});

ipcMain.on("quit", () => app.quit());

ipcMain.on("minimize", () => {
  win?.hide();
  showDock();
});

ipcMain.on("expand", () => {
  expandFromDock();
});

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
