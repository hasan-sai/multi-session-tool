import { app, BrowserWindow, Tray, Menu, nativeImage, screen as scr } from "electron";
import { join } from "node:path";

const DEFAULT_URL = process.env.MST_URL ?? "ws://127.0.0.1:37890/ws";

let win: BrowserWindow | null = null;
let tray: Tray | null = null;

function createIcon(size: number): Electron.NativeImage {
  const canvas = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
       <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 2}" fill="#4c6ef5"/>
       <circle cx="${size / 2}" cy="${size / 2}" r="${size / 6}" fill="#fff"/>
     </svg>`
  );
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${canvas.toString("base64")}`);
}

function createWindow(): void {
  const display = scr.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;

  win = new BrowserWindow({
    width: 420,
    height: 420,
    x: width - 440,
    y: height - 440,
    alwaysOnTop: true,
    frame: false,
    resizable: true,
    skipTaskbar: true,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
    },
  });

  win.setAlwaysOnTop(true, "screen-saver");
  win.loadFile(join(__dirname, "index.html"));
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

app.whenReady().then(() => {
  createTray();
  createWindow();
  app.on("activate", () => {
    if (!win) createWindow();
  });
});

app.on("window-all-closed", (e: Electron.Event) => {
  e.preventDefault();
});

export { DEFAULT_URL };
