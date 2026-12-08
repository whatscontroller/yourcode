import type { AgentConfig, ToolDefinition, ToolInfo } from "@yourcode/protocol";
import { readTool, writeTool, editTool, patchTool, lsTool } from "./fs.ts";
import { grepTool, globTool } from "./search.ts";
import { bashTool } from "./shell.ts";
import { webfetchTool } from "./web.ts";
import { websearchTool } from "./websearch.ts";
import { browserTool } from "./browser.ts";
import { memoryTool } from "./memory.ts";
import { todoTool } from "./todo.ts";
import { taskTool } from "./task.ts";
import { computerTool, connectorTool, type ToolRuntime } from "./integrations.ts";
import { analyzeTools } from "./analyze.ts";
import { dataTools } from "./data.ts";
import { codeTool } from "./codeintel.ts";

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  constructor(runtime: ToolRuntime = {}) {
    const base: ToolDefinition[] = [
      readTool,
      writeTool,
      editTool,
      patchTool,
      lsTool,
      grepTool,
      globTool,
      bashTool,
      webfetchTool,
      websearchTool,
      browserTool,
      memoryTool,
      todoTool,
      taskTool,
      ...analyzeTools,
      ...dataTools,
      codeTool,
    ];
    if (runtime.connectors) base.push(connectorTool(runtime.connectors));
    if (runtime.computer) base.push(computerTool(runtime.computer));
    for (const tool of base) this.tools.set(tool.name, tool);
  }

  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  all(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  info(): ToolInfo[] {
    return this.all().map(({ name, description, parameters, title, kind, readOnly, planSafe }) => ({
      name,
      description,
      parameters,
      title,
      kind,
      readOnly,
      planSafe,
    }));
  }

  /** Tools enabled for an agent, honouring per-agent tool switches. */
  forAgent(agent: AgentConfig): ToolDefinition[] {
    const overrides = agent.tools ?? {};
    return this.all().filter((tool) => overrides[tool.name] !== false);
  }

  /** Read-only subset used by plan mode and explore subagents. */
  planSafe(agent: AgentConfig): ToolDefinition[] {
    return this.forAgent(agent).filter((tool) => tool.planSafe);
  }
}

export {
  readTool,
  writeTool,
  editTool,
  patchTool,
  lsTool,
  grepTool,
  globTool,
  bashTool,
  webfetchTool,
  websearchTool,
  browserTool,
  memoryTool,
  todoTool,
  taskTool,
};
export { gitTool, calcTool, jsonTool, datetimeTool, hashTool, envTool, calculate, maskEnvValue } from "./analyze.ts";
export { diffTool, csvTool, regexTool, parseCsv } from "./data.ts";
export { codeTool, findDefinitions, diagnose, type SymbolHit, type Diagnostic } from "./codeintel.ts";
export { readTodos, type Todo } from "./todo.ts";
export type { ToolRuntime, ConnectorRuntime, ComputerRuntime } from "./integrations.ts";
