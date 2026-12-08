import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { readText } from "../util/fs.ts";
import { findFiles, isIgnored, walkFiles } from "../util/glob.ts";
import { which, run } from "../util/process.ts";
import { optionalBoolean, optionalNumber, optionalString, requireString, resolveToolPath, truncateOutput } from "./shared.ts";

export const grepTool: ToolDefinition = {
  name: "grep",
  title: "Search contents",
  description:
    "Search file contents with a regular expression. Uses ripgrep when available. Returns path:line: text matches, capped at 200.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regular expression" },
      path: { type: "string", description: "Directory or file to search (default: project root)" },
      include: { type: "string", description: "Glob filter for filenames, e.g. \"*.ts\"" },
      caseSensitive: { type: "boolean", description: "Case sensitive match (default false)" },
      limit: { type: "number", description: "Max matches (default 200)" },
    },
    required: ["pattern"],
  },
  async execute(input, ctx) {
    const pattern = requireString(input, "pattern");
    const target = resolveToolPath(ctx.directory, optionalString(input, "path") ?? ".");
    const include = optionalString(input, "include");
    const caseSensitive = optionalBoolean(input, "caseSensitive") ?? false;
    const limit = Math.min(optionalNumber(input, "limit") ?? 200, 500);
    const relativeTarget = path.relative(ctx.directory, target) || ".";

    if (which("rg")) {
      const args = ["-n", "--no-heading", "--color", "never", "--max-columns", "400", "--max-count", String(limit)];
      if (!caseSensitive) args.push("-i");
      if (include) args.push("--glob", include);
      args.push("-e", pattern, relativeTarget);
      const result = await run("rg", args, { cwd: ctx.directory, signal: ctx.signal, maxBuffer: 2 * 1024 * 1024 });
      if (result.code === 2 && result.stderr) throw new Error(result.stderr.trim());
      const output = result.stdout.trim();
      return {
        title: `${pattern}${include ? ` in ${include}` : ""}`,
        output: truncateOutput(output ? output.split("\n").slice(0, limit).join("\n") : "No matches found"),
        metadata: { matches: output ? output.split("\n").length : 0 },
      };
    }

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, caseSensitive ? "" : "i");
    } catch (error) {
      throw new Error(`Invalid regular expression: ${String(error)}`);
    }
    const files = (await walkFiles(ctx.directory, { signal: ctx.signal })).filter(
      (file) => !include || new RegExp(`^${include.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`).test(path.basename(file)),
    );
    const matches: string[] = [];
    for (const file of files.slice(0, 4000)) {
      if (ctx.signal.aborted || matches.length >= limit) break;
      const relative = path.relative(ctx.directory, file);
      if (isIgnored(relative)) continue;
      let content: string;
      try {
        content = await readText(file);
      } catch {
        continue;
      }
      if (content.length > 1_000_000) continue;
      const lines = content.split("\n");
      for (let index = 0; index < lines.length; index++) {
        if (regex.test(lines[index])) {
          matches.push(`${relative}:${index + 1}: ${lines[index].trim().slice(0, 300)}`);
          if (matches.length >= limit) break;
        }
      }
    }
    return {
      title: pattern,
      output: truncateOutput(matches.length ? matches.join("\n") : "No matches found"),
      metadata: { matches: matches.length },
    };
  },
};

export const globTool: ToolDefinition = {
  name: "glob",
  title: "Find files",
  description: "Find files by glob pattern, e.g. \"src/**/*.ts\" or \"**/*.test.tsx\". Returns paths relative to the project root.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern" },
      path: { type: "string", description: "Directory to search from (default: project root)" },
      limit: { type: "number", description: "Max results (default 200)" },
    },
    required: ["pattern"],
  },
  async execute(input, ctx) {
    const pattern = requireString(input, "pattern");
    const root = resolveToolPath(ctx.directory, optionalString(input, "path") ?? ".");
    const limit = Math.min(optionalNumber(input, "limit") ?? 200, 1000);
    const files = await findFiles(root, pattern, { signal: ctx.signal, limit });
    const relative = files.map((file) => path.relative(ctx.directory, file));
    return {
      title: pattern,
      output: relative.length ? relative.join("\n") : "No files found",
      metadata: { count: relative.length },
    };
  },
};
