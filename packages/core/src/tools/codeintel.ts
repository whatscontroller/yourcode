import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { readTextSafe } from "../util/fs.ts";
import { walkFiles, isIgnored } from "../util/glob.ts";
import { MAX_OUTPUT, truncateOutput, optionalNumber, optionalString, resolveToolPath } from "./shared.ts";

export interface SymbolHit {
  file: string;
  line: number;
  text: string;
  kind: "definition" | "reference";
}

/** Regexes that look like declarations across common C-family / scripting languages. */
const DECL_PATTERNS: RegExp[] = [
  /\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g,
  /\b(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g,
  /\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g,
  /\b(?:export\s+)?(?:type|interface|enum)\s+([A-Za-z_$][\w$]*)/g,
  /^\s*(?:public|private|protected|static)\s+[\w<>\[\]]+\s+([A-Za-z_$][\w$]*)\s*\(/gm,
  /^\s*(?:def|func|fn)\s+([A-Za-z_$][\w$]*)\s*\(/gm,
  /^\s*([A-Za-z_$][\w$]*)\s*[:=]\s*(?:function|\()/gm,
];

export function findDefinitions(content: string, symbol: string): { line: number; text: string }[] {
  const lines = content.split("\n");
  const found = new Map<number, string>();
  const exact = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  for (const pattern of DECL_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
      if (match[1] !== symbol) continue;
      const line = content.slice(0, match.index).split("\n").length;
      found.set(line, lines[line - 1]?.trim() ?? "");
    }
  }
  // Also treat an exact-name assignment/import as a definition when no decl matched.
  if (!found.size) {
    lines.forEach((text, index) => {
      if (new RegExp(`(?:import|from)\\s+.*\\b${symbol}\\b`).test(text) || new RegExp(`\\b(?:const|let|var|function|class)\\s+${symbol}\\b`).test(text)) {
        found.set(index + 1, text.trim());
      }
    });
  }
  void exact;
  return [...found.entries()].sort((a, b) => a[0] - b[0]).map(([line, text]) => ({ line, text }));
}

const PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  severity: "warn" | "info";
  message: string;
}

/** Lightweight static checks that need no compiler or LSP server. */
export function diagnose(content: string, file: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const lines = content.split("\n");
  const stack: { char: string; line: number; column: number }[] = [];
  let inString: string | undefined;
  let inLineComment = false;
  let inBlockComment = false;

  lines.forEach((line, lineIndex) => {
    const lineNo = lineIndex + 1;
    if (line.length > 200) {
      out.push({ file, line: lineNo, column: 201, severity: "info", message: `Long line (${line.length} chars)` });
    }
    if (/\bTODO\b|\bFIXME\b|\bHACK\b/.test(line)) {
      out.push({ file, line: lineNo, column: (line.search(/\b(?:TODO|FIXME|HACK)\b/) || 0) + 1, severity: "info", message: "Marker comment" });
    }
    inLineComment = false;
    for (let col = 0; col < line.length; col++) {
      const ch = line[col]!;
      const next = line[col + 1];
      if (inLineComment) break;
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          col++;
        }
        continue;
      }
      if (inString) {
        if (ch === "\\") {
          col++;
          continue;
        }
        if (ch === inString) inString = undefined;
        continue;
      }
      if (ch === "/" && next === "/") {
        inLineComment = true;
        break;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        col++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inString = ch;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") stack.push({ char: ch, line: lineNo, column: col + 1 });
      else if (ch === ")" || ch === "]" || ch === "}") {
        const open = stack.pop();
        if (!open || open.char !== PAIRS[ch]) {
          out.push({ file, line: lineNo, column: col + 1, severity: "warn", message: `Unmatched closing '${ch}'` });
        }
      }
    }
  });
  for (const open of stack) {
    out.push({ file, line: open.line, column: open.column, severity: "warn", message: `Unclosed '${open.char}'` });
  }
  return out;
}

export const codeTool: ToolDefinition = {
  name: "code",
  title: "Code intelligence",
  description:
    "Language-agnostic code intelligence: go-to-definition for a symbol across the project, find references, or run lightweight diagnostics (unbalanced delimiters, long lines, TODO markers). No LSP server required.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["definition", "references", "diagnostics"], description: "Operation" },
      symbol: { type: "string", description: "Symbol name for definition/references" },
      path: { type: "string", description: "Directory or file to analyse (default: project root)" },
      include: { type: "string", description: "Optional filename glob, e.g. '*.ts'" },
      limit: { type: "number", description: "Max results (default 50)" },
    },
    required: ["action"],
  },
  async execute(input, ctx) {
    const action = optionalString(input, "action") ?? "diagnostics";
    const target = resolveToolPath(ctx.directory, optionalString(input, "path") ?? ".");
    const include = optionalString(input, "include");
    const limit = Math.min(optionalNumber(input, "limit") ?? 50, 200);
    const stats = await fsStat(target);
    const files: string[] = stats.isDir ? await walkFiles(target, { signal: ctx.signal }) : [target];

    const symbol = optionalString(input, "symbol") ?? "";
    if ((action === "definition" || action === "references") && !symbol) {
      throw new Error("symbol is required for definition/references");
    }
    const symbolRegex = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    const relative = (file: string) => path.relative(ctx.directory, file) || path.basename(file);
    const matches: SymbolHit[] = [];

    for (const file of files) {
      if (ctx.signal.aborted || matches.length >= limit) break;
      const rel = relative(file);
      if (isIgnored(rel)) continue;
      if (include) {
        const base = path.basename(file);
        const glob = new RegExp(`^${include.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
        if (!glob.test(base)) continue;
      }
      const content = await readTextSafe(file);
      if (content === undefined || content.length > 1_000_000) continue;
      const lines = content.split("\n");
      if (action === "definition") {
        for (const def of findDefinitions(content, symbol)) {
          if (matches.length >= limit) break;
          matches.push({ file: rel, line: def.line, text: def.text, kind: "definition" });
        }
      } else if (action === "references") {
        lines.forEach((text, index) => {
          if (matches.length >= limit) return;
          if (symbolRegex.test(text)) matches.push({ file: rel, line: index + 1, text: text.trim(), kind: "reference" });
        });
      } else {
        for (const diagnostic of diagnose(content, rel)) {
          if (matches.length >= limit) break;
          matches.push({
            file: diagnostic.file,
            line: diagnostic.line,
            text: `${diagnostic.severity.toUpperCase()}: ${diagnostic.message} (col ${diagnostic.column})`,
            kind: "reference",
          });
        }
      }
    }

    const output = matches.length
      ? truncateOutput(matches.map((hit) => `${hit.file}:${hit.line}: ${hit.text}`).join("\n"), MAX_OUTPUT)
      : `No ${action} results${symbol ? ` for "${symbol}"` : ""}`;
    return {
      title: `code ${action}${symbol ? ` ${symbol}` : ""}`,
      output,
      metadata: { action, symbol, count: matches.length, hits: matches },
    };
  },
};

async function fsStat(target: string): Promise<{ isDir: boolean }> {
  const fs = await import("node:fs/promises");
  try {
    return { isDir: (await fs.stat(target)).isDirectory() };
  } catch {
    throw new Error(`Path not found: ${target}`);
  }
}
