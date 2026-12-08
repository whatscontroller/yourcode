import fs from "node:fs/promises";
import path from "node:path";
import type { AgentConfig, AppConfig, McpServerConfig } from "@yourcode/protocol";
import { parseJsonc } from "./config.ts";
import { DEFAULT_AGENTS } from "./defaults.ts";

export interface ImportResult {
  config: Partial<AppConfig>;
  agents: Record<string, AgentConfig>;
  mcp: Record<string, McpServerConfig>;
  notes: string[];
}

type Obj = Record<string, unknown>;

const asObj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/**
 * Import an OpenCode-style config (`opencode.json` / `opencode.jsonc`) into
 * YourCode configuration. OpenCode uses `model`, `provider`, `agent` and `mcp`
 * keys; unknown keys are ignored with a note.
 */
export function importOpenCode(raw: string): ImportResult {
  const parsed = asObj(parseJsonc(raw));
  const notes: string[] = [];
  const config: Partial<AppConfig> = {};
  const agents: Record<string, AgentConfig> = {};
  const mcp: Record<string, McpServerConfig> = {};

  const model = str(parsed.model);
  if (model) {
    config.model = model.includes("/") ? model : `openai/${model}`;
    notes.push(`model -> ${config.model}`);
  }
  const smallModel = str(parsed.smallModel ?? parsed.small_model);
  if (smallModel) {
    config.smallModel = smallModel.includes("/") ? smallModel : `openai/${smallModel}`;
  }

  const providers = asObj(parsed.provider ?? parsed.providers);
  for (const [name, value] of Object.entries(providers)) {
    const entry = asObj(value);
    config.providers ??= {};
    config.providers[name] = {
      ...(str(entry.apiKey) ? { apiKey: str(entry.apiKey) } : {}),
      ...(str(entry.baseURL) ? { baseURL: str(entry.baseURL) } : {}),
      enabled: true,
    };
  }
  if (Object.keys(providers).length) notes.push(`${Object.keys(providers).length} provider(s)`);

  const agentDefs = asObj(parsed.agent ?? parsed.agents);
  for (const [name, value] of Object.entries(agentDefs)) {
    const entry = asObj(value);
    const base: AgentConfig = { ...(DEFAULT_AGENTS.build ?? { name: "build" }), name };
    const prompt = str(entry.prompt ?? entry.description);
    if (prompt) base.prompt = prompt;
    const description = str(entry.description);
    if (description) base.description = description;
    const agentModel = str(entry.model);
    if (agentModel) base.model = agentModel.includes("/") ? agentModel : `openai/${agentModel}`;
    const steps = num(entry.maxSteps ?? entry.steps);
    if (steps) base.maxSteps = steps;
    const mode = str(entry.mode);
    if (mode === "subagent" || mode === "primary" || mode === "all") base.mode = mode;
    const tools = asObj(entry.tools);
    if (Object.keys(tools).length) {
      base.tools = {};
      for (const [tool, enabled] of Object.entries(tools)) base.tools[tool] = enabled !== false;
    }
    agents[name] = base;
  }
  if (Object.keys(agents).length) notes.push(`${Object.keys(agents).length} agent(s)`);

  const mcpDefs = asObj(parsed.mcp ?? parsed.mcpServers);
  for (const [name, value] of Object.entries(mcpDefs)) {
    const entry = asObj(value);
    const command = Array.isArray(entry.command) ? entry.command.map(String) : str(entry.command)?.split(/\s+/);
    const url = str(entry.url);
    if (url) {
      mcp[name] = { type: "remote", url, enabled: true };
    } else if (command?.length) {
      mcp[name] = {
        type: "local",
        command,
        environment: Object.fromEntries(Object.entries(asObj(entry.environment ?? entry.env)).map(([k, v]) => [k, String(v)])),
        enabled: true,
      };
    }
  }
  if (Object.keys(mcp).length) notes.push(`${Object.keys(mcp).length} MCP server(s)`);

  for (const key of Object.keys(parsed)) {
    if (!["model", "smallModel", "small_model", "provider", "providers", "agent", "agents", "mcp", "mcpServers", "$schema"].includes(key)) {
      notes.push(`ignored key: ${key}`);
    }
  }

  return { config, agents, mcp, notes };
}

/** Import an OpenMausBot-style roster config into YourCode desktop config. */
export function importOpenMausBot(raw: string): ImportResult {
  const parsed = asObj(parseJsonc(raw));
  const notes: string[] = [];
  const config: Partial<AppConfig> = {};

  const bots = Array.isArray(parsed.bots) ? parsed.bots : [];
  if (!bots.length) notes.push("no bots array found");
  // Bot roster is applied separately via the BotStore; here we only surface
  // defaults (model, theme) that map onto AppConfig.
  const defaultModel = str(parsed.defaultModel ?? asObj(parsed.defaults).model);
  if (defaultModel) {
    config.model = defaultModel.includes("/") ? defaultModel : `openai/${defaultModel}`;
    notes.push(`defaultModel -> ${config.model}`);
  }
  const theme = str(asObj(parsed.settings).theme ?? str(parsed.theme));
  if (theme) {
    config.theme = theme as AppConfig["theme"];
    notes.push(`theme -> ${theme}`);
  }
  return { config, agents: {}, mcp: {}, notes };
}

/** Detect and import a config file from a directory. */
export async function importConfigFile(filePath: string): Promise<{ kind: "opencode" | "openmausbot"; result: ImportResult }> {
  const raw = await fs.readFile(filePath, "utf8");
  const name = path.basename(filePath).toLowerCase();
  if (name.includes("opencode")) return { kind: "opencode", result: importOpenCode(raw) };
  if (name.includes("openmaus") || name.includes("mausbot")) return { kind: "openmausbot", result: importOpenMausBot(raw) };
  // Auto-detect by shape.
  const parsed = asObj(parseJsonc(raw));
  if (parsed.bots || parsed.defaultModel) return { kind: "openmausbot", result: importOpenMausBot(raw) };
  return { kind: "opencode", result: importOpenCode(raw) };
}
