/**
 * Shared wire + domain types for YourCode.
 * Everything here is plain data so it can cross the process boundary (CLI, server, desktop).
 */

export type ID = string;

export const ID_PREFIX = {
  session: "ses",
  message: "msg",
  part: "prt",
  permission: "per",
  bot: "bot",
  thread: "thr",
  project: "prj",
} as const;

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

export function newID(prefix: string): ID {
  const bytes = new Uint8Array(14);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
  return `${prefix}_${out}`;
}

/* ------------------------------------------------------------------ */
/* Models + providers                                                  */
/* ------------------------------------------------------------------ */

/** Built-in theme names; custom names are accepted for forward compatibility. */
export type ThemeName =
  | "midnight"
  | "daylight"
  | "system"
  | "aurora"
  | "dracula"
  | "nord"
  | "gruvbox"
  | "cyberpunk"
  | "mono"
  | "forest"
  | "ocean"
  | "ember"
  | (string & {});

export interface ModelCost {
  /** USD per 1M input tokens */
  input: number;
  /** USD per 1M output tokens */
  output: number;
  /** USD per 1M cached input tokens */
  cacheRead?: number;
  /** USD per 1M cache write tokens */
  cacheWrite?: number;
}

export interface ModelInfo {
  /** provider-qualified id, e.g. "anthropic/claude-sonnet-4-5" */
  id: string;
  provider: string;
  model: string;
  name: string;
  family?: string;
  context: number;
  output: number;
  cost: ModelCost;
  tools: boolean;
  reasoning: boolean;
  vision: boolean;
  local?: boolean;
  /** true when the provider can enumerate models at runtime */
  dynamic?: boolean;
}

export interface ProviderInfo {
  id: string;
  name: string;
  /** "cloud" | "local" | "cli" */
  kind: "cloud" | "local" | "cli";
  /** env vars that can supply the credential */
  env: string[];
  /** whether an API key is required */
  keyless?: boolean;
  docs?: string;
  defaultBaseURL?: string;
  supportsBaseURL?: boolean;
}

export type ProviderEngine = "native" | "claude-cli" | "codex-cli";

export interface Usage {
  input: number;
  output: number;
  reasoning?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

export type Role = "user" | "assistant" | "tool" | "system";

export interface TextPart {
  type: "text";
  id: ID;
  text: string;
  /** synthetic parts are UI-only (e.g. errors rendered as text) */
  synthetic?: boolean;
}

export interface ReasoningPart {
  type: "reasoning";
  id: ID;
  text: string;
  signature?: string;
  /** provider reasoning token count when known */
  tokens?: number;
}

export interface FilePart {
  type: "file";
  id: ID;
  path: string;
  mime: string;
  /** data: or file: url for previews */
  url?: string;
  size?: number;
}

export interface ToolPart {
  type: "tool";
  id: ID;
  callID: string;
  name: string;
  input: Record<string, unknown>;
  title?: string;
  state: ToolState;
  metadata?: Record<string, unknown>;
}

export interface ErrorPart {
  type: "error";
  id: ID;
  message: string;
  name?: string;
}

export interface StepPart {
  type: "step";
  id: ID;
  index: number;
  model: string;
  agent: string;
  usage?: Usage;
  cost?: number;
  finish?: FinishReason;
}

export type Part = TextPart | ReasoningPart | FilePart | ToolPart | ErrorPart | StepPart;
export type PartType = Part["type"];

export type FinishReason = "stop" | "tool_calls" | "length" | "content_filter" | "error" | "aborted";

export type ToolStatus = "pending" | "awaiting-approval" | "running" | "completed" | "error" | "denied";

export type ToolState =
  | { status: "pending" }
  | { status: "awaiting-approval"; permissionID: ID }
  | { status: "running"; started: number }
  | {
      status: "completed";
      output: string;
      title?: string;
      metadata?: Record<string, unknown>;
      started: number;
      ended: number;
    }
  | { status: "error"; error: string; started: number; ended: number }
  | { status: "denied"; reason?: string };

export interface Message {
  id: ID;
  sessionID: ID;
  role: Role;
  agent?: string;
  model?: string;
  provider?: string;
  parts: Part[];
  createdAt: number;
  completedAt?: number;
  usage?: Usage;
  cost?: number;
  error?: string;
  /** message this one reverts / summarises */
  summary?: boolean;
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

export type SessionStatus = "idle" | "busy" | "error";

export interface Session {
  id: ID;
  projectID: ID;
  directory: string;
  title: string;
  agent: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  parentID?: ID;
  botID?: ID;
  threadID?: ID;
  status: SessionStatus;
  messageCount: number;
  tokens: Usage;
  cost: number;
  revert?: { messageID: ID; at: number };
  share?: { url: string; at: number };
}

export interface SessionSummary {
  id: ID;
  title: string;
  directory: string;
  agent: string;
  model: string;
  updatedAt: number;
  createdAt: number;
  messageCount: number;
  status: SessionStatus;
  botID?: ID;
}

/* ------------------------------------------------------------------ */
/* Bots (OpenMausBot-style roster)                                     */
/* ------------------------------------------------------------------ */

export type BotEngine = "native" | "claude-cli" | "codex-cli";

export interface Bot {
  id: ID;
  name: string;
  handle: string;
  tagline: string;
  /** system-prompt personality block */
  personality: string;
  engine: BotEngine;
  provider: string;
  model: string;
  agent: string;
  /** identity colour slot 1..8 */
  color: number;
  emoji: string;
  autoApprove: boolean;
  connectors: string[];
  skills: string[];
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
}

export interface Thread {
  id: ID;
  botID: ID;
  title: string;
  sessionID: ID;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  unread?: number;
}

/* ------------------------------------------------------------------ */
/* Permissions                                                         */
/* ------------------------------------------------------------------ */

export type PermissionKind = "command" | "edit" | "read" | "network" | "app" | "computer" | "task";

export type PermissionReply = "once" | "always" | "reject";

export interface PermissionRequest {
  id: ID;
  sessionID: ID;
  messageID: ID;
  callID: string;
  tool: string;
  kind: PermissionKind;
  title: string;
  description?: string;
  input: Record<string, unknown>;
  /** bash patterns, file paths, connector actions … */
  patterns: string[];
  /** diff preview for edits */
  diff?: string;
  createdAt: number;
}

export interface PermissionDecision {
  reply: PermissionReply;
  /** free-text answer when the tool asked a question */
  answer?: string;
  at: number;
  by?: string;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

export interface ProviderConfig {
  apiKey?: string;
  baseURL?: string;
  enabled?: boolean;
  /** extra headers */
  headers?: Record<string, string>;
  /** only expose these model ids */
  models?: string[];
}

export interface PermissionRule {
  permission: string;
  pattern: string;
  action: "allow" | "ask" | "deny";
}

export interface PermissionConfig {
  /** default for un-matched actions */
  default?: "allow" | "ask" | "deny";
  rules?: PermissionRule[];
  /** paths that may never be touched */
  protectedPaths?: string[];
  /** commands that are always denied */
  deniedCommands?: string[];
}

export interface AgentConfig {
  name: string;
  description?: string;
  prompt?: string;
  model?: string;
  mode?: "primary" | "subagent" | "all";
  /** tool name -> enabled */
  tools?: Record<string, boolean>;
  permission?: PermissionConfig;
  temperature?: number;
  topP?: number;
  maxSteps?: number;
  /** mark as hidden from the agent picker */
  hidden?: boolean;
}

export type McpTransport =
  | { type: "stdio"; command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  | { type: "http"; url: string; headers?: Record<string, string> };

export interface McpServerConfig {
  type: "local" | "remote";
  enabled?: boolean;
  command?: string[];
  environment?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  timeout?: number;
}

export interface ConnectorAccount {
  id: string;
  connector: string;
  label: string;
  /** non-secret account metadata */
  account?: string;
  scopes?: string[];
  connectedAt: number;
  /** where the token lives: "keychain" | "file" | "env" */
  storage: "file" | "env" | "keychain";
}

export interface ConnectorInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  auth: "oauth" | "token" | "none";
  docs?: string;
  /** actions exposed to agents */
  actions: ConnectorAction[];
  connected: boolean;
  account?: ConnectorAccount;
}

export interface ConnectorAction {
  name: string;
  description: string;
  /** JSON-schema-ish input description for the UI */
  input?: Record<string, string>;
  write?: boolean;
}

export interface AppConfig {
  $schema?: string;
  model: string;
  smallModel?: string;
  theme: ThemeName;
  agent: string;
  autoupdate: boolean;
  providers: Record<string, ProviderConfig>;
  agents: Record<string, AgentConfig>;
  permissions: PermissionConfig;
  mcp: Record<string, McpServerConfig>;
  server: { port: number; hostname: string; token?: string };
  desktop: {
    theme: ThemeName;
    reduceMotion: boolean;
    fontSize: number;
    defaultBot?: string;
    cloudComputer?: { provider: string; apiKey?: string };
  };
  connectors: Record<string, { enabled: boolean; token?: string; account?: string; scopes?: string[] }>;
  experimental: Record<string, boolean>;
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

export interface ToolInfo {
  name: string;
  description: string;
  /** JSON schema */
  parameters: Record<string, unknown>;
  /** shown in UI */
  title: string;
  kind: PermissionKind;
  readOnly: boolean;
  /** available in plan mode */
  planSafe: boolean;
}

export interface ToolResult {
  title?: string;
  output: string;
  metadata?: Record<string, unknown>;
  /** abort the loop after this result */
  stop?: boolean;
}

export interface ToolContext {
  sessionID: ID;
  messageID: ID;
  callID: string;
  directory: string;
  agent: string;
  signal: AbortSignal;
  /** ask the user a question, returns the answer */
  ask(question: string, options?: string[]): Promise<string>;
  /** emit progress text into the tool card */
  progress(text: string): void;
  /** nested agent run for the task tool */
  runSubagent(input: { prompt: string; agent?: string; description: string }): Promise<string>;
}

export interface ToolDefinition extends ToolInfo {
  execute(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/* ------------------------------------------------------------------ */
/* Events (server -> clients, SSE)                                     */
/* ------------------------------------------------------------------ */

export type Event =
  | { type: "server.connected"; version: string; directory: string }
  | { type: "server.heartbeat"; at: number }
  | { type: "session.created"; session: Session }
  | { type: "session.updated"; session: Session }
  | { type: "session.deleted"; sessionID: ID }
  | { type: "session.idle"; sessionID: ID }
  | { type: "session.error"; sessionID: ID; error: string }
  | { type: "message.created"; sessionID: ID; message: Message }
  | { type: "message.part.updated"; sessionID: ID; messageID: ID; partIndex: number; part: Part }
  | { type: "message.completed"; sessionID: ID; message: Message }
  | { type: "message.deleted"; sessionID: ID; messageID: ID }
  | { type: "permission.requested"; request: PermissionRequest }
  | { type: "permission.resolved"; requestID: ID; decision: PermissionDecision }
  | { type: "bot.created"; bot: Bot }
  | { type: "bot.updated"; bot: Bot }
  | { type: "bot.deleted"; botID: ID }
  | { type: "thread.updated"; thread: Thread }
  | { type: "thread.deleted"; botID: ID; threadID: ID }
  | { type: "computer.updated"; computer: ComputerState }
  | { type: "connector.updated"; connector: ConnectorInfo }
  | { type: "log"; level: "info" | "warn" | "error"; message: string };

export type EventType = Event["type"];

/* ------------------------------------------------------------------ */
/* Computer panel                                                      */
/* ------------------------------------------------------------------ */

export interface ComputerCapabilities {
  exec: boolean;
  screenshot: boolean;
  input: boolean;
  clipboard: boolean;
  browser: boolean;
  platform: string;
  display?: string;
}

export interface ComputerState {
  kind: "local" | "cloud";
  status: "offline" | "ready" | "busy";
  label: string;
  capabilities: ComputerCapabilities;
  screenshot?: { dataURL: string; at: number; width: number; height: number };
  lastAction?: { action: string; at: number; ok: boolean; detail?: string };
}

export type ComputerAction =
  | { action: "screenshot" }
  | { action: "exec"; command: string; cwd?: string }
  | { action: "type"; text: string }
  | { action: "key"; key: string }
  | { action: "click"; x: number; y: number; button?: "left" | "right" }
  | { action: "move"; x: number; y: number }
  | { action: "open"; url: string }
  | { action: "clipboard.read" }
  | { action: "clipboard.write"; text: string };

/* ------------------------------------------------------------------ */
/* API payloads                                                        */
/* ------------------------------------------------------------------ */

export interface PromptRequest {
  text: string;
  agent?: string;
  model?: string;
  attachments?: { path: string; mime?: string }[];
  /** ephemeral instructions appended for this turn only */
  instructions?: string;
}

export interface CreateSessionRequest {
  title?: string;
  agent?: string;
  model?: string;
  directory?: string;
  botID?: ID;
  threadID?: ID;
}

export interface CreateBotRequest {
  name: string;
  tagline?: string;
  personality?: string;
  engine?: BotEngine;
  provider?: string;
  model?: string;
  agent?: string;
  emoji?: string;
  color?: number;
  autoApprove?: boolean;
  connectors?: string[];
}

export interface ApiError {
  error: { message: string; code?: string; detail?: unknown };
}

export const VERSION = "0.1.0";
