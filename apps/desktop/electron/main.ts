import { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import fs from "node:fs";

interface ServerInfo {
  url: string;
  token: string;
  directory: string;
}

let window: BrowserWindow | null = null;
let serverProcess: ChildProcess | null = null;
let serverInfo: ServerInfo | null = null;

const isDev = !app.isPackaged;
const projectRoot = path.resolve(app.getAppPath(), "../..");

function log(message: string): void {
  process.stderr.write(`[yourcode-desktop] ${message}\n`);
}

async function startServer(): Promise<ServerInfo> {
  if (process.env.YOURCODE_SERVER_URL) {
    return {
      url: process.env.YOURCODE_SERVER_URL,
      token: process.env.YOURCODE_TOKEN ?? "",
      directory: process.env.YOURCODE_DIRECTORY ?? process.cwd(),
    };
  }
  const directory = process.env.YOURCODE_DIRECTORY ?? process.cwd();
  const bin = app.isPackaged
    ? path.join(process.resourcesPath, "server", "bin.js")
    : path.join(projectRoot, "packages", "server", "dist", "bin.js");
  if (!fs.existsSync(bin)) {
    throw new Error(
      `Server bundle not found at ${bin}. Run "npm run build" in the repository root first.`,
    );
  }
  log(`starting server ${bin} in ${directory}`);
  const child = spawn(process.execPath, [bin, "--port", "0", "--directory", directory], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProcess = child;
  child.stderr?.on("data", (chunk: Buffer) => log(chunk.toString("utf8").trim()));
  const info = await new Promise<ServerInfo>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("Timed out starting the local server")), 25_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (line.startsWith("YOURCODE_SERVER ")) {
          clearTimeout(timer);
          try {
            const payload = JSON.parse(line.slice("YOURCODE_SERVER ".length)) as { url: string; token: string; directory: string };
            resolve(payload);
          } catch (error) {
            reject(new Error(`Bad server handshake: ${String(error)}`));
          }
        }
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited with code ${code}`));
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return info;
}

function send(action: string): void {
  window?.webContents.send("yourcode:menu", action);
}

function buildMenu(): void {
  const isMac = process.platform === "darwin";
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => send("settings") },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Bot", accelerator: "CmdOrCtrl+N", click: () => send("new-bot") },
        { label: "New Thread", accelerator: "CmdOrCtrl+T", click: () => send("new-thread") },
        { type: "separator" },
        ...(isMac ? [] : [{ label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => send("settings") }, { type: "separator" as const }]),
        { role: isMac ? "close" : "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Command Palette", accelerator: "CmdOrCtrl+K", click: () => send("palette") },
        { label: "Toggle Panel", accelerator: "CmdOrCtrl+B", click: () => send("toggle-panel") },
        { type: "separator" },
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
    {
      role: "help",
      submenu: [
        { label: "YourCode Documentation", click: () => shell.openExternal("https://yourcode.dev/docs") },
        { label: "Report an Issue", click: () => shell.openExternal("https://github.com/yourcode-dev/yourcode/issues") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow(): Promise<void> {
  nativeTheme.themeSource = "dark";
  window = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: "YourCode",
    backgroundColor: "#0a0c11",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    trafficLightPosition: { x: 16, y: 18 },
    vibrancy: process.platform === "darwin" ? "sidebar" : undefined,
    visualEffectState: "active",
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true,
    },
  });

  window.once("ready-to-show", () => window?.show());

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    await window.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    await window.loadFile(path.join(app.getAppPath(), "dist", "index.html"));
  }

  window.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  window.on("closed", () => {
    window = null;
  });
}

ipcMain.on("yourcode:server", (event) => {
  event.returnValue = serverInfo ?? { url: "", token: "", directory: process.cwd() };
});

ipcMain.handle("yourcode:pick-directory", async () => {
  if (!window) return undefined;
  const result = await dialog.showOpenDialog(window, {
    title: "Choose a project",
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled ? undefined : result.filePaths[0];
});

ipcMain.handle("yourcode:open-external", async (_event, url: string) => {
  if (typeof url === "string" && /^https?:\/\//.test(url)) await shell.openExternal(url);
});

ipcMain.handle("yourcode:reveal", async (_event, target: string) => {
  shell.showItemInFolder(target);
});

ipcMain.handle("yourcode:theme", (_event, theme: "dark" | "light" | "system") => {
  nativeTheme.themeSource = theme;
});

app.whenReady().then(async () => {
  app.setName("YourCode");
  buildMenu();
  try {
    serverInfo = await startServer();
    log(`server ready at ${serverInfo.url}`);
  } catch (error) {
    dialog.showErrorBox("YourCode could not start", String(error instanceof Error ? error.message : error));
    app.quit();
    return;
  }
  await createWindow();
  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) await createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  serverProcess?.kill("SIGTERM");
  serverProcess = null;
});
