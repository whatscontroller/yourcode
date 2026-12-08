import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { ComputerAction, ComputerState } from "@yourcode/protocol";
import { run, runShell, which } from "./util/process.ts";
import { createLogger } from "./util/log.ts";

const log = createLogger("computer");

export class LocalComputer {
  private current: ComputerState;
  private busy = false;

  constructor(private readonly directory: string) {
    this.current = {
      kind: "local",
      status: "ready",
      label: `${os.hostname()} · ${os.platform()}`,
      capabilities: {
        exec: true,
        screenshot: Boolean(
          which(process.platform === "darwin" ? "screencapture" : "gnome-screenshot") ||
            which("scrot") ||
            which("grim") ||
            which("import") ||
            process.platform === "win32",
        ),
        input: Boolean(which("xdotool") || which("cliclick") || process.platform === "darwin" || process.platform === "win32"),
        clipboard: Boolean(which("pbpaste") || which("xclip") || which("wl-paste") || process.platform === "win32"),
        browser: true,
        platform: `${os.platform()}-${os.arch()}`,
        display: process.env.DISPLAY,
      },
    };
  }

  snapshot(): ComputerState {
    return this.current;
  }

  state(): ComputerState {
    return this.current;
  }

  private async capture(): Promise<{ dataURL: string; width: number; height: number } | undefined> {
    const file = path.join(os.tmpdir(), `yourcode-shot-${Date.now()}.png`);
    try {
      if (process.platform === "darwin") {
        const result = await run("screencapture", ["-x", "-t", "png", file], { timeout: 10_000 });
        if (result.code !== 0) return undefined;
      } else if (process.platform === "win32") {
        const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $bmp.Save('${file.replace(/\\/g, "\\\\")}');`;
        const result = await run("powershell", ["-NoProfile", "-Command", script], { timeout: 15_000 });
        if (result.code !== 0) return undefined;
      } else {
        const tools: [string, string[]][] = [
          ["gnome-screenshot", ["-f", file]],
          ["scrot", ["-o", file]],
          ["grim", [file]],
          ["import", ["-window", "root", file]],
        ];
        let ok = false;
        for (const [command, args] of tools) {
          if (!which(command)) continue;
          const result = await run(command, args, { timeout: 10_000 });
          if (result.code === 0) {
            ok = true;
            break;
          }
        }
        if (!ok) return undefined;
      }
      const buffer = await fs.readFile(file);
      await fs.rm(file, { force: true });
      return { dataURL: `data:image/png;base64,${buffer.toString("base64")}`, width: 0, height: 0 };
    } catch (error) {
      log.warn("screenshot failed", String(error));
      return undefined;
    }
  }

  async act(action: ComputerAction): Promise<{ ok: boolean; detail: string; screenshot?: string }> {
    if (this.busy) return { ok: false, detail: "Computer is busy" };
    this.busy = true;
    this.current.status = "busy";
    try {
      const result = await this.perform(action);
      this.current.lastAction = { action: action.action, at: Date.now(), ok: result.ok, detail: result.detail };
      if (result.screenshot) {
        this.current.screenshot = { dataURL: result.screenshot, at: Date.now(), width: 0, height: 0 };
      }
      return result;
    } finally {
      this.busy = false;
      this.current.status = "ready";
    }
  }

  private async perform(action: ComputerAction): Promise<{ ok: boolean; detail: string; screenshot?: string }> {
    switch (action.action) {
      case "screenshot": {
        const shot = await this.capture();
        if (!shot) return { ok: false, detail: "Screen capture is not available (no display or capture tool)." };
        return { ok: true, detail: "Captured the screen.", screenshot: shot.dataURL };
      }
      case "exec": {
        const result = await runShell(action.command, { cwd: action.cwd ?? this.directory, timeout: 120_000 });
        const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
        return { ok: result.code === 0, detail: output.slice(0, 8000) || `exit ${result.code}` };
      }
      case "type": {
        if (process.platform === "darwin") {
          const escaped = action.text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
          const result = await run("osascript", ["-e", `tell application "System Events" to keystroke "${escaped}"`]);
          return { ok: result.code === 0, detail: result.stderr || "typed" };
        }
        if (which("xdotool")) {
          const result = await run("xdotool", ["type", "--delay", "12", action.text]);
          return { ok: result.code === 0, detail: result.stderr || "typed" };
        }
        return { ok: false, detail: "Typing needs xdotool (Linux) or Accessibility permission (macOS)." };
      }
      case "key": {
        if (process.platform === "darwin") {
          const map: Record<string, string> = {
            enter: "return",
            return: "return",
            tab: "tab",
            escape: "escape",
            esc: "escape",
            backspace: "delete",
            up: "up arrow",
            down: "down arrow",
            left: "left arrow",
            right: "right arrow",
          };
          const parts = action.key.toLowerCase().split("+");
          const key = parts.pop() ?? "";
          const modifiers = parts.map((part) => ({ cmd: "command down", command: "command down", ctrl: "control down", alt: "option down", shift: "shift down" })[part] ?? "").filter(Boolean);
          const keyName = map[key] ?? key;
          const script =
            modifiers.length > 0
              ? `tell application "System Events" to keystroke "${keyName.length === 1 ? keyName : ""}" using {${modifiers.join(", ")}}`
              : `tell application "System Events" to key code 0`;
          if (keyName.length === 1 && modifiers.length) {
            const result = await run("osascript", ["-e", script]);
            return { ok: result.code === 0, detail: result.stderr || `pressed ${action.key}` };
          }
          const codeMap: Record<string, number> = { return: 36, tab: 48, escape: 53, delete: 51, space: 49 };
          const code = codeMap[keyName] ?? (keyName.length === 1 ? 0 : -1);
          if (code >= 0) {
            const result = await run("osascript", ["-e", `tell application "System Events" to key code ${code}`]);
            return { ok: result.code === 0, detail: result.stderr || `pressed ${action.key}` };
          }
          return { ok: false, detail: `Unsupported key: ${action.key}` };
        }
        if (which("xdotool")) {
          const result = await run("xdotool", ["key", action.key]);
          return { ok: result.code === 0, detail: result.stderr || `pressed ${action.key}` };
        }
        return { ok: false, detail: "Key presses need xdotool (Linux) or Accessibility permission (macOS)." };
      }
      case "click": {
        if (process.platform === "darwin" && which("cliclick")) {
          const result = await run("cliclick", [`c:${action.x},${action.y}`]);
          return { ok: result.code === 0, detail: result.stderr || `clicked ${action.x},${action.y}` };
        }
        if (which("xdotool")) {
          const result = await run("xdotool", ["mousemove", String(action.x), String(action.y), "click", action.button === "right" ? "3" : "1"]);
          return { ok: result.code === 0, detail: result.stderr || `clicked ${action.x},${action.y}` };
        }
        return { ok: false, detail: "Clicking needs cliclick (macOS) or xdotool (Linux)." };
      }
      case "move": {
        if (which("xdotool")) {
          const result = await run("xdotool", ["mousemove", String(action.x), String(action.y)]);
          return { ok: result.code === 0, detail: result.stderr || "moved" };
        }
        return { ok: false, detail: "Pointer control needs xdotool (Linux)." };
      }
      case "open": {
        if (process.platform === "darwin") await run("open", [action.url]);
        else if (process.platform === "win32") await run("cmd.exe", ["/c", "start", "", action.url]);
        else await run("xdg-open", [action.url]);
        return { ok: true, detail: `Opened ${action.url}` };
      }
      case "clipboard.read": {
        if (process.platform === "darwin") {
          const result = await run("pbpaste", []);
          return { ok: result.code === 0, detail: result.stdout };
        }
        if (which("xclip")) {
          const result = await run("xclip", ["-selection", "clipboard", "-o"]);
          return { ok: result.code === 0, detail: result.stdout };
        }
        return { ok: false, detail: "Clipboard read is not available." };
      }
      case "clipboard.write": {
        if (process.platform === "darwin") {
          const result = await run("pbcopy", [], { input: action.text });
          return { ok: result.code === 0, detail: "Copied to clipboard" };
        }
        if (which("xclip")) {
          const result = await run("xclip", ["-selection", "clipboard"], { input: action.text });
          return { ok: result.code === 0, detail: "Copied to clipboard" };
        }
        return { ok: false, detail: "Clipboard write is not available." };
      }
      default:
        return { ok: false, detail: `Unknown action: ${(action as { action: string }).action}` };
    }
  }
}
