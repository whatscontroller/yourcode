import type {
  ComputerAction,
  ComputerState,
  ConnectorAction,
  ConnectorInfo,
  ToolDefinition,
} from "@yourcode/protocol";
import { truncateOutput } from "./shared.ts";

export interface ConnectorRuntime {
  list(): ConnectorInfo[];
  actions(connector: string): ConnectorAction[];
  call(connector: string, action: string, input: Record<string, unknown>, signal: AbortSignal): Promise<string>;
}

export interface ComputerRuntime {
  state(): ComputerState;
  act(action: ComputerAction): Promise<{ ok: boolean; detail: string; screenshot?: string }>;
}

export interface ToolRuntime {
  connectors?: ConnectorRuntime;
  computer?: ComputerRuntime;
}

export function connectorTool(runtime: ConnectorRuntime): ToolDefinition {
  return {
    name: "connector",
    title: "Use connected app",
    description:
      "Call an action on a connected app (Gmail, Slack, GitHub, Notion, Linear). Actions that write data require approval.",
    kind: "app",
    readOnly: false,
    planSafe: false,
    parameters: {
      type: "object",
      properties: {
        connector: { type: "string", description: "Connector id, e.g. github" },
        action: { type: "string", description: "Action name, e.g. list_issues" },
        input: { type: "object", description: "Action arguments", additionalProperties: true },
      },
      required: ["connector", "action"],
    },
    async execute(input, ctx) {
      const connector = String(input.connector ?? "");
      const action = String(input.action ?? "");
      const args = (input.input ?? {}) as Record<string, unknown>;
      if (!connector || !action) throw new Error("connector and action are required");
      ctx.progress(`${connector}.${action}`);
      const output = await runtime.call(connector, action, args, ctx.signal);
      return {
        title: `${connector}.${action}`,
        output: truncateOutput(output, 24_000),
        metadata: { connector, action, args },
      };
    },
  };
}

export function computerTool(runtime: ComputerRuntime): ToolDefinition {
  return {
    name: "computer",
    title: "Control computer",
    description:
      "Use the computer panel: take a screenshot, run a command, type, press keys, click, open a URL or read/write the clipboard. Screenshots come back as file references.",
    kind: "computer",
    readOnly: false,
    planSafe: false,
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["screenshot", "exec", "type", "key", "click", "move", "open", "clipboard.read", "clipboard.write"],
        },
        command: { type: "string", description: "For exec" },
        text: { type: "string", description: "For type / clipboard.write" },
        key: { type: "string", description: "For key, e.g. Enter, cmd+s" },
        x: { type: "number" },
        y: { type: "number" },
        url: { type: "string" },
      },
      required: ["action"],
    },
    async execute(input, ctx) {
      const action = String(input.action ?? "");
      if (!action) throw new Error("action is required");
      const state = runtime.state();
      if (!state.capabilities.exec && action === "exec") throw new Error("Computer exec is not available on this platform");
      ctx.progress(`computer: ${action}`);
      const result = await runtime.act(input as unknown as ComputerAction);
      return {
        title: `Computer · ${action}`,
        output: result.detail || (result.ok ? "ok" : "failed"),
        metadata: { action, ok: result.ok, screenshot: result.screenshot },
      };
    },
  };
}
