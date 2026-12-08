import type { ModelInfo, ProviderInfo, Usage } from "@yourcode/protocol";

export type ModelPart =
  | { type: "text"; text: string }
  | { type: "image"; mime: string; data: string }
  | { type: "reasoning"; text: string; signature?: string }
  | { type: "tool-call"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool-result"; id: string; name: string; output: string; isError?: boolean };

export interface ModelMessage {
  role: "user" | "assistant" | "tool";
  parts: ModelPart[];
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderRequest {
  model: ModelInfo;
  system: string[];
  messages: ModelMessage[];
  tools: ToolSchema[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  apiKey?: string;
  baseURL?: string;
  headers?: Record<string, string>;
  /** working directory for CLI engines */
  cwd?: string;
  /** extra provider-specific body fields */
  options?: Record<string, unknown>;
}

export type ProviderEvent =
  | { type: "text-delta"; text: string }
  | { type: "reasoning-delta"; text: string }
  | { type: "reasoning-signature"; signature: string }
  | { type: "tool-call"; id: string; name: string; input: Record<string, unknown> }
  /** A tool the engine executed itself (CLI engines) — rendered, not executed. */
  | { type: "activity"; name: string; input: Record<string, unknown>; output?: string; title?: string }
  | { type: "usage"; usage: Usage }
  | { type: "finish"; reason: "stop" | "tool_calls" | "length" | "content_filter" | "error" }
  | { type: "error"; message: string };

export interface Provider {
  readonly info: ProviderInfo;
  models(request: { apiKey?: string; baseURL?: string; headers?: Record<string, string> }): Promise<ModelInfo[]>;
  stream(request: ProviderRequest): AsyncGenerator<ProviderEvent>;
}

export interface ProviderEnv {
  apiKey?: string;
  baseURL?: string;
  headers?: Record<string, string>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export function joinURL(base: string, suffix: string): string {
  return `${base.replace(/\/+$/, "")}/${suffix.replace(/^\/+/, "")}`;
}

export async function* readErrorBody(response: Response): AsyncGenerator<ProviderEvent> {
  let detail = "";
  try {
    detail = await response.text();
  } catch {
    // ignore
  }
  let message = `HTTP ${response.status} ${response.statusText}`;
  try {
    const parsed = JSON.parse(detail) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === "string") message = parsed.error;
    else if (parsed.error?.message) message = parsed.error.message;
    else if (parsed.message) message = parsed.message;
  } catch {
    if (detail.trim()) message = `${message}: ${detail.slice(0, 400)}`;
  }
  yield { type: "error", message };
  yield { type: "finish", reason: "error" };
}

export function normalizeBaseURL(base: string | undefined, fallback: string): string {
  return (base ?? fallback).replace(/\/+$/, "");
}
