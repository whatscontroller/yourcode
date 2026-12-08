import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { listDir, looksBinary, readText, stat, writeText } from "../util/fs.ts";
import { diffStats, formatPatch } from "../util/diff.ts";
import { formatBytes } from "../util/strings.ts";
import {
  addLineNumbers,
  optionalBoolean,
  optionalNumber,
  optionalString,
  readIfExists,
  requireString,
  resolveToolPath,
  truncateOutput,
} from "./shared.ts";

const MAX_READ_BYTES = 2 * 1024 * 1024;

export const readTool: ToolDefinition = {
  name: "read",
  title: "Read file",
  description:
    "Read a file from the filesystem. Returns numbered lines. Use offset/limit for large files; never read a whole huge file at once.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to the file (absolute or relative to the project root)" },
      offset: { type: "number", description: "1-based line to start at" },
      limit: { type: "number", description: "Maximum number of lines to return (default 2000)" },
    },
    required: ["path"],
  },
  async execute(input, ctx) {
    const target = resolveToolPath(ctx.directory, input.path);
    const info = await stat(target);
    if (!info) throw new Error(`File not found: ${target}`);
    if (info.isDirectory()) throw new Error(`${target} is a directory. Use the ls tool instead.`);
    if (info.size > MAX_READ_BYTES) throw new Error(`File is too large (${formatBytes(info.size)}). Read a slice with offset/limit.`);
    if (await looksBinary(target)) throw new Error(`${path.basename(target)} looks binary; use bash with an appropriate tool instead.`);

    const content = await readText(target);
    const lines = content.split("\n");
    const offset = Math.max(1, optionalNumber(input, "offset") ?? 1);
    const limit = Math.max(1, Math.min(optionalNumber(input, "limit") ?? 2000, 5000));
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const numbered = addLineNumbers(slice.join("\n"), offset);
    const header = `${target} (lines ${offset}-${offset + slice.length - 1} of ${lines.length})`;
    return {
      title: path.relative(ctx.directory, target) || target,
      output: `${header}\n${numbered}`,
      metadata: { path: target, offset, lines: slice.length, total: lines.length },
    };
  },
};

export const writeTool: ToolDefinition = {
  name: "write",
  title: "Write file",
  description:
    "Create a new file or overwrite an existing one with the full content. Parent directories are created. Prefer the edit tool for small changes to existing files.",
  kind: "edit",
  readOnly: false,
  planSafe: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to write" },
      content: { type: "string", description: "Full file content" },
    },
    required: ["path", "content"],
  },
  async execute(input, ctx) {
    const target = resolveToolPath(ctx.directory, input.path);
    const content = requireString(input, "content");
    const previous = await readIfExists(target);
    await writeText(target, content);
    const stats = previous !== undefined ? diffStats(previous, content) : { added: content.split("\n").length, removed: 0, hunks: 1 };
    const relative = path.relative(ctx.directory, target) || target;
    return {
      title: relative,
      output: `${previous === undefined ? "Created" : "Updated"} ${relative} (+${stats.added}${stats.removed ? ` -${stats.removed}` : ""})`,
      metadata: {
        path: target,
        created: previous === undefined,
        added: stats.added,
        removed: stats.removed,
        diff: previous !== undefined ? formatPatch(relative, previous, content) : undefined,
      },
    };
  },
};

function normalizeLines(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function findBlock(haystack: string, needle: string): { index: number; matched: string } | undefined {
  const exact = haystack.indexOf(needle);
  if (exact >= 0) return { index: exact, matched: needle };

  const haystackLines = haystack.split("\n");
  const needleLines = needle.split("\n").filter((line, index, all) => !(index === all.length - 1 && line === ""));
  const trimmedNeedle = needleLines.map((line) => line.trim());

  for (let start = 0; start <= haystackLines.length - needleLines.length; start++) {
    let ok = true;
    for (let offset = 0; offset < needleLines.length; offset++) {
      if (haystackLines[start + offset]?.trim() !== trimmedNeedle[offset]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const matched = haystackLines.slice(start, start + needleLines.length).join("\n");
    const index = haystackLines.slice(0, start).join("\n").length + (start > 0 ? 1 : 0);
    return { index, matched };
  }

  const compact = (value: string) => value.replace(/\s+/g, " ").trim();
  const compactNeedle = compact(needle);
  if (compactNeedle.length > 8) {
    const compactHay = compact(haystack);
    if (compactHay.includes(compactNeedle)) {
      const ratio = haystack.length / Math.max(1, compactHay.length);
      return { index: Math.max(0, compactHay.indexOf(compactNeedle) * ratio), matched: needle };
    }
  }
  return undefined;
}

export const editTool: ToolDefinition = {
  name: "edit",
  title: "Edit file",
  description:
    "Replace an exact string in a file. oldString must match the file (whitespace-tolerant fallback is applied). Include enough surrounding context to be unique, or set replaceAll.",
  kind: "edit",
  readOnly: false,
  planSafe: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File to edit" },
      oldString: { type: "string", description: "Text to replace (must be unique unless replaceAll)" },
      newString: { type: "string", description: "Replacement text (empty string deletes)" },
      replaceAll: { type: "boolean", description: "Replace every occurrence" },
    },
    required: ["path", "oldString", "newString"],
  },
  async execute(input, ctx) {
    const target = resolveToolPath(ctx.directory, input.path);
    const oldString = normalizeLines(requireString(input, "oldString"));
    const newString = normalizeLines(String(input.newString ?? ""));
    const replaceAll = optionalBoolean(input, "replaceAll") ?? false;

    const before = await readText(target);
    const source = normalizeLines(before);
    if (oldString === newString) throw new Error("oldString and newString are identical");

    let after: string;
    if (replaceAll) {
      if (!source.includes(oldString)) {
        const block = findBlock(source, oldString);
        if (!block) throw new Error("oldString not found in file");
        after = source.slice(0, block.index) + newString + source.slice(block.index + block.matched.length);
      } else {
        after = source.split(oldString).join(newString);
      }
    } else {
      const occurrences = source.split(oldString).length - 1;
      if (occurrences > 1) {
        throw new Error(`oldString appears ${occurrences} times. Add surrounding context or set replaceAll.`);
      }
      if (occurrences === 1) {
        const index = source.indexOf(oldString);
        after = source.slice(0, index) + newString + source.slice(index + oldString.length);
      } else {
        const block = findBlock(source, oldString);
        if (!block) throw new Error("oldString not found in file. Read the file and copy the exact text.");
        after = source.slice(0, block.index) + newString + source.slice(block.index + block.matched.length);
      }
    }

    await writeText(target, after);
    const relative = path.relative(ctx.directory, target) || target;
    const stats = diffStats(source, after);
    return {
      title: relative,
      output: `Edited ${relative} (+${stats.added} -${stats.removed})`,
      metadata: { path: target, added: stats.added, removed: stats.removed, diff: formatPatch(relative, source, after) },
    };
  },
};

export const patchTool: ToolDefinition = {
  name: "patch",
  title: "Apply patch",
  description:
    "Apply a unified diff to a file. Accepts standard @@ hunks. Use this for multi-location edits; provide path when the patch header omits it.",
  kind: "edit",
  readOnly: false,
  planSafe: false,
  parameters: {
    type: "object",
    properties: {
      patch: { type: "string", description: "Unified diff text" },
      path: { type: "string", description: "Target file when the patch has no ---/+++ header" },
    },
    required: ["patch"],
  },
  async execute(input, ctx) {
    const patch = requireString(input, "patch");
    const headerPath = /^\+\+\+\s+(?:b\/)?(.+)$/m.exec(patch)?.[1]?.trim();
    const target = resolveToolPath(ctx.directory, optionalString(input, "path") ?? headerPath ?? "");
    const before = await readText(target);
    const { applyUnifiedPatch } = await import("../util/diff.ts");
    const after = applyUnifiedPatch(before, patch);
    await writeText(target, after);
    const relative = path.relative(ctx.directory, target) || target;
    const stats = diffStats(before, after);
    return {
      title: relative,
      output: `Patched ${relative} (+${stats.added} -${stats.removed})`,
      metadata: { path: target, diff: formatPatch(relative, before, after), added: stats.added, removed: stats.removed },
    };
  },
};

export const lsTool: ToolDefinition = {
  name: "ls",
  title: "List directory",
  description: "List files and directories at a path. Directories are marked with a trailing slash.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: "Directory (default: project root)" } },
  },
  async execute(input, ctx) {
    const target = resolveToolPath(ctx.directory, optionalString(input, "path") ?? ".");
    const entries = await listDir(target);
    const lines = entries
      .filter((entry) => !entry.name.startsWith(".git"))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .slice(0, 500)
      .map((entry) => {
        if (entry.isDirectory()) return `${entry.name}/`;
        const size = entry.isFile() ? "" : " @";
        return `${entry.name}${size}`;
      });
    return {
      title: path.relative(ctx.directory, target) || ".",
      output: truncateOutput(`${target}\n${lines.join("\n")}`),
      metadata: { path: target, count: entries.length },
    };
  },
};
