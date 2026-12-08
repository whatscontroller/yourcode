import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { McpServerConfig, ToolDefinition } from "@yourcode/protocol";
import { createLogger } from "./util/log.ts";
import { truncateOutput } from "./tools/shared.ts";

const log = createLogger("mcp");

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: number | string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

const PROTOCOL_VERSION = "2025-06-18";

export class McpClient {
  private nextID = 1;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private child?: ChildProcess;
  private sessionID?: string;
  private closed = false;
  tools: McpTool[] = [];

  private constructor(
    readonly name: string,
    private readonly config: McpServerConfig,
  ) {}

  static async connect(name: string, config: McpServerConfig): Promise<McpClient> {
    const client = new McpClient(name, config);
    if (config.type === "local" || config.command) {
      await client.startStdio();
    }
    await client.initialize();
    const result = (await client.request("tools/list", {})) as { tools?: McpTool[] };
    client.tools = result?.tools ?? [];
    log.info(`mcp ${name}: ${client.tools.length} tools`);
    return client;
  }

  private async startStdio(): Promise<void> {
    const command = this.config.command ?? [];
    if (!command.length) throw new Error(`MCP server ${this.name} has no command`);
    const [bin, ...args] = command;
    this.child = spawn(bin, args, {
      env: { ...process.env, ...(this.config.environment ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.on("error", (error) => this.failAll(new Error(`MCP ${this.name}: ${error.message}`)));
    this.child.on("exit", (code) => {
      if (!this.closed) this.failAll(new Error(`MCP ${this.name} exited with code ${code}`));
    });
    this.child.stderr?.on("data", (chunk: Buffer) => {
      log.debug(`mcp ${this.name} stderr: ${chunk.toString("utf8").trim().slice(0, 400)}`);
    });
    const rl = readline.createInterface({ input: this.child.stdout! });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const message = JSON.parse(trimmed) as JsonRpcResponse;
        this.handle(message);
      } catch {
        log.debug(`mcp ${this.name} non-json: ${trimmed.slice(0, 200)}`);
      }
    });
    this.rl = rl;
  }

  private rl?: readline.Interface;

  private handle(message: JsonRpcResponse) {
    if (message.id === undefined) return; // notification
    const entry = this.pending.get(Number(message.id));
    if (!entry) return;
    this.pending.delete(Number(message.id));
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  }

  private failAll(error: Error) {
    for (const [, entry] of this.pending) entry.reject(error);
    this.pending.clear();
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextID++;
    if (this.child) {
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      const promise = new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        setTimeout(() => {
          if (this.pending.delete(id)) reject(new Error(`MCP ${this.name} timed out on ${method}`));
        }, this.config.timeout ?? 30_000);
      });
      this.child.stdin!.write(payload);
      return promise;
    }
    const response = await fetch(this.config.url!, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(this.sessionID ? { "Mcp-Session-Id": this.sessionID } : {}),
        ...(this.config.headers ?? {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(this.config.timeout ?? 30_000),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionID = session;
    if (!response.ok) throw new Error(`MCP ${this.name}: HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text();
    if (contentType.includes("text/event-stream")) {
      const line = text.split("\n").find((entry) => entry.startsWith("data:"));
      if (!line) throw new Error(`MCP ${this.name}: empty SSE response`);
      const message = JSON.parse(line.slice(5).trim()) as JsonRpcResponse;
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
    const message = JSON.parse(text) as JsonRpcResponse;
    if (message.error) throw new Error(message.error.message);
    return message.result;
  }

  private async initialize(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { roots: {}, sampling: {} },
      clientInfo: { name: "yourcode", version: "0.1.0" },
    });
    if (this.child) {
      this.child.stdin!.write(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n",
      );
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = (await this.request("tools/call", { name, arguments: args })) as {
      content?: { type: string; text?: string; data?: string; mimeType?: string }[];
      isError?: boolean;
    };
    const parts = (result?.content ?? []).map((part) => {
      if (part.type === "text") return part.text ?? "";
      if (part.type === "image") return `[image ${part.mimeType ?? "unknown"}]`;
      if (part.type === "resource") return part.text ?? "";
      return JSON.stringify(part);
    });
    const output = parts.join("\n") || "(no output)";
    if (result?.isError) throw new Error(output);
    return truncateOutput(output);
  }

  close(): void {
    this.closed = true;
    this.rl?.close();
    this.child?.kill("SIGTERM");
  }
}

export class McpManager {
  private clients = new Map<string, McpClient>();
  private errors = new Map<string, string>();

  async connectAll(config: Record<string, McpServerConfig>): Promise<void> {
    for (const [name, server] of Object.entries(config)) {
      if (server.enabled === false) continue;
      if (this.clients.has(name)) continue;
      try {
        const client = await McpClient.connect(name, server);
        this.clients.set(name, client);
        this.errors.delete(name);
      } catch (error) {
        this.errors.set(name, String(error));
        log.warn(`mcp ${name} failed`, String(error));
      }
    }
  }

  status(): { name: string; tools: number; error?: string }[] {
    return [...this.clients.entries()].map(([name, client]) => ({ name, tools: client.tools.length })).concat(
      [...this.errors.entries()].map(([name, error]) => ({ name, tools: 0, error })),
    );
  }

  toolDefinitions(): ToolDefinition[] {
    const definitions: ToolDefinition[] = [];
    for (const [serverName, client] of this.clients) {
      for (const tool of client.tools) {
        const name = `mcp_${serverName}_${tool.name}`.replace(/[^a-zA-Z0-9_]/g, "_");
        definitions.push({
          name,
          title: `${serverName}: ${tool.name}`,
          description: `[MCP ${serverName}] ${tool.description ?? tool.name}`,
          kind: "app",
          readOnly: false,
          planSafe: false,
          parameters: tool.inputSchema ?? { type: "object", properties: {} },
          async execute(input) {
            const output = await client.callTool(tool.name, input);
            return { title: tool.name, output, metadata: { mcp: serverName, tool: tool.name } };
          },
        });
      }
    }
    return definitions;
  }

  close(): void {
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
  }
}
