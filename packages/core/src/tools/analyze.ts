import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { run } from "../util/process.ts";
import { readTextSafe } from "../util/fs.ts";
import { MAX_OUTPUT, truncateOutput, optionalString } from "./shared.ts";

/* ------------------------------------------------------------------ */
/* git — read-only git inspection                                      */
/* ------------------------------------------------------------------ */

const GIT_READ_COMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "blame",
  "rev-parse",
  "ls-files",
  "remote",
  "tag",
  "grep",
  "shortlog",
]);

export const gitTool: ToolDefinition = {
  name: "git",
  title: "Inspect git repository",
  description:
    "Run a read-only git command in the project directory. Supports status, log, diff, show, branch, blame, rev-parse, ls-files, remote, tag, grep, shortlog. Write operations are blocked.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "Read-only git subcommand, e.g. 'status --short', 'log --oneline -10', 'diff HEAD~1'",
      },
    },
    required: ["command"],
  },
  async execute(input, ctx) {
    const raw = optionalString(input, "command") ?? "";
    const args = raw.trim().split(/\s+/).filter(Boolean);
    const sub = args[0] ?? "";
    if (!GIT_READ_COMMANDS.has(sub)) {
      throw new Error(`git subcommand "${sub || "(empty)"}" is not allowed. Read-only commands only: ${[...GIT_READ_COMMANDS].join(", ")}`);
    }
    const result = await run("git", ["-C", ctx.directory, ...args], {
      cwd: ctx.directory,
      timeout: 30_000,
      signal: ctx.signal,
      maxBuffer: MAX_OUTPUT * 2,
    });
    const out = truncateOutput((result.stdout + (result.stderr ? `\n${result.stderr}` : "")).trim() || "(no output)");
    return {
      title: `git ${args.slice(0, 3).join(" ")}`,
      output: out,
      metadata: { command: raw, exitCode: result.code, duration: result.duration },
    };
  },
};

/* ------------------------------------------------------------------ */
/* calc — safe arithmetic, no eval                                     */
/* ------------------------------------------------------------------ */

type Token = { kind: "num" | "id" | "op" | "(" | ")"; value: string };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let num = "";
      while (i < expr.length && /[0-9.eE+-]/.test(expr[i]!)) {
        const c = expr[i]!;
        if ((c === "+" || c === "-") && num && !/[eE]$/.test(num)) break;
        num += c;
        i++;
      }
      tokens.push({ kind: "num", value: num });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let id = "";
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i]!)) {
        id += expr[i]!;
        i++;
      }
      tokens.push({ kind: "id", value: id });
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ kind: ch, value: ch });
      i++;
      continue;
    }
    if ("+-*/%^".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "op", value: "," });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at position ${i}`);
  }
  return tokens;
}

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  abs: Math.abs,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  trunc: Math.trunc,
  sign: Math.sign,
  exp: Math.exp,
  log: Math.log,
  log10: Math.log10,
  log2: Math.log2,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  hypot: Math.hypot,
};
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };

export function calculate(expr: string): number {
  const tokens = tokenize(expr);
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = () => tokens[pos++];

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");
    if (tok.kind === "num") {
      eat();
      const value = Number(tok.value);
      if (!Number.isFinite(value)) throw new Error(`Invalid number "${tok.value}"`);
      return value;
    }
    if (tok.kind === "id") {
      eat();
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, tok.value)) return CONSTANTS[tok.value]!;
      // hasOwnProperty, not a plain lookup: a plain lookup would resolve
      // inherited members such as "constructor" and "__proto__" and let
      // them past the allowlist.
      if (!Object.prototype.hasOwnProperty.call(FUNCTIONS, tok.value)) {
        throw new Error(`Unknown identifier "${tok.value}"`);
      }
      const fn = FUNCTIONS[tok.value];
      if (peek()?.kind !== "(") throw new Error(`Expected "(" after ${tok.value}`);
      eat();
      const args: number[] = [];
      if (peek()?.kind !== ")") {
        args.push(parseExpr());
        while (peek()?.value === ",") {
          eat();
          args.push(parseExpr());
        }
      }
      if (peek()?.kind !== ")") throw new Error("Expected \")\"");
      eat();
      return fn(...args);
    }
    if (tok.kind === "(") {
      eat();
      const value = parseExpr();
      if (peek()?.kind !== ")") throw new Error("Expected \")\"");
      eat();
      return value;
    }
    if (tok.kind === "op" && (tok.value === "-" || tok.value === "+")) {
      eat();
      const value = parsePrimary();
      return tok.value === "-" ? -value : value;
    }
    throw new Error(`Unexpected token "${tok.value}"`);
  };

  const parsePower = (): number => {
    const base = parsePrimary();
    if (peek()?.value === "^") {
      eat();
      return Math.pow(base, parsePower());
    }
    return base;
  };

  const parseMul = (): number => {
    let left = parsePower();
    while (peek()?.kind === "op" && ["*", "/", "%"].includes(peek()!.value)) {
      const op = eat()!.value;
      const right = parsePower();
      left = op === "*" ? left * right : op === "/" ? left / right : left % right;
    }
    return left;
  };

  const parseExpr = (): number => {
    let left = parseMul();
    while (peek()?.kind === "op" && ["+", "-"].includes(peek()!.value)) {
      const op = eat()!.value;
      const right = parseMul();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const result = parseExpr();
  if (pos < tokens.length) throw new Error(`Unexpected trailing token "${tokens[pos]!.value}"`);
  if (!Number.isFinite(result)) throw new Error("Result is not a finite number");
  return result;
}

export const calcTool: ToolDefinition = {
  name: "calc",
  title: "Calculate expression",
  description:
    "Evaluate an arithmetic expression safely without eval. Supports + - * / % ^, parentheses, constants pi/e/tau, and functions like sqrt, abs, min, max, pow, log, sin, cos.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      expression: { type: "string", description: "Arithmetic expression, e.g. 'sqrt(2)*pi' or '2^10 + 5%'" },
    },
    required: ["expression"],
  },
  async execute(input) {
    const expression = optionalString(input, "expression") ?? "";
    if (!expression.trim()) throw new Error("expression is required");
    const value = calculate(expression);
    return {
      title: "= " + String(Number(value.toPrecision(12))),
      output: String(value),
      metadata: { expression, value },
    };
  },
};

/* ------------------------------------------------------------------ */
/* json — inspect and query JSON                                       */
/* ------------------------------------------------------------------ */

function resolvePath(root: unknown, dotted: string): unknown {
  if (!dotted.trim()) return root;
  const parts = dotted.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let current: unknown = root;
  for (const part of parts) {
    if (current === null || typeof current !== "object") {
      throw new Error(`Cannot read "${part}" — path does not resolve to an object`);
    }
    current = (current as Record<string, unknown>)[part];
    if (current === undefined) throw new Error(`Path "${dotted}" not found at "${part}"`);
  }
  return current;
}

export const jsonTool: ToolDefinition = {
  name: "json",
  title: "Inspect JSON",
  description:
    "Parse JSON from inline text or a file and inspect it: pretty-print, read a dotted path, list keys, or get a value's type/length. Read-only.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      json: { type: "string", description: "Inline JSON text" },
      path: { type: "string", description: "File path to a JSON file (relative to the project)" },
      action: { type: "string", enum: ["pretty", "get", "keys", "type", "length"], description: "Operation to perform" },
      query: { type: "string", description: "Dotted path for get/keys/type/length, e.g. 'packages.0.name'" },
    },
    required: ["action"],
  },
  async execute(input, ctx) {
    const action = optionalString(input, "action") ?? "pretty";
    const inline = optionalString(input, "json");
    const filePath = optionalString(input, "path");
    let raw = inline;
    if (!raw && filePath) {
      const absolute = path.isAbsolute(filePath) ? filePath : path.resolve(ctx.directory, filePath);
      raw = await readTextSafe(absolute);
      if (raw === undefined) throw new Error(`File not found: ${filePath}`);
    }
    if (!raw) throw new Error("Provide either 'json' text or a 'path' to a JSON file");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const query = optionalString(input, "query") ?? "";
    const target = action === "pretty" ? parsed : resolvePath(parsed, query);
    let output: string;
    switch (action) {
      case "get":
        output = typeof target === "string" ? target : JSON.stringify(target, null, 2);
        break;
      case "keys":
        output = Array.isArray(target)
          ? target.map((_, index) => String(index)).join("\n")
          : Object.keys(target as object).join("\n");
        break;
      case "type":
        output = Array.isArray(target) ? "array" : target === null ? "null" : typeof target;
        break;
      case "length":
        output = String(Array.isArray(target) || typeof target === "string" ? (target as string | unknown[]).length : Object.keys(target as object).length);
        break;
      case "pretty":
      default:
        output = JSON.stringify(target, null, 2);
        break;
    }
    return {
      title: `json ${action}${query ? ` ${query}` : ""}`,
      output: truncateOutput(output),
      metadata: { action, query },
    };
  },
};

/* ------------------------------------------------------------------ */
/* datetime — deterministic date/time helpers                          */
/* ------------------------------------------------------------------ */

export const datetimeTool: ToolDefinition = {
  name: "datetime",
  title: "Date and time",
  description:
    "Get the current time, parse dates, add/subtract durations, compute differences, or format dates. Uses ISO 8601. Read-only.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["now", "parse", "add", "diff", "format"], description: "Operation" },
      date: { type: "string", description: "ISO date string (defaults to now where applicable)" },
      other: { type: "string", description: "Second date for diff" },
      amount: { type: "number", description: "Amount to add/subtract" },
      unit: { type: "string", enum: ["ms", "s", "min", "h", "d", "w", "mo", "y"], description: "Duration unit" },
      timezone: { type: "string", description: "IANA timezone, e.g. 'UTC' or 'Asia/Shanghai'" },
    },
    required: ["action"],
  },
  async execute(input) {
    const action = optionalString(input, "action") ?? "now";
    const asDate = (value: string | undefined, fallback = new Date()): Date => {
      if (!value) return fallback;
      const parsed = new Date(value);
      if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid date: ${value}`);
      return parsed;
    };
    const tz = optionalString(input, "timezone");
    const fmt = (date: Date): string => {
      if (!tz) return date.toISOString();
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(date);
    };
    let output: string;
    switch (action) {
      case "now":
        output = fmt(new Date());
        break;
      case "parse":
        output = fmt(asDate(optionalString(input, "date")));
        break;
      case "add": {
        const date = asDate(optionalString(input, "date"));
        const amount = Number(input.amount ?? 0);
        const unit = optionalString(input, "unit") ?? "d";
        const factor: Record<string, number> = { ms: 1, s: 1e3, min: 6e4, h: 3.6e6, d: 8.64e7, w: 6.048e8, mo: 2.592e9, y: 3.1536e10 };
        date.setTime(date.getTime() + amount * (factor[unit] ?? factor.d!));
        output = fmt(date);
        break;
      }
      case "diff": {
        const a = asDate(optionalString(input, "date"));
        const b = asDate(optionalString(input, "other"), a);
        const ms = b.getTime() - a.getTime();
        output = `${ms} ms\n${(ms / 1000).toFixed(3)} s\n${(ms / 3_600_000).toFixed(3)} h\n${(ms / 86_400_000).toFixed(3)} d`;
        break;
      }
      case "format":
        output = fmt(asDate(optionalString(input, "date")));
        break;
      default:
        throw new Error(`Unknown action "${action}"`);
    }
    return { title: `datetime ${action}`, output, metadata: { action } };
  },
};

/* ------------------------------------------------------------------ */
/* hash — deterministic hashes and UUIDs                               */
/* ------------------------------------------------------------------ */

export const hashTool: ToolDefinition = {
  name: "hash",
  title: "Compute hash or UUID",
  description:
    "Compute a deterministic hash (sha256, sha384, sha512, sha1, md5) of a literal or a file, generate a random UUID, or base64 encode/decode. Read-only.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["sha256", "sha384", "sha512", "sha1", "md5", "uuid", "base64encode", "base64decode"], description: "Operation" },
      text: { type: "string", description: "Input text for hash/base64 operations" },
      path: { type: "string", description: "File path to hash (relative to the project); takes precedence over text" },
      count: { type: "number", description: "Number of UUIDs to generate (default 1)" },
    },
    required: ["action"],
  },
  async execute(input, ctx) {
    const action = optionalString(input, "action") ?? "sha256";
    if (action === "uuid") {
      const count = Math.min(Math.max(Number(input.count ?? 1), 1), 100);
      const values = Array.from({ length: count }, () => crypto.randomUUID());
      return { title: `${count} UUID${count > 1 ? "s" : ""}`, output: values.join("\n"), metadata: { uuids: values } };
    }
    let text = optionalString(input, "text") ?? "";
    const filePath = optionalString(input, "path");
    if (filePath) {
      const absolute = path.isAbsolute(filePath) ? filePath : path.resolve(ctx.directory, filePath);
      const content = await readTextSafe(absolute);
      if (content === undefined) throw new Error(`File not found: ${filePath}`);
      text = content;
    }
    let output: string;
    if (action === "base64encode") output = Buffer.from(text, "utf8").toString("base64");
    else if (action === "base64decode") output = Buffer.from(text, "base64").toString("utf8");
    else {
      const alg = ["sha256", "sha384", "sha512", "sha1", "md5"].includes(action) ? action : "sha256";
      output = crypto.createHash(alg).update(text, "utf8").digest("hex");
    }
    return { title: `${action} result`, output, metadata: { action, path: filePath } };
  },
};

/* ------------------------------------------------------------------ */
/* env — inspect environment with secret masking                       */
/* ------------------------------------------------------------------ */

const SECRET_HINT = /(KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH|COOKIE|PRIVATE|PAT)/i;

export function maskEnvValue(value: string): string {
  if (value.length <= 8) return "•".repeat(value.length);
  return `${value.slice(0, 3)}…${value.slice(-2)} (${value.length} chars)`;
}

export const envTool: ToolDefinition = {
  name: "env",
  title: "Inspect environment",
  description:
    "List or look up environment variables with secret values masked. Useful for diagnosing provider and tool configuration. Read-only.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "get", "search"], description: "Operation" },
      name: { type: "string", description: "Exact variable name for get, or substring for search" },
      showSecrets: { type: "boolean", description: "Reveal secret values (default false, always masked)" },
    },
    required: ["action"],
  },
  async execute(input) {
    const action = optionalString(input, "action") ?? "list";
    const name = optionalString(input, "name") ?? "";
    const entries: [string, string][] = Object.entries(process.env)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .sort(([a], [b]) => a.localeCompare(b));
    const render = (key: string, value: string): string => {
      const secret = SECRET_HINT.test(key);
      return `${key}=${secret && input.showSecrets !== true ? maskEnvValue(value) : value}`;
    };
    let selected: [string, string][];
    if (action === "get") {
      if (!name) throw new Error("name is required for get");
      const value = process.env[name];
      selected = value === undefined ? [] : [[name, value]];
    } else if (action === "search") {
      const needle = name.toLowerCase();
      selected = entries.filter(([key]) => key.toLowerCase().includes(needle));
    } else {
      selected = entries;
    }
    const output = selected.length
      ? truncateOutput(selected.map(([key, value]) => render(key, value)).join("\n"))
      : "(no matching environment variables)";
    return { title: `env ${action}${name ? ` ${name}` : ""}`, output, metadata: { count: selected.length } };
  },
};

/* ------------------------------------------------------------------ */
/* export                                                              */
/* ------------------------------------------------------------------ */

export const analyzeTools: ToolDefinition[] = [gitTool, calcTool, jsonTool, datetimeTool, hashTool, envTool];
