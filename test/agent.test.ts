import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { Event, Message, PermissionDecision, PermissionReply } from "@yourcode/core";
import { MOCK_WRITE, fileExists, readProject, sandbox, waitFor } from "./helpers.ts";

function textOf(messages: Message[]): string {
  return messages
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

function toolParts(messages: Message[]) {
  return messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "tool");
}

/** Auto-answers every permission prompt with the given reply. */
function autoApprove(app: { subscribe: (fn: (event: Event) => void) => () => void; resolvePermission: (id: string, reply: PermissionReply, answer?: string) => boolean }, reply: PermissionReply, answer?: string) {
  return app.subscribe((event) => {
    if (event.type === "permission.requested") app.resolvePermission(event.request.id, reply, answer);
  });
}

test("a prompt streams a reply and persists both messages", async () => {
  const box = await sandbox();
  try {
    const session = await box.app.createSession({ title: "Smoke" });
    const events: Event[] = [];
    box.app.subscribe((event) => events.push(event));

    const result = await box.app.prompt(session.id, { text: "PLAN: add a health endpoint" });

    assert.match(result.text, /## Plan/);
    const messages = await box.app.messages(session.id);
    assert.equal(messages.length, 2);
    assert.equal(messages[0]!.role, "user");
    assert.equal(messages[1]!.role, "assistant");
    assert.ok(messages[1]!.usage && messages[1]!.usage.output > 0, "usage is recorded");
    assert.ok(events.some((event) => event.type === "message.completed"));
    assert.ok(events.some((event) => event.type === "session.idle"));
  } finally {
    await box.cleanup();
  }
});

test("the agent executes a tool call and writes the file", async () => {
  const box = await sandbox();
  try {
    const session = await box.app.createSession();
    const result = await box.app.prompt(session.id, { text: MOCK_WRITE("src/hello.ts", "export const hello = 1;\n") });

    assert.equal(await readProject(box.project, "src/hello.ts"), "export const hello = 1;\n");
    assert.match(result.text, /Done — the tool reported/);

    const messages = await box.app.messages(session.id);
    const tools = toolParts(messages);
    assert.equal(tools.length, 1);
    const part = tools[0]!;
    assert.equal(part.type === "tool" && part.name, "write");
    assert.equal(part.type === "tool" && part.state.status, "completed");
  } finally {
    await box.cleanup();
  }
});

test("write is blocked until the user approves, then applied", async () => {
  const box = await sandbox({ permissions: { default: "ask", rules: [] } });
  try {
    const session = await box.app.createSession();
    const requests: string[] = [];
    const unsubscribe = box.app.subscribe((event) => {
      if (event.type !== "permission.requested") return;
      requests.push(event.request.title);
      box.app.resolvePermission(event.request.id, "once");
    });

    await box.app.prompt(session.id, { text: MOCK_WRITE("approved.txt", "yes") });
    unsubscribe();

    assert.equal(requests.length, 1);
    assert.match(requests[0]!, /approved\.txt/);
    assert.equal(await readProject(box.project, "approved.txt"), "yes");
  } finally {
    await box.cleanup();
  }
});

test("rejecting the approval leaves the file untouched", async () => {
  const box = await sandbox({ permissions: { default: "ask", rules: [] } });
  try {
    const session = await box.app.createSession();
    const unsubscribe = autoApprove(box.app, "reject", "Not on my watch");
    await box.app.prompt(session.id, { text: MOCK_WRITE("denied.txt", "nope") });
    unsubscribe();

    assert.equal(await fileExists(path.join(box.project, "denied.txt")), false);
    const part = toolParts(await box.app.messages(session.id))[0]!;
    assert.equal(part.type === "tool" && part.state.status, "denied");
    assert.match(part.type === "tool" && part.state.status === "denied" ? part.state.reason : "", /Not on my watch/);
  } finally {
    await box.cleanup();
  }
});

test("'always' skips the prompt for a repeated identical call", async () => {
  const box = await sandbox({ permissions: { default: "ask", rules: [] } });
  try {
    let prompts = 0;
    const unsubscribe = box.app.subscribe((event) => {
      if (event.type !== "permission.requested") return;
      prompts++;
      box.app.resolvePermission(event.request.id, "always");
    });
    const session = await box.app.createSession();
    await box.app.prompt(session.id, { text: MOCK_WRITE("same.txt", "one") });
    await box.app.prompt(session.id, { text: MOCK_WRITE("same.txt", "two") });
    unsubscribe();
    assert.equal(prompts, 1);
    assert.equal(await readProject(box.project, "same.txt"), "two");
  } finally {
    await box.cleanup();
  }
});

test("plan mode refuses to write even when permissions allow it", async () => {
  const box = await sandbox({ permissions: { default: "allow", rules: [] } });
  try {
    const session = await box.app.createSession({ agent: "plan" });
    await box.app.prompt(session.id, { text: MOCK_WRITE("plan-should-not-write.txt", "x") });

    assert.equal(await fileExists(path.join(box.project, "plan-should-not-write.txt")), false);
    const part = toolParts(await box.app.messages(session.id))[0]!;
    assert.equal(part.type === "tool" && part.state.status, "denied");
  } finally {
    await box.cleanup();
  }
});

test("plan mode can run allowlisted commands but asks for anything else", async () => {
  const box = await sandbox();
  try {
    const session = await box.app.createSession({ agent: "plan" });
    await box.app.prompt(session.id, { text: `TOOL:${JSON.stringify({ name: "bash", input: { command: "ls -la" } })}` });
    let part = toolParts(await box.app.messages(session.id))[0]!;
    assert.equal(part.type === "tool" && part.state.status, "completed", "ls is allowlisted for plan mode");

    let prompts = 0;
    const unsubscribe = box.app.subscribe((event) => {
      if (event.type !== "permission.requested") return;
      prompts++;
      box.app.resolvePermission(event.request.id, "reject", "plan mode does not run tests");
    });
    await box.app.prompt(session.id, { text: `TOOL:${JSON.stringify({ name: "bash", input: { command: "npm test" } })}` });
    unsubscribe();
    assert.equal(prompts, 1, "npm test asks before running");
    const messages = await box.app.messages(session.id);
    part = toolParts(messages).at(-1)!;
    assert.equal(part.type === "tool" && part.state.status, "denied");
  } finally {
    await box.cleanup();
  }
});

test("abort stops a run and leaves the session idle", async () => {
  const box = await sandbox();
  try {
    const session = await box.app.createSession();
    const started = new Promise<void>((resolve) => {
      const unsubscribe = box.app.subscribe((event) => {
        if (event.type === "message.part.updated") {
          unsubscribe();
          resolve();
        }
      });
    });
    const running = box.app.prompt(session.id, { text: "PLAN: a very long plan please" });
    await started;
    assert.equal(box.app.isBusy(session.id), true);
    assert.equal(box.app.abort(session.id), true);
    await running;
    assert.equal(box.app.isBusy(session.id), false);
    const session2 = await box.app.getSession(session.id);
    assert.equal(session2?.status, "idle");
  } finally {
    await box.cleanup();
  }
});

test("revert restores the previous file contents and trims the transcript", async () => {
  const box = await sandbox();
  try {
    await fs.writeFile(path.join(box.project, "notes.md"), "original\n");
    const session = await box.app.createSession();
    await box.app.prompt(session.id, { text: MOCK_WRITE("notes.md", "changed\n") });
    assert.equal(await readProject(box.project, "notes.md"), "changed\n");

    const result = await box.app.revert(session.id);
    assert.equal(result.restored, 1);
    assert.equal(await readProject(box.project, "notes.md"), "original\n");
    const messages = await box.app.messages(session.id);
    assert.equal(messages.length, 1, "only the user message remains");
    assert.equal(messages[0]!.role, "user");
  } finally {
    await box.cleanup();
  }
});

test("a second prompt on a busy session is rejected", async () => {
  const box = await sandbox({ permissions: { default: "ask", rules: [] } });
  try {
    const session = await box.app.createSession();
    const first = box.app.prompt(session.id, { text: MOCK_WRITE("busy.txt", "one") });
    await waitFor(() => box.app.permissions.list().length === 1, 4000, "pending approval");
    await assert.rejects(() => box.app.prompt(session.id, { text: "second" }), /already running/);
    box.app.resolvePermission(box.app.permissions.list()[0]!.id, "once");
    await first;
  } finally {
    await box.cleanup();
  }
});

test("title is derived from the first user message", async () => {
  const box = await sandbox();
  try {
    const session = await box.app.createSession();
    const result = await box.app.prompt(session.id, { text: "please refactor the auth module to use sessions" });
    assert.equal(result.session.title, "Refactor the auth module to use sessions");
  } finally {
    await box.cleanup();
  }
});

test("usage and cost accumulate on the session", async () => {
  const box = await sandbox();
  try {
    const session = await box.app.createSession();
    const result = await box.app.prompt(session.id, { text: "hello" });
    assert.ok(result.session.tokens.input > 0);
    assert.ok(result.session.tokens.output > 0);
    assert.equal(result.session.cost, 0, "the mock model is free");
  } finally {
    await box.cleanup();
  }
});

test("messages survive a fresh App instance for the same project", async () => {
  const box = await sandbox();
  try {
    const session = await box.app.createSession();
    await box.app.prompt(session.id, { text: "PLAN: persistence" });
    await waitFor(async () => (await box.app.messages(session.id)).length === 2, 2000, "messages");

    const { App } = await import("@yourcode/core");
    const reloaded = await App.create({ directory: box.project, loadMcp: false });
    const messages = await reloaded.messages(session.id);
    assert.equal(messages.length, 2);
    assert.match(textOf(messages), /## Plan/);
    reloaded.dispose();
  } finally {
    await box.cleanup();
  }
});
