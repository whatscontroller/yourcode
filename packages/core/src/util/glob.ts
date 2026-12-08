import fs from "node:fs/promises";
import path from "node:path";
import { readTextSafe } from "./fs.ts";

export const DEFAULT_IGNORE = [
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  "target",
  "vendor",
  "coverage",
  ".DS_Store",
  "*.lock",
  "*.min.js",
  "*.map",
];

const MAX_FILES = 200_000;

interface Matcher {
  test(relative: string): boolean;
}

/** Compiles a gitignore-ish glob to a regex. Supports **, *, ?, {a,b}, [...]. */
export function globToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        i++;
        if (pattern[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "{") {
      const end = pattern.indexOf("}", i);
      if (end === -1) {
        out += "\\{";
      } else {
        const options = pattern
          .slice(i + 1, end)
          .split(",")
          .map((option) => option.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        out += `(?:${options.join("|")})`;
        i = end;
      }
    } else if (char === "[") {
      const end = pattern.indexOf("]", i);
      if (end === -1) {
        out += "\\[";
      } else {
        out += pattern.slice(i, end + 1);
        i = end;
      }
    } else if (".+^$()|\\".includes(char)) {
      out += `\\${char}`;
    } else {
      out += char;
    }
  }
  return new RegExp(`^${out}$`);
}

export function matchesGlob(relative: string, pattern: string): boolean {
  const normalized = relative.split(path.sep).join("/");
  if (globToRegExp(pattern).test(normalized)) return true;
  if (!pattern.includes("/")) {
    const base = normalized.split("/").pop() ?? normalized;
    if (globToRegExp(pattern).test(base)) return true;
  }
  return false;
}

export function isIgnored(relative: string, extra: string[] = []): boolean {
  const normalized = relative.split(path.sep).join("/");
  const segments = normalized.split("/");
  for (const pattern of [...DEFAULT_IGNORE, ...extra]) {
    if (pattern.startsWith("!")) continue;
    if (pattern.includes("/")) {
      if (matchesGlob(normalized, pattern)) return true;
    } else if (segments.some((segment) => matchesGlob(segment, pattern))) {
      return true;
    }
  }
  return false;
}

export async function loadGitignore(directory: string): Promise<string[]> {
  const patterns: string[] = [];
  for (const file of [".gitignore", ".yourcodeignore"]) {
    const content = await readTextSafe(path.join(directory, file));
    if (!content) continue;
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      patterns.push(trimmed.replace(/^\//, "").replace(/\/$/, ""));
    }
  }
  return patterns;
}

export interface WalkOptions {
  ignore?: string[];
  followSymlinks?: boolean;
  maxFiles?: number;
  signal?: AbortSignal;
}

export async function walkFiles(root: string, options: WalkOptions = {}): Promise<string[]> {
  const results: string[] = [];
  const ignore = options.ignore ?? [];
  const limit = options.maxFiles ?? MAX_FILES;
  const stack: string[] = [root];
  while (stack.length && results.length < limit) {
    if (options.signal?.aborted) break;
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (options.signal?.aborted) break;
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full);
      if (isIgnored(relative, ignore)) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        results.push(full);
        if (results.length >= limit) break;
      } else if (entry.isSymbolicLink() && options.followSymlinks) {
        results.push(full);
      }
    }
  }
  return results;
}

export async function findFiles(
  root: string,
  pattern: string,
  options: WalkOptions & { limit?: number } = {},
): Promise<string[]> {
  const files = await walkFiles(root, options);
  const matcher: Matcher = { test: (relative) => matchesGlob(relative, pattern) };
  const limit = options.limit ?? 200;
  const out: string[] = [];
  for (const file of files) {
    if (matcher.test(path.relative(root, file))) {
      out.push(file);
      if (out.length >= limit) break;
    }
  }
  return out;
}
