import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const APP_NAME = "yourcode";

export function home(): string {
  return os.homedir();
}

export function globalDir(): string {
  return process.env.YOURCODE_HOME
    ? path.resolve(process.env.YOURCODE_HOME)
    : path.join(home(), ".yourcode");
}

export function globalPath(...parts: string[]): string {
  return path.join(globalDir(), ...parts);
}

export function expandHome(input: string): string {
  if (input === "~") return home();
  if (input.startsWith("~/")) return path.join(home(), input.slice(2));
  return input;
}

export function slugifyProject(directory: string): string {
  const base = path.basename(directory).replace(/[^a-zA-Z0-9._-]+/g, "-") || "root";
  const hash = crypto.createHash("sha1").update(directory).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function displayPath(directory: string, absolute: string): string {
  const rel = path.relative(directory, absolute);
  return rel && !rel.startsWith("..") ? rel : absolute;
}

export function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
}
