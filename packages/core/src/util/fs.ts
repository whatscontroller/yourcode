import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";

export async function ensureDir(target: string): Promise<void> {
  await fs.mkdir(target, { recursive: true });
}

export async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function stat(target: string) {
  try {
    return await fs.stat(target);
  } catch {
    return undefined;
  }
}

export async function readText(target: string): Promise<string> {
  return fs.readFile(target, "utf8");
}

export async function readTextSafe(target: string): Promise<string | undefined> {
  try {
    return await fs.readFile(target, "utf8");
  } catch {
    return undefined;
  }
}

export async function writeText(target: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, "utf8");
}

export async function writeAtomic(target: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, target);
}

export async function remove(target: string): Promise<void> {
  await fs.rm(target, { recursive: true, force: true });
}

export async function listDir(target: string) {
  return fs.readdir(target, { withFileTypes: true });
}

const BINARY_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".pdf", ".zip", ".gz", ".tgz", ".bz2",
  ".xz", ".7z", ".tar", ".mp3", ".mp4", ".mov", ".avi", ".mkv", ".wav", ".ogg", ".flac", ".woff",
  ".woff2", ".ttf", ".otf", ".eot", ".so", ".dylib", ".dll", ".exe", ".bin", ".wasm", ".class",
  ".jar", ".pyc", ".o", ".a", ".sqlite", ".db", ".node", ".dmg", ".iso",
]);

export function isBinaryPath(target: string): boolean {
  return BINARY_EXT.has(path.extname(target).toLowerCase());
}

export async function looksBinary(target: string): Promise<boolean> {
  if (isBinaryPath(target)) return true;
  const handle = await fs.open(target, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buffer[i] === 0) return true;
    }
    return false;
  } finally {
    await handle.close();
  }
}

export async function fileSize(target: string): Promise<number> {
  const info = await stat(target);
  return info?.size ?? 0;
}

export function streamLines(target: string): AsyncIterable<string> {
  const stream = createReadStream(target, { encoding: "utf8" });
  let buffer = "";
  return {
    async *[Symbol.asyncIterator]() {
      for await (const chunk of stream) {
        buffer += chunk as string;
        let index = buffer.indexOf("\n");
        while (index >= 0) {
          yield buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          index = buffer.indexOf("\n");
        }
      }
      if (buffer.length) yield buffer;
    },
  };
}
