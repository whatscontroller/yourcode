import type {
  Bot,
  ComputerAction,
  ComputerState,
  ConnectorInfo,
  Event,
  Message,
  ModelInfo,
  PermissionReply,
  PermissionRequest,
  ProviderInfo,
  Session,
  Thread,
  ToolInfo,
  AgentConfig,
  AppConfig,
} from "@yourcode/protocol";

function resolve(): { base: string; token: string; directory: string } {
  const native = window.yourcode?.server;
  if (native?.url) return { base: native.url.replace(/\/$/, ""), token: native.token, directory: native.directory };
  const injected = window.__YOURCODE__;
  const base = injected?.url ?? (location.protocol.startsWith("http") ? location.origin : "");
  const token =
    injected?.token ?? new URLSearchParams(location.search).get("token") ?? localStorage.getItem("yourcode.token") ?? "";
  return { base, token, directory: "" };
}

export const server = resolve();

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${server.base}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${server.token}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body: unknown = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) {
    const message =
      (body as { error?: { message?: string } } | undefined)?.error?.message ?? `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }
  return body as T;
}

export interface ConfigPayload {
  config: AppConfig;
  sources: string[];
  agents: AgentConfig[];
  subagents: AgentConfig[];
  tools: ToolInfo[];
  directory: string;
  version: string;
}

export const api = {
  health: () => request<{ ok: boolean; version: string; directory: string }>("/api/health"),
  config: () => request<ConfigPayload>("/api/config"),
  updateConfig: (patch: Record<string, unknown>) =>
    request<{ config: AppConfig }>("/api/config", { method: "PATCH", body: JSON.stringify(patch) }),
  providers: () => request<{ providers: { info: ProviderInfo; models: ModelInfo[]; configured: boolean }[] }>("/api/providers"),
  models: () => request<{ models: ModelInfo[] }>("/api/models"),
  engines: () => request<{ engines: { claude: boolean; codex: boolean } }>("/api/engines"),
  credentials: () => request<{ credentials: { provider: string; hasKey: boolean; account?: string; updatedAt: number }[] }>("/api/auth"),
  saveKey: (provider: string, apiKey: string) =>
    request<{ ok: boolean }>("/api/auth", { method: "POST", body: JSON.stringify({ provider, apiKey }) }),
  removeKey: (provider: string) => request<{ ok: boolean }>(`/api/auth/${provider}`, { method: "DELETE" }),

  bots: () => request<{ bots: Bot[]; threads: Thread[] }>("/api/bots"),
  createBot: (input: Partial<Bot> & { name: string }) =>
    request<{ bot: Bot }>("/api/bots", { method: "POST", body: JSON.stringify(input) }),
  updateBot: (id: string, patch: Partial<Bot>) =>
    request<{ bot: Bot }>(`/api/bots/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteBot: (id: string) => request<{ ok: boolean }>(`/api/bots/${id}`, { method: "DELETE" }),
  threads: (botID: string) => request<{ threads: Thread[] }>(`/api/bots/${botID}/threads`),
  createThread: (botID: string, title?: string) =>
    request<{ thread: Thread }>(`/api/bots/${botID}/threads`, { method: "POST", body: JSON.stringify({ title }) }),
  thread: (id: string) => request<{ thread: Thread; session: Session; messages: Message[] }>(`/api/threads/${id}`),
  deleteThread: (id: string) => request<{ ok: boolean }>(`/api/threads/${id}`, { method: "DELETE" }),

  prompt: (botID: string, text: string, threadID?: string) =>
    request<{ accepted: boolean }>(`/api/bots/${botID}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text, threadID }),
    }),
  session: (id: string) => request<{ session: Session; messages: Message[] }>(`/api/sessions/${id}`),
  abort: (sessionID: string) => request<{ aborted: boolean }>(`/api/sessions/${sessionID}/abort`, { method: "POST" }),
  revert: (sessionID: string, messageID?: string) =>
    request<{ restored: number; removed: number }>(`/api/sessions/${sessionID}/revert`, {
      method: "POST",
      body: JSON.stringify({ messageID }),
    }),
  compact: (sessionID: string) =>
    request<{ removed: number }>(`/api/sessions/${sessionID}/compact`, { method: "POST" }),

  permissions: () => request<{ permissions: PermissionRequest[] }>("/api/permissions"),
  resolvePermission: (id: string, reply: PermissionReply, answer?: string) =>
    request<{ ok: boolean }>(`/api/permissions/${id}`, { method: "POST", body: JSON.stringify({ reply, answer }) }),

  connectors: () => request<{ connectors: ConnectorInfo[] }>("/api/connectors"),
  connectConnector: (id: string, token: string) =>
    request<{ connector: ConnectorInfo }>(`/api/connectors/${id}/connect`, {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  disconnectConnector: (id: string) =>
    request<{ ok: boolean }>(`/api/connectors/${id}/disconnect`, { method: "POST" }),

  computer: () => request<{ computer: ComputerState }>("/api/computer"),
  computerAction: (action: ComputerAction) =>
    request<{ result: { ok: boolean; detail: string }; computer: ComputerState }>("/api/computer", {
      method: "POST",
      body: JSON.stringify(action),
    }),

  files: (path = ".") => request<{ files: { name: string; path: string; type: "dir" | "file" }[] }>(`/api/files?path=${encodeURIComponent(path)}`),
  file: (path: string) => request<{ path: string; content: string; size: number }>(`/api/file?path=${encodeURIComponent(path)}`),
  mcp: () => request<{ servers: { name: string; tools: number; error?: string }[] }>("/api/mcp"),
  tools: () => request<{ tools: ToolInfo[] }>("/api/tools"),
  git: () => request<{ git?: { branch?: string; status?: string; recent?: string } }>("/api/git"),
};

export function subscribe(onEvent: (event: Event) => void, onStatus?: (connected: boolean) => void): () => void {
  const url = `${server.base}/api/event?token=${encodeURIComponent(server.token)}`;
  let source: EventSource | undefined;
  let closed = false;
  let retry = 0;

  const connect = () => {
    if (closed) return;
    source = new EventSource(url);
    source.onopen = () => {
      retry = 0;
      onStatus?.(true);
    };
    source.onmessage = (message) => {
      try {
        onEvent(JSON.parse(message.data) as Event);
      } catch {
        // ignore malformed frames
      }
    };
    source.onerror = () => {
      onStatus?.(false);
      source?.close();
      if (closed) return;
      retry = Math.min(retry + 1, 6);
      setTimeout(connect, 400 * retry);
    };
  };
  connect();

  return () => {
    closed = true;
    source?.close();
  };
}
