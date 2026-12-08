import fs from "node:fs";
import path from "node:path";
import { globalPath } from "./paths.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = (process.env.YOURCODE_LOG_LEVEL as LogLevel) ?? "info";
let stream: fs.WriteStream | undefined;
let streamDay = "";

function writer(): fs.WriteStream | undefined {
  try {
    const day = new Date().toISOString().slice(0, 10);
    if (stream && streamDay === day) return stream;
    stream?.end();
    const dir = globalPath("logs");
    fs.mkdirSync(dir, { recursive: true });
    stream = fs.createWriteStream(path.join(dir, "yourcode.log"), { flags: "a" });
    streamDay = day;
    return stream;
  } catch {
    return undefined;
  }
}

function emit(level: LogLevel, scope: string, message: string, extra?: unknown) {
  if (LEVELS[level] < LEVELS[minLevel]) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${scope.padEnd(12)} ${message}${
    extra === undefined ? "" : " " + safeStringify(extra)
  }`;
  writer()?.write(line + "\n");
  if (process.env.YOURCODE_DEBUG) process.stderr.write(line + "\n");
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface Logger {
  debug(message: string, extra?: unknown): void;
  info(message: string, extra?: unknown): void;
  warn(message: string, extra?: unknown): void;
  error(message: string, extra?: unknown): void;
}

export function createLogger(scope: string): Logger {
  return {
    debug: (message, extra) => emit("debug", scope, message, extra),
    info: (message, extra) => emit("info", scope, message, extra),
    warn: (message, extra) => emit("warn", scope, message, extra),
    error: (message, extra) => emit("error", scope, message, extra),
  };
}
