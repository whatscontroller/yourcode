import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { createReadStream } from "node:fs";
import crypto from "node:crypto";
import type { Event, PermissionReply, PromptRequest } from "@yourcode/protocol";
import { VERSION } from "@yourcode/protocol";
import { App } from "@yourcode/core";
import { createLogger } from "@yourcode/core";

const log = createLogger("server");

export interface ServerOptions {
  directory?: string;
  port?: number;
  hostname?: string;
  token?: string;
  /** serve the built desktop UI when present */
  staticDir?: string;
  app?: App;
  silent?: boolean;
}

export interface RunningServer {
  app: App;
  server: http.Server;
  port: number;
  hostname: string;
  token: string;
  url: string;
  close(): Promise<void>;
}

type Handler = (context: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  body: <T = unknown>() => Promise<T>;
}) => Promise<void> | void;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

function route(method: string, pattern: string, handler: Handler): Route {
  const keys: string[] = [];
  const source = pattern.replace(/:([A-Za-z0-9_]+)/g, (_, key: string) => {
    keys.push(key);
    return "([^/]+)";
  });
  return { method, pattern: new RegExp(`^${source}$`), keys, handler };
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function error(res: http.ServerResponse, status: number, message: string, code?: string): void {
  json(res, status, { error: { message, code } });
}

async function readBody(req: http.IncomingMessage, limit = 8 * 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve(undefined);
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch (parseError) {
        reject(new Error(`Invalid JSON body: ${String(parseError)}`));
      }
    });
    req.on("error", reject);
  });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

export async function createServer(options: ServerOptions = {}): Promise<RunningServer> {
  const app = options.app ?? (await App.create({ directory: options.directory }));
  const token = options.token ?? process.env.YOURCODE_TOKEN ?? crypto.randomBytes(24).toString("hex");
  const hostname = options.hostname ?? "127.0.0.1";
  const startedAt = Date.now();
  const routes: Route[] = [];

  const add = (method: string, pattern: string, handler: Handler) => routes.push(route(method, pattern, handler));

  add("GET", "/api/health", ({ res }) => {
    json(res, 200, {
      ok: true,
      version: VERSION,
      directory: app.directory,
      uptime: Date.now() - startedAt,
      sessions: undefined,
    });
  });

  add("GET", "/api/config", async ({ res }) => {
    json(res, 200, {
      config: sanitizeConfig(app.config),
      sources: app.sources(),
      agents: app.agentList(),
      subagents: app.subagents(),
      tools: await app.toolsInfo(),
      directory: app.directory,
      version: VERSION,
    });
  });

  add("PATCH", "/api/config", async ({ res, body }) => {
    const patch = await body<Record<string, unknown>>();
    const config = await app.updateConfig(patch ?? {});
    json(res, 200, { config: sanitizeConfig(config) });
  });

  add("GET", "/api/providers", async ({ res }) => {
    json(res, 200, { providers: await app.providers() });
  });

  add("GET", "/api/models", async ({ res }) => {
    json(res, 200, { models: await app.models() });
  });

  add("GET", "/api/engines", ({ res }) => {
    json(res, 200, { engines: app.engines() });
  });

  add("GET", "/api/tools", async ({ res }) => {
    json(res, 200, { tools: await app.toolsInfo() });
  });

  add("GET", "/api/git", async ({ res }) => {
    json(res, 200, { git: await app.git() });
  });

  /* ---------------- credentials ---------------- */

  add("GET", "/api/auth", async ({ res }) => {
    json(res, 200, { credentials: await app.auth.list() });
  });

  add("POST", "/api/auth", async ({ res, body }) => {
    const input = (await body<{ provider?: string; apiKey?: string }>()) ?? {};
    if (!input.provider || !input.apiKey?.trim()) return error(res, 400, "provider and apiKey are required");
    await app.auth.set(input.provider, { apiKey: input.apiKey.trim() });
    json(res, 200, { ok: true, provider: input.provider });
  });

  add("DELETE", "/api/auth/:provider", async ({ res, params }) => {
    await app.auth.remove(params.provider);
    json(res, 200, { ok: true });
  });

  /* ---------------- sessions ---------------- */

  add("GET", "/api/sessions", async ({ res }) => {
    json(res, 200, { sessions: await app.listSessions() });
  });

  add("POST", "/api/sessions", async ({ res, body }) => {
    const input = (await body<{ title?: string; agent?: string; model?: string }>()) ?? {};
    const session = await app.createSession(input);
    json(res, 201, { session });
  });

  add("GET", "/api/sessions/:id", async ({ res, params }) => {
    const session = await app.getSession(params.id);
    if (!session) return error(res, 404, "Session not found");
    json(res, 200, { session, messages: await app.messages(params.id) });
  });

  add("PATCH", "/api/sessions/:id", async ({ res, params, body }) => {
    const patch = (await body<Record<string, unknown>>()) ?? {};
    const session = await app.updateSession(params.id, patch);
    if (!session) return error(res, 404, "Session not found");
    json(res, 200, { session });
  });

  add("DELETE", "/api/sessions/:id", async ({ res, params }) => {
    await app.deleteSession(params.id);
    json(res, 200, { ok: true });
  });

  add("POST", "/api/sessions/:id/prompt", async ({ res, params, body }) => {
    const request = (await body<PromptRequest>()) ?? ({} as PromptRequest);
    if (!request.text?.trim()) return error(res, 400, "text is required");
    const session = await app.getSession(params.id);
    if (!session) return error(res, 404, "Session not found");
    if (app.isBusy(params.id)) return error(res, 409, "Session is already running");
    void app.prompt(params.id, request).catch((promptError) => {
      log.warn("prompt error", String(promptError));
    });
    json(res, 202, { accepted: true, sessionID: params.id });
  });

  add("POST", "/api/sessions/:id/abort", ({ res, params }) => {
    json(res, 200, { aborted: app.abort(params.id) });
  });

  add("POST", "/api/sessions/:id/revert", async ({ res, params, body }) => {
    const input = (await body<{ messageID?: string }>()) ?? {};
    const result = await app.revert(params.id, input.messageID);
    json(res, 200, result);
  });

  add("POST", "/api/sessions/:id/compact", async ({ res, params }) => {
    const removed = await app.compact(params.id);
    json(res, 200, { removed });
  });

  add("GET", "/api/sessions/:id/todos", async ({ res, params }) => {
    json(res, 200, { todos: await app.todos(params.id) });
  });

  /* ---------------- permissions ---------------- */

  add("GET", "/api/permissions", ({ res }) => {
    json(res, 200, { permissions: app.permissions.list() });
  });

  add("POST", "/api/permissions/:id", async ({ res, params, body }) => {
    const input = (await body<{ reply?: PermissionReply; answer?: string }>()) ?? {};
    const reply = input.reply ?? "once";
    const ok = app.resolvePermission(params.id, reply, input.answer);
    if (!ok) return error(res, 404, "Permission request not found or already resolved");
    json(res, 200, { ok: true });
  });

  /* ---------------- bots ---------------- */

  add("GET", "/api/bots", async ({ res }) => {
    json(res, 200, { bots: await app.bots(), threads: await app.threads() });
  });

  add("POST", "/api/bots", async ({ res, body }) => {
    const input = (await body<{ name: string }>()) ?? ({ name: "" } as { name: string });
    if (!input.name?.trim()) return error(res, 400, "name is required");
    const bot = await app.createBot(input);
    json(res, 201, { bot });
  });

  add("PATCH", "/api/bots/:id", async ({ res, params, body }) => {
    const patch = (await body<Record<string, unknown>>()) ?? {};
    const bot = await app.updateBot(params.id, patch);
    if (!bot) return error(res, 404, "Bot not found");
    json(res, 200, { bot });
  });

  add("DELETE", "/api/bots/:id", async ({ res, params }) => {
    const ok = await app.deleteBot(params.id);
    json(res, 200, { ok });
  });

  add("GET", "/api/bots/:id/threads", async ({ res, params }) => {
    json(res, 200, { threads: await app.threads(params.id) });
  });

  add("POST", "/api/bots/:id/threads", async ({ res, params, body }) => {
    const input = (await body<{ title?: string }>()) ?? {};
    const thread = await app.createThread(params.id, input.title);
    json(res, 201, { thread });
  });

  add("POST", "/api/bots/:id/prompt", async ({ res, params, body }) => {
    const request = (await body<PromptRequest & { threadID?: string }>()) ?? ({} as PromptRequest);
    if (!request.text?.trim()) return error(res, 400, "text is required");
    void app.botPrompt(params.id, request).catch((promptError) => {
      log.warn("bot prompt error", String(promptError));
    });
    json(res, 202, { accepted: true });
  });

  add("GET", "/api/threads/:id", async ({ res, params }) => {
    const thread = await app.thread(params.id);
    if (!thread) return error(res, 404, "Thread not found");
    const session = await app.getSession(thread.sessionID);
    json(res, 200, { thread, session, messages: session ? await app.messages(session.id) : [] });
  });

  add("DELETE", "/api/threads/:id", async ({ res, params }) => {
    json(res, 200, { ok: await app.deleteThread(params.id) });
  });

  /* ---------------- connectors ---------------- */

  add("GET", "/api/connectors", ({ res }) => {
    json(res, 200, { connectors: app.connectorsList() });
  });

  add("POST", "/api/connectors/:id/connect", async ({ res, params, body }) => {
    const input = (await body<{ token?: string }>()) ?? {};
    if (!input.token?.trim()) return error(res, 400, "token is required");
    const connector = await app.connectConnector(params.id, input.token.trim());
    json(res, 200, { connector });
  });

  add("POST", "/api/connectors/:id/disconnect", async ({ res, params }) => {
    await app.disconnectConnector(params.id);
    json(res, 200, { ok: true });
  });

  add("POST", "/api/connectors/:id/call", async ({ res, params, body }) => {
    const input = (await body<{ action: string; input?: Record<string, unknown> }>()) ?? ({ action: "" } as { action: string });
    if (!input.action) return error(res, 400, "action is required");
    const controller = new AbortController();
    const output = await app.connectors.call(params.id, input.action, input.input ?? {}, controller.signal);
    json(res, 200, { output });
  });

  /* ---------------- computer ---------------- */

  add("GET", "/api/computer", ({ res }) => {
    json(res, 200, { computer: app.computerState() });
  });

  add("POST", "/api/computer", async ({ res, body }) => {
    const action = (await body<Record<string, unknown>>()) ?? {};
    const result = await app.computerAct(action as never);
    json(res, 200, { result, computer: app.computerState() });
  });

  /* ---------------- files ---------------- */

  add("GET", "/api/files", async ({ res, query }) => {
    const relative = query.get("path") ?? ".";
    const target = path.resolve(app.directory, relative);
    if (!target.startsWith(app.directory)) return error(res, 403, "Path escapes the project");
    const entries = await fs.readdir(target, { withFileTypes: true });
    const files = entries
      .filter((entry) => !entry.name.startsWith(".git"))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .slice(0, 400)
      .map((entry) => ({
        name: entry.name,
        path: path.relative(app.directory, path.join(target, entry.name)),
        type: entry.isDirectory() ? "dir" : "file",
      }));
    json(res, 200, { files });
  });

  add("GET", "/api/file", async ({ res, query }) => {
    const relative = query.get("path");
    if (!relative) return error(res, 400, "path is required");
    const target = path.resolve(app.directory, relative);
    if (!target.startsWith(app.directory)) return error(res, 403, "Path escapes the project");
    const info = await fs.stat(target).catch(() => undefined);
    if (!info || !info.isFile()) return error(res, 404, "File not found");
    if (info.size > 1_500_000) return error(res, 413, "File too large");
    const content = await fs.readFile(target, "utf8");
    json(res, 200, { path: relative, content, size: info.size });
  });

  /* ---------------- mcp ---------------- */

  add("GET", "/api/mcp", ({ res }) => {
    json(res, 200, { servers: app.mcpStatus() });
  });

  add("POST", "/api/mcp/connect", async ({ res }) => {
    await app.connectMcp();
    json(res, 200, { servers: app.mcpStatus() });
  });

  /* ---------------- events (SSE) ---------------- */

  add("GET", "/api/event", async ({ req, res }) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`retry: 1500\n\n`);
    const send = (event: Event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    send({ type: "server.connected", version: VERSION, directory: app.directory });
    for (const request of app.permissions.list()) send({ type: "permission.requested", request });
    const unsubscribe = app.subscribe(send);
    const heartbeat = setInterval(() => send({ type: "server.heartbeat", at: Date.now() }), 20_000);
    const close = () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    };
    req.on("close", close);
    req.on("error", close);
  });

  /* ---------------- static UI ---------------- */

  const staticDir = options.staticDir ?? (await findStaticDir());
  const serveStatic = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    if (!staticDir) return false;
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    const target = path.join(staticDir, pathname);
    if (!target.startsWith(staticDir)) return false;
    const info = await fs.stat(target).catch(() => undefined);
    if (!info?.isFile()) {
      if (pathname.includes(".")) return false;
      const index = path.join(staticDir, "index.html");
      const html = await fs.readFile(index, "utf8").catch(() => undefined);
      if (!html) return false;
      res.writeHead(200, { "Content-Type": MIME[".html"]! });
      res.end(injectToken(html, token));
      return true;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(target)] ?? "application/octet-stream" });
    if (path.extname(target) === ".html") {
      res.end(injectToken(await fs.readFile(target, "utf8"), token));
    } else {
      createReadStream(target).pipe(res);
    }
    return true;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin ?? "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Vary", "Origin");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const isApi = url.pathname.startsWith("/api/");
    if (isApi) {
      const provided =
        req.headers.authorization?.replace(/^Bearer\s+/i, "") ??
        url.searchParams.get("token") ??
        (req.headers["x-yourcode-token"] as string | undefined);
      if (url.pathname !== "/api/health" && provided !== token) {
        return error(res, 401, "Unauthorized. Pass the server token.", "unauthorized");
      }
    }

    if (!isApi && req.method === "GET") {
      if (await serveStatic(req, res)) return;
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }

    for (const entry of routes) {
      if (entry.method !== req.method) continue;
      const match = entry.pattern.exec(url.pathname);
      if (!match) continue;
      const params: Record<string, string> = {};
      entry.keys.forEach((key, index) => {
        params[key] = decodeURIComponent(match[index + 1] ?? "");
      });
      try {
        await entry.handler({ req, res, params, query: url.searchParams, body: <T>() => readBody(req) as Promise<T> });
      } catch (handlerError) {
        const message = handlerError instanceof Error ? handlerError.message : String(handlerError);
        log.error(`${req.method} ${url.pathname} failed`, message);
        if (!res.headersSent) error(res, 500, message);
        else res.end();
      }
      return;
    }

    error(res, 404, `No route for ${req.method} ${url.pathname}`, "not_found");
  });

  const port = options.port ?? 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${hostname}:${actualPort}`;
  if (!options.silent) {
    log.info(`listening on ${url}`);
    process.stdout.write(`YOURCODE_SERVER ${JSON.stringify({ url, token, directory: app.directory })}\n`);
  }

  return {
    app,
    server,
    port: actualPort,
    hostname,
    token,
    url,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      app.dispose();
      await app.flush();
    },
  };
}

function injectToken(html: string, token: string): string {
  const script = `<script>window.__YOURCODE__=${JSON.stringify({ token })};</script>`;
  return html.includes("</head>") ? html.replace("</head>", `${script}\n</head>`) : script + html;
}

function sanitizeConfig(config: unknown): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(config)) as {
    providers?: Record<string, { apiKey?: string }>;
    connectors?: Record<string, { token?: string }>;
  };
  for (const provider of Object.values(clone.providers ?? {})) {
    if (provider.apiKey) provider.apiKey = "••••";
  }
  for (const connector of Object.values(clone.connectors ?? {})) {
    if (connector.token) connector.token = "••••";
  }
  return clone as Record<string, unknown>;
}

async function findStaticDir(): Promise<string | undefined> {
  const candidates = [
    path.resolve(process.cwd(), "apps/desktop/dist"),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../apps/desktop/dist"),
  ];
  for (const candidate of candidates) {
    const info = await fs.stat(candidate).catch(() => undefined);
    if (info?.isDirectory()) return candidate;
  }
  return undefined;
}
