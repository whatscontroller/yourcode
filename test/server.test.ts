import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createServer, type RunningServer } from "@yourcode/server";
import { MOCK_WRITE, fileExists, readProject, sandbox, waitFor, type Sandbox } from "./helpers.ts";

interface Harness {
  box: Sandbox;
  server: RunningServer;
  api<T = any>(pathname: string, init?: RequestInit & { token?: string | null }): Promise<{ status: number; body: T }>;
  close(): Promise<void>;
}

async function harness(config: Record<string, unknown> = {}): Promise<Harness> {
  const box = await sandbox(config);
  const server = await createServer({ app: box.app, port: 0, silent: true, token: "test-token" });
  return {
    box,
    server,
    async api<T>(pathname: string, init: RequestInit & { token?: string | null } = {}) {
      const { token = "test-token", headers, ...rest } = init;
      const response = await fetch(server.url + pathname, {
        ...rest,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(headers as Record<string, string>),
        },
      });
      const text = await response.text();
      return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T };
    },
    async close() {
      await server.close();
      await box.cleanup();
    },
  };
}

test("the API rejects requests without the server token", async () => {
  const h = await harness();
  try {
    const unauthorised = await h.api("/api/sessions", { token: null });
    assert.equal(unauthorised.status, 401);
    assert.equal(unauthorised.body.error.code, "unauthorized");

    const wrong = await h.api("/api/sessions", { token: "nope" });
    assert.equal(wrong.status, 401);

    const health = await h.api("/api/health", { token: null });
    assert.equal(health.status, 200, "health is public for process supervision");
    assert.equal(health.body.ok, true);
    assert.equal(health.body.version, "0.1.0");
  } finally {
    await h.close();
  }
});

test("sessions can be created, prompted and read back over HTTP", async () => {
  const h = await harness();
  try {
    const created = await h.api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "API session" }) });
    assert.equal(created.status, 201);
    const sessionID = created.body.session.id as string;

    const prompt = await h.api(`/api/sessions/${sessionID}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text: "PLAN: ship it" }),
    });
    assert.equal(prompt.status, 202);

    await waitFor(
      async () => {
        const read = await h.api(`/api/sessions/${sessionID}`);
        // The assistant message is created before its text finishes streaming,
        // so also require the session to be idle (set only after the stream ends).
        return read.body.messages.length === 2 && read.body.session.status === "idle";
      },
      8000,
      "assistant reply",
    );

    const read = await h.api(`/api/sessions/${sessionID}`);
    assert.equal(read.body.session.id, sessionID);
    assert.match(read.body.messages[1].parts.map((part: { text?: string }) => part.text ?? "").join(""), /## Plan/);

    const listed = await h.api("/api/sessions");
    assert.equal(listed.body.sessions.length, 1);

    const patched = await h.api(`/api/sessions/${sessionID}`, { method: "PATCH", body: JSON.stringify({ title: "Renamed" }) });
    assert.equal(patched.body.session.title, "Renamed");

    const removed = await h.api(`/api/sessions/${sessionID}`, { method: "DELETE" });
    assert.equal(removed.body.ok, true);
    assert.equal((await h.api(`/api/sessions/${sessionID}`)).status, 404);
  } finally {
    await h.close();
  }
});

test("prompt validation rejects empty text and unknown sessions", async () => {
  const h = await harness();
  try {
    const session = await h.api("/api/sessions", { method: "POST", body: JSON.stringify({}) });
    const id = session.body.session.id;

    assert.equal((await h.api(`/api/sessions/${id}/prompt`, { method: "POST", body: JSON.stringify({ text: "  " }) })).status, 400);
    assert.equal((await h.api("/api/sessions/ses_missing/prompt", { method: "POST", body: JSON.stringify({ text: "hi" }) })).status, 404);
    assert.equal((await h.api("/api/nope")).status, 404);
  } finally {
    await h.close();
  }
});

test("permission requests are exposed and can be approved over HTTP", async () => {
  const h = await harness({ permissions: { default: "ask", rules: [] } });
  try {
    const session = await h.api("/api/sessions", { method: "POST", body: JSON.stringify({}) });
    const id = session.body.session.id as string;

    await h.api(`/api/sessions/${id}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text: MOCK_WRITE("http-approval.txt", "written over http") }),
    });

    await waitFor(async () => (await h.api("/api/permissions")).body.permissions.length === 1, 8000, "permission request");
    const pending = (await h.api("/api/permissions")).body.permissions[0];
    assert.equal(pending.tool, "write");
    assert.match(pending.title, /http-approval\.txt/);

    const resolved = await h.api(`/api/permissions/${pending.id}`, { method: "POST", body: JSON.stringify({ reply: "once" }) });
    assert.equal(resolved.body.ok, true);

    await waitFor(async () => fileExists(path.join(h.box.project, "http-approval.txt")), 8000, "file write");
    assert.equal(await readProject(h.box.project, "http-approval.txt"), "written over http");

    const again = await h.api(`/api/permissions/${pending.id}`, { method: "POST", body: JSON.stringify({ reply: "once" }) });
    assert.equal(again.status, 404, "a resolved request cannot be replayed");
  } finally {
    await h.close();
  }
});

test("the event stream broadcasts session and message events", async () => {
  const h = await harness();
  const controller = new AbortController();
  try {
    const stream = await fetch(`${h.server.url}/api/event?token=test-token`, { signal: controller.signal });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);

    const events: { type: string }[] = [];
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const pump = (async () => {
      while (events.length < 40) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const line = frame.split("\n").find((entry) => entry.startsWith("data: "));
          if (!line) continue;
          events.push(JSON.parse(line.slice(6)));
        }
      }
    })();

    await waitFor(() => events.some((event) => event.type === "server.connected"), 4000, "connected event");

    const session = await h.api("/api/sessions", { method: "POST", body: JSON.stringify({}) });
    const id = session.body.session.id as string;
    await h.api(`/api/sessions/${id}/prompt`, { method: "POST", body: JSON.stringify({ text: "hello there" }) });

    // session.idle is emitted last, after message.completed — waiting for it
    // guarantees the full ordered event stream has been delivered.
    await waitFor(() => events.some((event) => event.type === "session.idle"), 8000, "session.idle");
    assert.ok(events.some((event) => event.type === "session.created"));
    assert.ok(events.some((event) => event.type === "message.completed"));
    controller.abort();
    await pump.catch(() => undefined);
  } finally {
    controller.abort();
    await h.close();
  }
});

test("bots, threads and bot prompts work through the API", async () => {
  const h = await harness();
  try {
    const roster = await h.api("/api/bots");
    assert.ok(roster.body.bots.length >= 3, "seed roster is present");

    const created = await h.api("/api/bots", { method: "POST", body: JSON.stringify({ name: "Nova", model: "mock/yourcode-1", agent: "build" }) });
    assert.equal(created.status, 201);
    const botID = created.body.bot.id as string;

    const thread = await h.api(`/api/bots/${botID}/threads`, { method: "POST", body: JSON.stringify({ title: "Hello" }) });
    assert.equal(thread.status, 201);
    const threadID = thread.body.thread.id as string;

    const prompt = await h.api(`/api/bots/${botID}/prompt`, { method: "POST", body: JSON.stringify({ text: "say hi", threadID }) });
    assert.equal(prompt.status, 202);

    await waitFor(async () => (await h.api(`/api/threads/${threadID}`)).body.messages.length >= 2, 8000, "bot reply");
    const read = await h.api(`/api/threads/${threadID}`);
    assert.equal(read.body.thread.id, threadID);
    assert.equal(read.body.session.model, "mock/yourcode-1");

    const threads = await h.api(`/api/bots/${botID}/threads`);
    assert.equal(threads.body.threads.length, 1);

    assert.equal((await h.api(`/api/threads/${threadID}`, { method: "DELETE" })).body.ok, true);
    assert.equal((await h.api(`/api/bots/${botID}`, { method: "DELETE" })).body.ok, true);
    assert.equal((await h.api(`/api/threads/${threadID}`)).status, 404);
  } finally {
    await h.close();
  }
});

test("config, tools, models and providers are inspectable", async () => {
  const h = await harness();
  try {
    const config = await h.api("/api/config");
    assert.equal(config.body.config.model, "mock/yourcode-1");
    assert.ok(config.body.agents.some((agent: { name: string }) => agent.name === "build"));
    assert.ok(config.body.tools.some((tool: { name: string }) => tool.name === "bash"));

    const models = await h.api("/api/models");
    assert.ok(models.body.models.some((model: { id: string }) => model.id === "mock/yourcode-1"));

    const providers = await h.api("/api/providers");
    assert.ok(providers.body.providers.some((provider: { info: { id: string } }) => provider.info.id === "mock"));

    const patched = await h.api("/api/config", { method: "PATCH", body: JSON.stringify({ theme: "daylight" }) });
    assert.equal(patched.body.config.theme, "daylight");

    const auth = await h.api("/api/auth", { method: "POST", body: JSON.stringify({ provider: "openai", apiKey: "sk-test" }) });
    assert.equal(auth.body.ok, true);
    const stored = await h.api("/api/auth");
    assert.ok(stored.body.credentials.some((credential: { provider: string }) => credential.provider === "openai"));
  } finally {
    await h.close();
  }
});

test("the built desktop UI is served with the token injected", async () => {
  const dist = path.resolve("apps/desktop/dist/index.html");
  if (!(await fileExists(dist))) {
    return; // the UI has not been built in this checkout
  }
  const h = await harness();
  try {
    const response = await fetch(h.server.url + "/");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/);
    const html = await response.text();
    assert.match(html, /window\.__YOURCODE__/);
    assert.match(html, /YourCode/);
  } finally {
    await h.close();
  }
});

test("file browsing stays inside the project", async () => {
  const h = await harness();
  try {
    await fs.writeFile(path.join(h.box.project, "index.ts"), "export {};\n");
    const inside = await h.api("/api/files?path=.");
    assert.equal(inside.status, 200);
    assert.ok(inside.body.files.some((entry: { name: string }) => entry.name === "index.ts"));

    const escape = await h.api("/api/files?path=../../..");
    assert.equal(escape.status, 403);
  } finally {
    await h.close();
  }
});
