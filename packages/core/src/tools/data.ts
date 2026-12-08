import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { readTextSafe } from "../util/fs.ts";
import { renderDiff, diffStats } from "../util/diff.ts";
import { MAX_OUTPUT, truncateOutput, optionalString } from "./shared.ts";

/* ------------------------------------------------------------------ */
/* diff — compare two files or two inline texts                        */
/* ------------------------------------------------------------------ */

async function resolveSide(directory: string, text: string | undefined, file: string | undefined, label: string): Promise<string> {
  if (text !== undefined) return text;
  if (file) {
    const absolute = path.isAbsolute(file) ? file : path.resolve(directory, file);
    const value = await readTextSafe(absolute);
    if (value === undefined) throw new Error(`${label} file not found: ${file}`);
    return value;
  }
  throw new Error(`Provide ${label} as either text or a file path`);
}

export const diffTool: ToolDefinition = {
  name: "diff",
  title: "Compare text or files",
  description:
    "Produce a unified diff between two texts or two files. Also reports added/removed line counts and hunk count. Read-only.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      leftText: { type: "string", description: "Left (before) text" },
      rightText: { type: "string", description: "Right (after) text" },
      leftFile: { type: "string", description: "Left file path (relative to project)" },
      rightFile: { type: "string", description: "Right file path (relative to project)" },
      label: { type: "string", description: "Filename label shown in the diff header" },
      context: { type: "number", description: "Lines of context around changes (default 3)" },
    },
    required: [],
  },
  async execute(input, ctx) {
    const left = await resolveSide(ctx.directory, optionalString(input, "leftText"), optionalString(input, "leftFile"), "left");
    const right = await resolveSide(ctx.directory, optionalString(input, "rightText"), optionalString(input, "rightFile"), "right");
    const label = optionalString(input, "label") ?? "file";
    const stats = diffStats(left, right);
    if (stats.added === 0 && stats.removed === 0) {
      return { title: "No differences", output: "(identical)", metadata: { ...stats, identical: true } };
    }
    const patch = renderDiff(left, right, label);
    return {
      title: `diff: +${stats.added} -${stats.removed}`,
      output: truncateOutput(patch, MAX_OUTPUT),
      metadata: { ...stats, identical: false },
    };
  },
};

/* ------------------------------------------------------------------ */
/* csv — parse and query CSV data                                      */
/* ------------------------------------------------------------------ */

export function parseCsv(text: string, delimiter = ","): { headers: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    if (ch === "\r") continue;
    field += ch;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((entry) => entry.some((cell) => cell.trim() !== ""));
  if (!nonEmpty.length) return { headers: [], rows: [] };
  const [headers, ...data] = nonEmpty!;
  return { headers: headers!, rows: data! };
}

export const csvTool: ToolDefinition = {
  name: "csv",
  title: "Inspect CSV data",
  description:
    "Parse CSV from inline text or a file and inspect it: show headers, rows, count, select a column, or filter rows by a field/substring. Read-only.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: "Inline CSV text" },
      path: { type: "string", description: "CSV file path (relative to project)" },
      action: { type: "string", enum: ["headers", "rows", "count", "column", "filter"], description: "Operation" },
      column: { type: "string", description: "Column name for column/filter" },
      contains: { type: "string", description: "Substring to filter by" },
      limit: { type: "number", description: "Max rows to return (default 50)" },
      delimiter: { type: "string", description: "Field delimiter (default ',')" },
    },
    required: ["action"],
  },
  async execute(input, ctx) {
    const action = optionalString(input, "action") ?? "headers";
    let raw = optionalString(input, "text");
    const filePath = optionalString(input, "path");
    if (!raw && filePath) {
      const absolute = path.isAbsolute(filePath) ? filePath : path.resolve(ctx.directory, filePath);
      raw = await readTextSafe(absolute);
      if (raw === undefined) throw new Error(`File not found: ${filePath}`);
    }
    if (!raw) throw new Error("Provide either 'text' CSV or a 'path' to a CSV file");
    const delimiter = optionalString(input, "delimiter") ?? ",";
    const { headers, rows } = parseCsv(raw, delimiter);
    if (!headers.length) return { title: "Empty CSV", output: "(no data)", metadata: { rows: 0 } };

    const limit = Math.min(Math.max(Number(input.limit ?? 50), 1), 500);
    const indexOf = (name: string): number => {
      const found = headers.indexOf(name);
      if (found < 0) throw new Error(`Unknown column "${name}". Available: ${headers.join(", ")}`);
      return found;
    };
    const formatRows = (selected: string[][]): string => {
      const lines = [headers.join(delimiter)];
      for (const row of selected) lines.push(row.join(delimiter));
      return truncateOutput(lines.join("\n"), MAX_OUTPUT);
    };

    let output: string;
    let count = rows.length;
    switch (action) {
      case "headers":
        output = headers.map((header, index) => `${index}: ${header}`).join("\n");
        count = headers.length;
        break;
      case "count":
        output = String(rows.length);
        break;
      case "column": {
        const col = indexOf(optionalString(input, "column") ?? headers[0]!);
        output = truncateOutput(rows.slice(0, limit).map((row) => row[col] ?? "").join("\n"), MAX_OUTPUT);
        break;
      }
      case "filter": {
        const needle = (optionalString(input, "contains") ?? "").toLowerCase();
        const colName = optionalString(input, "column");
        const col = colName ? indexOf(colName) : undefined;
        const selected = rows.filter((row) => {
          if (col !== undefined) return (row[col] ?? "").toLowerCase().includes(needle);
          return row.some((cell) => cell.toLowerCase().includes(needle));
        });
        count = selected.length;
        output = formatRows(selected.slice(0, limit));
        break;
      }
      case "rows":
      default:
        output = formatRows(rows.slice(0, limit));
        break;
    }
    return { title: `csv ${action}`, output, metadata: { action, headers, totalRows: rows.length, matched: count } };
  },
};

/* ------------------------------------------------------------------ */
/* regex — test patterns and show matches                              */
/* ------------------------------------------------------------------ */

export const regexTool: ToolDefinition = {
  name: "regex",
  title: "Test a regular expression",
  description:
    "Test a regular expression against text and return matches, capture groups and positions. Global flag finds all matches. Read-only.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regular expression pattern" },
      text: { type: "string", description: "Text to test against" },
      flags: { type: "string", description: "RegExp flags, e.g. 'gi', 'm' (default none)" },
      limit: { type: "number", description: "Max matches to return (default 50)" },
    },
    required: ["pattern", "text"],
  },
  async execute(input) {
    const pattern = optionalString(input, "pattern") ?? "";
    const text = optionalString(input, "text") ?? "";
    const flags = optionalString(input, "flags") ?? "";
    if (!pattern) throw new Error("pattern is required");
    let re: RegExp;
    try {
      re = new RegExp(pattern, flags);
    } catch (error) {
      throw new Error(`Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`);
    }
    const limit = Math.min(Math.max(Number(input.limit ?? 50), 1), 500);
    const matches: { match: string; index: number; groups: string[]; named?: Record<string, string> }[] = [];
    let count = 0;

    if (re.global || re.sticky) {
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        count++;
        if (matches.length < limit) {
          matches.push({
            match: match[0],
            index: match.index,
            groups: match.slice(1).map((group) => group ?? ""),
            named: match.groups ? { ...match.groups } : undefined,
          });
        }
        if (match[0] === "") re.lastIndex++;
        if (count >= 10000) break;
      }
    } else {
      const match = re.exec(text);
      if (match) {
        count = 1;
        matches.push({
          match: match[0],
          index: match.index,
          groups: match.slice(1).map((group) => group ?? ""),
          named: match.groups ? { ...match.groups } : undefined,
        });
      }
    }

    const lines = matches.map((entry, index) => {
      const parts = [`${index + 1}. "${entry.match}" @ ${entry.index}`];
      if (entry.groups.length) parts.push(`   groups: ${JSON.stringify(entry.groups)}`);
      if (entry.named) parts.push(`   named: ${JSON.stringify(entry.named)}`);
      return parts.join("\n");
    });
    const output = [
      `Pattern: /${pattern}/${flags}`,
      `Matches: ${count}${count > matches.length ? ` (showing first ${matches.length})` : ""}`,
      "",
      ...lines,
    ].join("\n");
    return {
      title: `regex: ${count} match${count === 1 ? "" : "es"}`,
      output: truncateOutput(output, MAX_OUTPUT),
      metadata: { pattern, flags, count, matches },
    };
  },
};

/* ------------------------------------------------------------------ */
/* export                                                              */
/* ------------------------------------------------------------------ */

export const dataTools: ToolDefinition[] = [diffTool, csvTool, regexTool];
