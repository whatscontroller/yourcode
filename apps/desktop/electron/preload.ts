import { contextBridge, ipcRenderer } from "electron";

const server = ipcRenderer.sendSync("yourcode:server") as { url: string; token: string; directory: string };

contextBridge.exposeInMainWorld("yourcode", {
  server,
  platform: process.platform,
  pickDirectory: () => ipcRenderer.invoke("yourcode:pick-directory"),
  openExternal: (url: string) => ipcRenderer.invoke("yourcode:open-external", url),
  reveal: (target: string) => ipcRenderer.invoke("yourcode:reveal", target),
  setTheme: (theme: "dark" | "light" | "system") => ipcRenderer.invoke("yourcode:theme", theme),
  onMenu: (callback: (action: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: string) => callback(action);
    ipcRenderer.on("yourcode:menu", listener);
    return () => ipcRenderer.removeListener("yourcode:menu", listener);
  },
});
