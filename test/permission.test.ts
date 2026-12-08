import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PERMISSIONS, PermissionManager, evaluate, type PermissionDecision } from "@yourcode/core";

test("evaluate falls back to the configured default", () => {
  assert.equal(evaluate({ default: "ask", rules: [] }, "bash", "command", ["npm test"]).action, "ask");
  assert.equal(evaluate({ default: "deny", rules: [] }, "read", "read", ["src/a.ts"]).action, "deny");
  assert.equal(evaluate(undefined, "read", "read", ["src/a.ts"]).action, "ask");
});

test("evaluate matches tool rules and glob patterns", () => {
  const config = { default: "ask" as const, rules: [{ permission: "bash", pattern: "git status*", action: "allow" as const }] };
  assert.equal(evaluate(config, "bash", "command", ["git status --short"]).action, "allow");
  assert.equal(evaluate(config, "bash", "command", ["git push"]).action, "ask");
  assert.equal(evaluate(config, "read", "read", ["git status"]).action, "ask");
});

test("the last matching rule wins", () => {
  const config = {
    default: "ask" as const,
    rules: [
      { permission: "bash", pattern: "*", action: "allow" as const },
      { permission: "bash", pattern: "rm *", action: "deny" as const },
    ],
  };
  assert.equal(evaluate(config, "bash", "command", ["npm test"]).action, "allow");
  assert.equal(evaluate(config, "bash", "command", ["rm -rf build"]).action, "deny");
});

test("protected paths are denied for writes even when a rule allows them", () => {
  const config = { ...DEFAULT_PERMISSIONS, rules: [{ permission: "write", pattern: "*", action: "allow" as const }] };
  const denied = evaluate(config, "write", "write", [".env"]);
  assert.equal(denied.action, "deny");
  assert.match(denied.reason ?? "", /protected path/);
  assert.equal(evaluate(config, "write", "write", ["src/index.ts"]).action, "allow");
  assert.equal(evaluate(config, "write", "write", [".git/config"]).action, "deny");
});

test("deniedCommands block catastrophic shell commands", () => {
  const result = evaluate(DEFAULT_PERMISSIONS, "bash", "command", ["rm -rf / --no-preserve-root"]);
  assert.equal(result.action, "deny");
  assert.match(result.reason ?? "", /denied pattern/);
  assert.equal(evaluate(DEFAULT_PERMISSIONS, "bash", "command", ["npm test"]).action, "ask");
});

test("PermissionManager emits a request and resolves a decision", async () => {
  const seen: string[] = [];
  const resolved: string[] = [];
  const manager = new PermissionManager(
    (request) => seen.push(request.id),
    (id, decision) => resolved.push(`${id}:${decision.reply}`),
  );

  const pending = manager.ask({
    sessionID: "ses_1",
    messageID: "msg_1",
    callID: "call_1",
    tool: "bash",
    kind: "command",
    patterns: ["npm test"],
    title: "Run npm test",
    input: { command: "npm test" },
  });

  const [request] = manager.list();
  assert.ok(request, "request is pending");
  assert.equal(request.tool, "bash");
  assert.equal(seen.length, 1);
  assert.equal(manager.resolve(request.id, { reply: "once", at: Date.now() }), true);
  assert.equal(manager.resolve(request.id, { reply: "once", at: Date.now() }), false, "second resolve is a no-op");

  const decision = await pending;
  assert.equal(decision.reply, "once");
  assert.deepEqual(manager.list(), []);
  assert.equal(resolved.length, 1);
});

test("reply 'always' grants future calls with the same signature", async () => {
  const manager = new PermissionManager(() => {}, () => {});
  const input = {
    sessionID: "ses_1",
    messageID: "msg_1",
    callID: "call_1",
    tool: "bash",
    kind: "command" as const,
    patterns: ["npm test"],
    title: "Run npm test",
    input: { command: "npm test" },
  };

  assert.equal(manager.isAlwaysAllowed("ses_1", "bash", ["npm test"]), false);
  const pending = manager.ask(input);
  manager.resolve(manager.list()[0]!.id, { reply: "always", at: Date.now() });
  await pending;
  assert.equal(manager.isAlwaysAllowed("ses_1", "bash", ["npm test"]), true);
  assert.equal(manager.isAlwaysAllowed("ses_2", "bash", ["npm test"]), false, "grants are per session");
});

test("rejectAll unblocks every pending request for a session", async () => {
  const manager = new PermissionManager(() => {}, () => {});
  const make = (sessionID: string, command: string) =>
    manager.ask({
      sessionID,
      messageID: "msg_1",
      callID: command,
      tool: "bash",
      kind: "command",
      patterns: [command],
      title: command,
      input: { command },
    });

  const a = make("ses_1", "npm test");
  const b = make("ses_1", "npm run build");
  const c = make("ses_2", "ls");

  manager.rejectAll("ses_1", "The run was aborted");
  const [da, db] = await Promise.all([a, b]);
  assert.equal(da.reply, "reject");
  assert.equal(db.answer, "The run was aborted");
  assert.equal(manager.list().length, 1, "other sessions stay pending");
  manager.rejectAll("ses_2", "done");
  await c;
});

test("ask times out into a rejection instead of hanging forever", async () => {
  const manager = new PermissionManager(() => {}, () => {});
  const decision: PermissionDecision = await manager.ask(
    {
      sessionID: "ses_1",
      messageID: "msg_1",
      callID: "call_1",
      tool: "write",
      kind: "write",
      patterns: ["a.txt"],
      title: "Write a.txt",
      input: {},
    },
    25,
  );
  assert.equal(decision.reply, "reject");
  assert.match(decision.answer ?? "", /Timed out/);
});
