import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeout?: number;
  signal?: AbortSignal;
  input?: string;
  maxBuffer?: number;
  shell?: boolean;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  duration: number;
}

export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      shell: options.shell ?? false,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    const max = options.maxBuffer ?? 8 * 1024 * 1024;

    const timer = options.timeout
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeout)
      : undefined;

    const onAbort = () => {
      aborted = true;
      child.kill("SIGKILL");
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < max) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < max) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      stderr += error.message;
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        code: code ?? (timedOut ? 124 : 1),
        stdout,
        stderr,
        timedOut,
        aborted,
        duration: Date.now() - started,
      });
    });
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    } else {
      child.stdin?.end();
    }
  });
}

export function runShell(command: string, options: RunOptions = {}): Promise<RunResult> {
  const shell = process.env.SHELL || (process.platform === "win32" ? "cmd.exe" : "/bin/bash");
  if (process.platform === "win32") {
    return run("cmd.exe", ["/d", "/s", "/c", command], options);
  }
  return run(shell, ["-lc", command], options);
}

export function which(command: string): string | undefined {
  const pathVar = process.env.PATH ?? "";
  const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return undefined;
}

export function whichVersion(command: string): string | undefined {
  const bin = which(command);
  if (!bin) return undefined;
  try {
    const result = execFileSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 4000,
    });
    return String(result).trim().split("\n")[0];
  } catch {
    return undefined;
  }
}

export async function openBrowser(url: string): Promise<void> {
  const platform = process.platform;
  if (platform === "darwin") await run("open", [url]);
  else if (platform === "win32") await run("cmd.exe", ["/c", "start", "", url]);
  else await run("xdg-open", [url]);
}
