import path from "node:path";
import type {
  AgentConfig,
  AppConfig,
  Event,
  Message,
  Part,
  PermissionDecision,
  PermissionKind,
  Session,
  ToolPart,
  Usage,
} from "@yourcode/protocol";
import type { ModelMessage, ModelPart } from "./providers/types.ts";
import { newID } from "@yourcode/protocol";
import type { ProviderRegistry } from "./providers/index.ts";
import { costFor } from "./providers/catalog.ts";
import type { ToolRegistry } from "./tools/index.ts";
import type { SessionStore } from "./store.ts";
import type { PermissionManager } from "./permission.ts";
import { evaluate } from "./permission.ts";
import type { Snapshots } from "./snapshots.ts";
import type { ConnectorManager } from "./connectors.ts";
import { systemPrompt, gitSummary } from "./prompt.ts";
import type { Skill } from "./skills.ts";
import { readTodos } from "./tools/todo.ts";
import { recallMemories } from "./tools/memory.ts";
import { formatPatch } from "./util/diff.ts";
import { readTextSafe } from "./util/fs.ts";
import { createLogger } from "./util/log.ts";
import { Throttle } from "./util/bus.ts";

const log = createLogger("agent");

export interface AgentHost {
  config: AppConfig;
  directory: string;
  registry: ProviderRegistry;
  tools: ToolRegistry;
  store: SessionStore;
  permissions: PermissionManager;
  snapshots: Snapshots;
  connectors: ConnectorManager;
  agentsMd?: string;
  skills?: Skill[];
  emit(event: Event): void;
}

export interface RunOptions {
  text: string;
  agent?: string;
  model?: string;
  attachments?: { path: string; mime?: string }[];
  instructions?: string;
  signal?: AbortSignal;
  isSubagent?: boolean;
}

function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addUsage(target: Usage, usage: Usage): void {
  target.input += usage.input ?? 0;
  target.output += usage.output ?? 0;
  target.cacheRead = (target.cacheRead ?? 0) + (usage.cacheRead ?? 0);
  target.cacheWrite = (target.cacheWrite ?? 0) + (usage.cacheWrite ?? 0);
  target.reasoning = (target.reasoning ?? 0) + (usage.reasoning ?? 0);
}

export function deriveTitle(text: string): string {
  const line = text.trim().split("\n").find((entry) => entry.trim()) ?? "New session";
  const cleaned = line.replace(/^(please|can you|could you|help me|i want to|i need to)\s+/i, "").trim();
  const title = cleaned.length > 60 ? cleaned.slice(0, 57).trimEnd() + "…" : cleaned;
  return title.charAt(0).toUpperCase() + title.slice(1) || "New session";
}

export function toModelMessages(messages: Message[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      const parts: ModelPart[] = [];
      for (const part of message.parts) {
        if (part.type !== "tool") continue;
        if (part.state.status === "completed") {
          parts.push({ type: "tool-result", id: part.callID, name: part.name, output: part.state.output });
        } else if (part.state.status === "error") {
          parts.push({ type: "tool-result", id: part.callID, name: part.name, output: part.state.error, isError: true });
        } else if (part.state.status === "denied") {
          parts.push({
            type: "tool-result",
            id: part.callID,
            name: part.name,
            output: `The user denied this tool call.${part.state.reason ? ` Reason: ${part.state.reason}` : ""} Do not retry it.`,
            isError: true,
          });
        }
      }
      if (parts.length) out.push({ role: "tool", parts });
      continue;
    }
    if (message.role === "system") continue;
    const parts: ModelPart[] = [];
    for (const part of message.parts) {
      if (part.type === "text" && part.text.trim()) parts.push({ type: "text", text: part.text });
      else if (part.type === "file" && part.mime.startsWith("image/")) {
        parts.push({ type: "image", mime: part.mime, data: part.url?.replace(/^data:[^;]+;base64,/, "") ?? "" });
      } else if (part.type === "reasoning" && part.signature) {
        parts.push({ type: "reasoning", text: part.text, signature: part.signature });
      } else if (part.type === "tool") {
        parts.push({ type: "tool-call", id: part.callID, name: part.name, input: part.input });
      }
    }
    if (!parts.length) continue;
    out.push({ role: message.role === "assistant" ? "assistant" : "user", parts });
  }
  return out;
}

function permissionPatterns(tool: string, input: Record<string, unknown>): string[] {
  const asString = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  switch (tool) {
    case "bash":
      return [asString(input.command) ?? ""];
    case "edit":
    case "write":
    case "patch":
    case "read":
    case "ls":
      return [asString(input.path) ?? "."];
    case "grep":
      return [asString(input.pattern) ?? ""];
    case "glob":
      return [asString(input.pattern) ?? ""];
    case "webfetch":
    case "websearch":
      return [asString(input.url) ?? asString(input.query) ?? ""];
    case "browser":
      return [asString(input.action) ?? "", asString(input.url) ?? ""];
    case "memory":
      return [asString(input.action) ?? ""];
    case "connector":
      return [`${asString(input.connector) ?? ""}.${asString(input.action) ?? ""}`];
    case "computer":
      return [asString(input.action) ?? ""];
    case "task":
      return [asString(input.agent) ?? "explore"];
    case "git":
      return [asString(input.command) ?? ""];
    case "json":
      return [asString(input.path) ?? asString(input.json)?.slice(0, 80) ?? ""];
    case "env":
      return [asString(input.name) ?? asString(input.action) ?? ""];
    case "calc":
    case "datetime":
    case "hash":
      return [asString(input.action) ?? asString(input.expression) ?? ""];
    case "diff":
      return [asString(input.leftFile) ?? asString(input.label) ?? ""];
    case "csv":
      return [asString(input.path) ?? asString(input.action) ?? ""];
    case "regex":
      return [asString(input.pattern) ?? ""];
    case "code":
      return [asString(input.action) ?? "", asString(input.symbol) ?? ""];
    default:
      return [];
  }
}

function permissionKind(tool: string): PermissionKind {
  switch (tool) {
    case "bash":
      return "command";
    case "edit":
    case "write":
    case "patch":
      return "edit";
    case "webfetch":
    case "websearch":
      return "network";
    case "browser":
      return "computer";
    case "memory":
      return "read";
    case "connector":
      return "app";
    case "computer":
      return "computer";
    case "task":
      return "task";
    default:
      return "read";
  }
}

/** Best-effort diff for the approval card. */
async function previewDiff(directory: string, tool: string, input: Record<string, unknown>): Promise<string | undefined> {
  try {
    const raw = typeof input.path === "string" ? input.path : undefined;
    if (!raw) return undefined;
    const target = path.isAbsolute(raw) ? raw : path.resolve(directory, raw);
    const before = (await readTextSafe(target)) ?? "";
    if (tool === "write") {
      const after = String(input.content ?? "");
      return before === after ? undefined : formatPatch(path.relative(directory, target), before, after);
    }
    if (tool === "edit") {
      const oldString = String(input.oldString ?? "");
      const newString = String(input.newString ?? "");
      if (!oldString) return undefined;
      const after = input.replaceAll
        ? before.split(oldString).join(newString)
        : before.replace(oldString, newString);
      return before === after ? undefined : formatPatch(path.relative(directory, target), before, after);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export interface RunResult {
  session: Session;
  messages: Message[];
  text: string;
}

export async function runPrompt(host: AgentHost, sessionID: string, options: RunOptions): Promise<RunResult> {
  const stored = await host.store.load(host.directory, sessionID);
  if (!stored) throw new Error(`Session not found: ${sessionID}`);
  const session = stored.session;

  const agentName = options.agent ?? session.agent ?? host.config.agent ?? "build";
  const agent: AgentConfig = host.config.agents[agentName] ?? host.config.agents.build ?? { name: "build" };
  const modelID = options.model ?? session.model ?? host.config.model;

  if (session.title === "New session" && options.text.trim()) {
    session.title = deriveTitle(options.text);
  }
  session.agent = agentName;
  session.model = modelID;
  session.status = "busy";

  const userParts: Part[] = [{ type: "text", id: newID("prt"), text: options.text }];
  for (const attachment of options.attachments ?? []) {
    const absolute = path.isAbsolute(attachment.path) ? attachment.path : path.resolve(host.directory, attachment.path);
    const buffer = await readTextSafe(absolute).catch(() => undefined);
    const mime = attachment.mime ?? guessMime(absolute);
    const base64 = buffer ? Buffer.from(buffer, "utf8").toString("base64") : "";
    userParts.push({
      type: "file",
      id: newID("prt"),
      path: absolute,
      mime,
      url: mime.startsWith("image/") ? `data:${mime};base64,${base64}` : undefined,
    });
  }

  const userMessage: Message = {
    id: newID("msg"),
    sessionID,
    role: "user",
    parts: userParts,
    createdAt: Date.now(),
    completedAt: Date.now(),
    agent: agentName,
    model: modelID,
  };
  host.store.addMessage(sessionID, userMessage);
  host.emit({ type: "message.created", sessionID, message: userMessage });
  host.emit({ type: "session.updated", session });
  await host.store.persist(sessionID);

  const maxSteps = agent.maxSteps ?? 40;
  let lastText = "";
  const todos = await readTodos(sessionID);
  const memories = options.isSubagent ? [] : await recallMemories();
  const git = await gitSummary(host.directory);

  for (let step = 0; step < maxSteps; step++) {
    if (options.signal?.aborted) break;

    const enabledTools = host.tools.forAgent(agent);
    const modelTools = enabledTools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));

    let resolved;
    try {
      resolved = await host.registry.resolve(modelID);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed: Message = {
        id: newID("msg"),
        sessionID,
        role: "assistant",
        parts: [{ type: "error", id: newID("prt"), message }],
        createdAt: Date.now(),
        completedAt: Date.now(),
        model: modelID,
        error: message,
      };
      host.store.addMessage(sessionID, failed);
      host.emit({ type: "message.created", sessionID, message: failed });
      session.status = "error";
      host.store.update(sessionID, { status: "error" });
      host.emit({ type: "session.error", sessionID, error: message });
      await host.store.persist(sessionID);
      return { session, messages: stored.messages, text: lastText };
    }

    const system = systemPrompt({
      config: host.config,
      agent,
      directory: host.directory,
      agentsMd: host.agentsMd,
      model: resolved.model.id,
      tools: enabledTools.map((tool) => tool.name),
      todos: todos.map((todo) => ({ content: todo.content, status: todo.status })),
      git,
      memories: memories.map((memory) => ({ text: memory.text, tags: memory.tags })),
      extra: options.instructions,
      isSubagent: options.isSubagent,
      skills: host.skills,
    });

    const assistant: Message = {
      id: newID("msg"),
      sessionID,
      role: "assistant",
      parts: [],
      createdAt: Date.now(),
      agent: agent.name,
      model: resolved.model.id,
      provider: resolved.model.provider,
    };
    host.store.addMessage(sessionID, assistant);
    host.emit({ type: "message.created", sessionID, message: assistant });

    const stepPart: Part = { type: "step", id: newID("prt"), index: step, model: resolved.model.id, agent: agent.name };
    assistant.parts.push(stepPart);
    host.emit({ type: "message.part.updated", sessionID, messageID: assistant.id, partIndex: 0, part: stepPart });

    let textPart: Part | undefined;
    let reasoningPart: Part | undefined;
    const toolParts: ToolPart[] = [];
    const usage = emptyUsage();
    let finish: string = "stop";
    let streamError: string | undefined;

    const throttle = new Throttle(45);
    const emitPart = (part: Part) => {
      const index = assistant.parts.indexOf(part);
      host.emit({ type: "message.part.updated", sessionID, messageID: assistant.id, partIndex: index, part });
    };
    const emitThrottled = (part: Part) => throttle.run(() => emitPart(part));

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const stream = resolved.provider.stream({
        model: resolved.model,
        system: [system],
        messages: toModelMessages(stored.messages),
        tools: modelTools,
        temperature: agent.temperature,
        topP: agent.topP,
        apiKey: resolved.env.apiKey,
        baseURL: resolved.env.baseURL,
        headers: resolved.env.headers,
        cwd: host.directory,
        signal: controller.signal,
        options: {
          permissionMode:
            agent.name === "plan"
              ? "plan"
              : host.config.agents[agent.name]?.permission?.default === "allow"
                ? "acceptEdits"
                : "acceptEdits",
          autoApprove: false,
        },
      });

      for await (const event of stream) {
        if (controller.signal.aborted) break;
        switch (event.type) {
          case "text-delta": {
            if (!textPart) {
              textPart = { type: "text", id: newID("prt"), text: "" };
              assistant.parts.push(textPart);
            }
            (textPart as { text: string }).text += event.text;
            lastText += event.text;
            emitThrottled(textPart);
            break;
          }
          case "reasoning-delta": {
            if (!reasoningPart) {
              reasoningPart = { type: "reasoning", id: newID("prt"), text: "" };
              assistant.parts.push(reasoningPart);
            }
            (reasoningPart as { text: string }).text += event.text;
            emitThrottled(reasoningPart);
            break;
          }
          case "reasoning-signature": {
            if (reasoningPart) (reasoningPart as { signature?: string }).signature = event.signature;
            break;
          }
          case "tool-call": {
            const part: ToolPart = {
              type: "tool",
              id: newID("prt"),
              callID: event.id,
              name: event.name,
              input: event.input ?? {},
              state: { status: "pending" },
            };
            assistant.parts.push(part);
            toolParts.push(part);
            emitPart(part);
            break;
          }
          case "activity": {
            const now = Date.now();
            const part: ToolPart = {
              type: "tool",
              id: newID("prt"),
              callID: `activity_${now}_${assistant.parts.length}`,
              name: event.name,
              input: event.input ?? {},
              title: event.title,
              state: {
                status: "completed",
                output: event.output ?? "",
                started: now,
                ended: now,
                metadata: { engine: resolved.model.provider },
              },
            };
            assistant.parts.push(part);
            emitPart(part);
            break;
          }
          case "usage":
            addUsage(usage, event.usage);
            break;
          case "finish":
            finish = event.reason;
            break;
          case "error":
            streamError = event.message;
            break;
        }
      }
    } catch (error) {
      streamError = error instanceof Error ? error.message : String(error);
      if (controller.signal.aborted) finish = "aborted";
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      throttle.flush(() => {
        if (textPart) emitPart(textPart);
        if (reasoningPart) emitPart(reasoningPart);
      });
    }

    if (streamError) {
      const part: Part = { type: "error", id: newID("prt"), message: streamError };
      assistant.parts.push(part);
      emitPart(part);
      log.warn(`stream error: ${streamError}`);
    }

    if (controller.signal.aborted && finish !== "aborted") finish = "aborted";

    const cost = costFor(resolved.model, usage);
    assistant.completedAt = Date.now();
    assistant.usage = usage;
    assistant.cost = cost;
    assistant.error = streamError;
    (stepPart as { usage?: Usage; cost?: number; finish?: string }).usage = usage;
    (stepPart as { cost?: number }).cost = cost;
    (stepPart as { finish?: string }).finish = finish;

    addUsage(session.tokens, usage);
    session.cost += cost;
    session.status = streamError ? "error" : "idle";
    session.updatedAt = Date.now();

    host.store.updateMessage(sessionID, assistant);
    host.emit({ type: "message.completed", sessionID, message: assistant });
    host.emit({ type: "session.updated", session });
    await host.store.persist(sessionID);

    if (streamError || finish === "aborted" || !toolParts.length) break;

    // ---- execute tools -------------------------------------------------
    const results: ToolPart[] = [];
    for (const part of toolParts) {
      if (options.signal?.aborted) {
        part.state = { status: "error", error: "Aborted", started: Date.now(), ended: Date.now() };
        emitPart(part);
        results.push(cloneToolPart(part));
        continue;
      }

      const definition = host.tools.get(part.name);
      if (!definition) {
        part.state = { status: "error", error: `Unknown tool: ${part.name}`, started: Date.now(), ended: Date.now() };
        emitPart(part);
        results.push(cloneToolPart(part));
        continue;
      }

      if (agent.tools?.[part.name] === false) {
        part.state = { status: "denied", reason: `${part.name} is disabled for the ${agent.name} agent` };
        emitPart(part);
        results.push(cloneToolPart(part));
        continue;
      }

      const patterns = permissionPatterns(part.name, part.input);
      const kind = permissionKind(part.name);
      const permissionConfig = agent.permission ?? host.config.permissions;
      let decision = evaluate(permissionConfig, part.name, kind, patterns);

      if (agent.name === "plan" && !definition.planSafe) {
        decision = { action: "deny", reason: "plan mode is read-only" };
      }
      if (part.name === "connector" && !host.connectors.isWrite(String(part.input.connector), String(part.input.action))) {
        decision = { action: "allow" };
      }
      if (options.isSubagent && decision.action !== "allow") {
        decision = { action: "deny", reason: "subagents cannot ask for approval" };
      }
      if (decision.action === "ask" && host.permissions.isAlwaysAllowed(sessionID, part.name, patterns)) {
        decision = { action: "allow" };
      }

      if (decision.action === "deny") {
        part.state = { status: "denied", reason: decision.reason ?? "denied by policy" };
        emitPart(part);
        results.push(cloneToolPart(part));
        continue;
      }

      if (decision.action === "ask") {
        const diff = kind === "edit" ? await previewDiff(host.directory, part.name, part.input) : undefined;
        const title = describeCall(part.name, part.input, host.directory);
        const approved: PermissionDecision = await host.permissions.ask(
          {
            sessionID,
            messageID: assistant.id,
            callID: part.callID,
            tool: part.name,
            kind,
            patterns,
            title,
            description: typeof part.input.description === "string" ? part.input.description : undefined,
            input: part.input,
            diff,
          },
          10 * 60_000,
          (request) => {
            part.state = { status: "awaiting-approval", permissionID: request.id };
            emitPart(part);
          },
        );
        if (approved.reply === "reject") {
          part.state = {
            status: "denied",
            reason: approved.answer?.trim() || "The user declined this action",
          };
          emitPart(part);
          results.push(cloneToolPart(part));
          continue;
        }
      }

      part.state = { status: "running", started: Date.now() };
      emitPart(part);

      if (part.name === "edit" || part.name === "write" || part.name === "patch") {
        const raw = typeof part.input.path === "string" ? part.input.path : undefined;
        if (raw) {
          const target = path.isAbsolute(raw) ? raw : path.resolve(host.directory, raw);
          await host.snapshots.capture(sessionID, assistant.id, [target]);
        }
      }

      try {
        const output = await definition.execute(part.input, {
          sessionID,
          messageID: assistant.id,
          callID: part.callID,
          directory: host.directory,
          agent: agent.name,
          signal: options.signal ?? controller.signal,
          ask: async (question, choices) => {
            const answer = await host.permissions.ask({
              sessionID,
              messageID: assistant.id,
              callID: part.callID,
              tool: part.name,
              kind: "read",
              patterns,
              title: question,
              description: choices?.join(" / "),
              input: part.input,
            });
            return answer.answer ?? "";
          },
          progress: (text) => {
            part.metadata = { ...(part.metadata ?? {}), progress: text };
            emitPart(part);
          },
          runSubagent: async (input) => runSubagent(host, sessionID, input, agent),
        });
        part.title = output.title ?? part.title;
        part.metadata = { ...(part.metadata ?? {}), ...(output.metadata ?? {}) };
        part.state = {
          status: "completed",
          output: output.output,
          title: output.title,
          metadata: output.metadata,
          started: (part.state as { started: number }).started ?? Date.now(),
          ended: Date.now(),
        };
      } catch (error) {
        part.state = {
          status: "error",
          error: error instanceof Error ? error.message : String(error),
          started: (part.state as { started: number }).started ?? Date.now(),
          ended: Date.now(),
        };
      }
      emitPart(part);
      results.push(cloneToolPart(part));
    }

    const toolMessage: Message = {
      id: newID("msg"),
      sessionID,
      role: "tool",
      parts: results,
      createdAt: Date.now(),
      completedAt: Date.now(),
      agent: agent.name,
      model: resolved.model.id,
    };
    host.store.addMessage(sessionID, toolMessage);
    host.emit({ type: "message.created", sessionID, message: toolMessage });
    await host.store.persist(sessionID);

    if (options.signal?.aborted) break;
  }

  session.status = "idle";
  session.updatedAt = Date.now();
  host.store.update(sessionID, { status: "idle" });
  host.emit({ type: "session.updated", session });
  host.emit({ type: "session.idle", sessionID });
  await host.store.persist(sessionID);
  return { session, messages: stored.messages, text: lastText };
}

function cloneToolPart(part: ToolPart): ToolPart {
  return JSON.parse(JSON.stringify(part)) as ToolPart;
}

function guessMime(file: string): string {
  const ext = path.extname(file).toLowerCase();
  const map: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".json": "application/json",
    ".md": "text/markdown",
    ".ts": "text/plain",
    ".tsx": "text/plain",
    ".js": "text/plain",
    ".txt": "text/plain",
  };
  return map[ext] ?? "text/plain";
}

export function describeCall(tool: string, input: Record<string, unknown>, directory: string): string {
  const rel = (value: unknown) => {
    if (typeof value !== "string") return "";
    return path.isAbsolute(value) ? path.relative(directory, value) || value : value;
  };
  switch (tool) {
    case "bash":
      return String(input.command ?? "").split("\n")[0].slice(0, 120);
    case "edit":
    case "write":
    case "patch":
      return rel(input.path);
    case "read":
    case "ls":
      return rel(input.path ?? ".");
    case "grep":
      return `"${String(input.pattern ?? "")}"`;
    case "glob":
      return String(input.pattern ?? "");
    case "webfetch":
      return String(input.url ?? "");
    case "connector":
      return `${String(input.connector ?? "")}.${String(input.action ?? "")}`;
    case "computer":
      return String(input.action ?? "");
    case "task":
      return String(input.description ?? "subagent");
    default:
      return tool;
  }
}

async function runSubagent(
  host: AgentHost,
  parentSessionID: string,
  input: { prompt: string; agent?: string; description: string },
  parentAgent: AgentConfig,
): Promise<string> {
  const agentName = input.agent && host.config.agents[input.agent] ? input.agent : "explore";
  const parent = await host.store.load(host.directory, parentSessionID);
  const session = await host.store.create({
    directory: host.directory,
    title: `↳ ${input.description}`,
    agent: agentName,
    model: parent?.session.model || host.config.model,
    parentID: parentSessionID,
  });
  host.emit({ type: "session.created", session });
  log.info(`subagent ${session.id} (${agentName}) for ${parentSessionID}`);
  try {
    const result = await runPrompt(host, session.id, {
      text: input.prompt,
      agent: agentName,
      model: parent?.session.model || host.config.model,
      isSubagent: true,
      instructions: `You are a subagent of the ${parentAgent.name} agent. Task: ${input.description}.`,
    });
    const last = [...result.messages].reverse().find((message) => message.role === "assistant");
    const text = last?.parts
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n")
      .trim();
    return text || "The subagent finished without a written report.";
  } finally {
    host.store.update(session.id, { status: "idle" });
    host.emit({ type: "session.idle", sessionID: session.id });
  }
}

/** Summarises a conversation into a single message to free context. */
export async function compact(host: AgentHost, sessionID: string): Promise<number> {
  const stored = await host.store.load(host.directory, sessionID);
  if (!stored) throw new Error("Session not found");
  const transcript = stored.messages
    .map((message) => {
      const text = message.parts
        .map((part) => {
          if (part.type === "text") return part.text;
          if (part.type === "tool") {
            const output = part.state.status === "completed" ? part.state.output.slice(0, 600) : part.state.status;
            return `[tool ${part.name}] ${String(output)}`;
          }
          return "";
        })
        .filter(Boolean)
        .join("\n");
      return `${message.role.toUpperCase()}: ${text}`;
    })
    .join("\n\n")
    .slice(-60_000);

  const resolved = await host.registry.resolve(stored.session.model || host.config.model);
  let summary = "";
  for await (const event of resolved.provider.stream({
    model: resolved.model,
    system: [
      "Summarise this coding session for another agent that must continue the work. Keep: the goal, decisions made, files changed, commands run and their results, open questions. Be dense and specific. Markdown, max 400 words.",
    ],
    messages: [{ role: "user", parts: [{ type: "text", text: transcript }] }],
    tools: [],
    apiKey: resolved.env.apiKey,
    baseURL: resolved.env.baseURL,
    headers: resolved.env.headers,
  })) {
    if (event.type === "text-delta") summary += event.text;
    if (event.type === "error") throw new Error(event.message);
  }

  const removed = stored.messages.length;
  const summaryMessage: Message = {
    id: newID("msg"),
    sessionID,
    role: "user",
    summary: true,
    parts: [{ type: "text", id: newID("prt"), text: `# Session summary (compacted)\n\n${summary.trim()}` }],
    createdAt: Date.now(),
    completedAt: Date.now(),
  };
  stored.messages = [];
  stored.session.messageCount = 0;
  stored.session.updatedAt = Date.now();
  host.store.updateMessage(sessionID, summaryMessage);
  host.emit({ type: "message.deleted", sessionID, messageID: "all" });
  host.emit({ type: "message.created", sessionID, message: summaryMessage });
  await host.store.persist(sessionID);
  return removed;
}

export function usageLabel(usage: Usage): string {
  const total = usage.input + usage.output;
  return `${total.toLocaleString()} tokens`;
}
