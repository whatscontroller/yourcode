import fs from "node:fs/promises";
import path from "node:path";
import type { AgentConfig, AppConfig, McpServerConfig } from "@yourcode/protocol";
import { DEFAULT_AGENTS, DEFAULT_CONFIG } from "./defaults.ts";
import { exists, readTextSafe, writeAtomic } from "../util/fs.ts";
import { expandHome, globalPath } from "../util/paths.ts";
import { createLogger } from "../util/log.ts";

const log = createLogger("config");

export const PROJECT_CONFIG_FILES = ["yourcode.json", "yourcode.jsonc", ".yourcode/config.json"];
export const AGENTS_FILES = ["AGENTS.md", "YOURCODE.md", "CLAUDE.md"];

/** Removes // and /* *\/ comments plus trailing commas so JSONC parses. */
export function parseJsonc(input: string): unknown {
  let out = "";
  let inString = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    const next = input[i + 1];
    if (inLine) {
      if (char === "\n") {
        inLine = false;
        out += char;
      }
      continue;
    }
    if (inBlock) {
      if (char === "*" && next === "/") {
        inBlock = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        i++;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      inLine = true;
      i++;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlock = true;
      i++;
      continue;
    }
    out += char;
  }
  out = out.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(out);
}

export async function readJsoncFile<T = unknown>(file: string): Promise<T | undefined> {
  const content = await readTextSafe(file);
  if (content === undefined) return undefined;
  try {
    return parseJsonc(content) as T;
  } catch (error) {
    log.warn(`invalid config ${file}`, String(error));
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function merge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : (override as T));
  }
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const current = out[key];
    out[key] = isPlainObject(current) && isPlainObject(value) ? merge(current, value) : value;
  }
  return out as T;
}

/* ------------------------------------------------------------------ */
/* Agent markdown                                                      */
/* ------------------------------------------------------------------ */

export interface AgentMarkdown {
  frontmatter: Record<string, unknown>;
  body: string;
}

export function parseFrontmatter(input: string): AgentMarkdown {
  const normalized = input.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { frontmatter: {}, body: normalized.trim() };
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { frontmatter: {}, body: normalized.trim() };
  const raw = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n+/, "");
  return { frontmatter: parseSimpleYaml(raw), body: body.trim() };
}

function parseSimpleYaml(input: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let currentKey: string | undefined;
  let nested: Record<string, string> | undefined;
  for (const line of input.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indented = /^\s+/.test(line);
    const match = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    const value = rawValue.trim().replace(/^["']|["']$/g, "");
    if (!indented) {
      currentKey = key;
      nested = undefined;
      if (value === "") {
        nested = {};
        out[key] = nested;
      } else if (value === "true" || value === "false") {
        out[key] = value === "true";
      } else if (/^-?\d+(\.\d+)?$/.test(value)) {
        out[key] = Number(value);
      } else if (value.startsWith("[") && value.endsWith("]")) {
        out[key] = value
          .slice(1, -1)
          .split(",")
          .map((item) => item.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean);
      } else {
        out[key] = value;
      }
    } else if (nested && currentKey) {
      if (value === "true" || value === "false") nested[key] = value;
      else nested[key] = value;
      out[currentKey] = nested;
    }
  }
  return out;
}

export function agentFromMarkdown(name: string, content: string): AgentConfig {
  const { frontmatter, body } = parseFrontmatter(content);
  const tools: Record<string, boolean> = {};
  const rawTools = frontmatter.tools;
  if (isPlainObject(rawTools)) {
    for (const [tool, value] of Object.entries(rawTools)) {
      tools[tool] = value === true || value === "true";
    }
  }
  const mode = frontmatter.mode === "subagent" || frontmatter.mode === "all" ? frontmatter.mode : "primary";
  return {
    name,
    description: typeof frontmatter.description === "string" ? frontmatter.description : undefined,
    model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
    mode,
    prompt: body || undefined,
    tools: Object.keys(tools).length ? tools : undefined,
    temperature: typeof frontmatter.temperature === "number" ? frontmatter.temperature : undefined,
    maxSteps: typeof frontmatter.steps === "number" ? frontmatter.steps : undefined,
    hidden: frontmatter.hidden === true,
  };
}

async function loadAgentDir(dir: string, into: Record<string, AgentConfig>): Promise<void> {
  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.endsWith(".md")) continue;
    const content = await readTextSafe(path.join(dir, entry));
    if (!content) continue;
    const name = entry.replace(/\.md$/, "");
    into[name] = merge(into[name] ?? { name }, agentFromMarkdown(name, content));
  }
}

/* ------------------------------------------------------------------ */
/* Load / save                                                         */
/* ------------------------------------------------------------------ */

export interface LoadedConfig {
  config: AppConfig;
  globalFile: string;
  projectFile?: string;
  sources: string[];
  agentsMd?: string;
}

export async function loadConfig(directory: string, overrides: Partial<AppConfig> = {}): Promise<LoadedConfig> {
  const globalFile = globalPath("config.json");
  const globalRaw = (await readJsoncFile<Partial<AppConfig>>(globalFile)) ?? {};
  let projectFile: string | undefined;
  let projectRaw: Partial<AppConfig> = {};
  for (const candidate of PROJECT_CONFIG_FILES) {
    const full = path.join(directory, candidate);
    if (await exists(full)) {
      projectFile = full;
      projectRaw = (await readJsoncFile<Partial<AppConfig>>(full)) ?? {};
      break;
    }
  }

  let config = merge(DEFAULT_CONFIG, globalRaw);
  config = merge(config, projectRaw);
  config = merge(config, overrides);

  const agents: Record<string, AgentConfig> = { ...DEFAULT_AGENTS };
  await loadAgentDir(globalPath("agent"), agents);
  await loadAgentDir(path.join(directory, ".yourcode", "agent"), agents);
  for (const [name, agent] of Object.entries(config.agents ?? {})) {
    agents[name] = merge(agents[name] ?? { name }, agent);
  }
  config.agents = agents;

  for (const [name, server] of Object.entries(config.mcp ?? {})) {
    config.mcp[name] = normalizeMcp(server);
  }

  let agentsMd: string | undefined;
  for (const file of AGENTS_FILES) {
    const content = await readTextSafe(path.join(directory, file));
    if (content) {
      agentsMd = content;
      break;
    }
  }

  return {
    config,
    globalFile,
    projectFile,
    sources: [globalFile, projectFile].filter(Boolean) as string[],
    agentsMd,
  };
}

function normalizeMcp(server: McpServerConfig): McpServerConfig {
  if (server.command && !Array.isArray(server.command)) {
    return { ...server, command: [String(server.command)] };
  }
  return server;
}

export async function saveConfig(file: string, config: AppConfig): Promise<void> {
  const { agents, ...rest } = config;
  const custom: Record<string, AgentConfig> = {};
  for (const [name, agent] of Object.entries(agents)) {
    if (DEFAULT_AGENTS[name]) continue;
    custom[name] = agent;
  }
  const payload = { $schema: "https://yourcode.dev/schema/config.json", ...rest, agents: custom };
  await writeAtomic(file, JSON.stringify(payload, null, 2) + "\n");
}

export async function saveProjectConfig(directory: string, config: AppConfig): Promise<string> {
  const file = path.join(directory, "yourcode.json");
  await writeAtomic(file, JSON.stringify(config, null, 2) + "\n");
  return file;
}

export function resolveModelAlias(input: string, config: AppConfig): string {
  if (input.includes("/")) return input;
  if (config.model.endsWith(`/${input}`)) return config.model;
  const known = Object.keys(config.providers).find((provider) => provider === input);
  if (known) return `${known}/${input}`;
  return `${config.model.split("/")[0]}/${input}`;
}

export function expandPath(input: string): string {
  return path.resolve(expandHome(input));
}
