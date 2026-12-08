import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_CONFIG,
  ToolRegistry,
  browserTool,
  memoryTool,
  calculate,
  maskEnvValue,
  parseCsv,
  parseSearchResults,
  systemPrompt,
  taskTool,
  unwrapResultURL,
  websearchTool,
} from "@yourcode/core";
import { sandbox } from "./helpers.ts";

function context(directory: string) {
  return {
    sessionID: "ses_power",
    messageID: "msg_power",
    callID: "call_power",
    directory,
    agent: "build",
    signal: new AbortController().signal,
    progress() {},
    async ask() {
      return "yes";
    },
    async runSubagent() {
      return "";
    },
  };
}

const DDG_SAMPLE = `
<tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&amp;rut=abc" class='result-link'>Example docs</a></td></tr>
<tr><td class='result-snippet'>A <b>useful</b> &amp; current reference.</td></tr>
<tr><td><a rel="nofollow" href="https://nodejs.org/api" class='result-link'>Node.js API</a></td></tr>
<tr><td class='result-snippet'>Official documentation.</td></tr>
`;

test("web search parses result links, redirects and snippets", () => {
  const results = parseSearchResults(DDG_SAMPLE, 10);
  assert.equal(results.length, 2);
  assert.equal(results[0]!.title, "Example docs");
  assert.equal(results[0]!.url, "https://example.com/docs");
  assert.equal(results[0]!.snippet, "A useful & current reference.");
  assert.equal(results[1]!.url, "https://nodejs.org/api");
  assert.equal(unwrapResultURL("//duckduckgo.com/l/?uddg=https%3A%2F%2Fx.dev%2Fa"), "https://x.dev/a");
});

test("new power tools are registered with the right safety flags", () => {
  const registry = new ToolRegistry();
  for (const name of ["websearch", "browser", "memory"]) {
    assert.ok(registry.get(name), `${name} is available`);
  }
  assert.equal(registry.get("websearch")!.planSafe, true);
  assert.equal(registry.get("browser")!.planSafe, false);
  assert.equal(websearchTool.kind, "network");
  assert.equal(browserTool.kind, "computer");

  const agent = DEFAULT_CONFIG.agents.build!;
  assert.ok(registry.forAgent(agent).some((tool) => tool.name === "browser"));
  assert.ok(!registry.planSafe(agent).some((tool) => tool.name === "browser"));
  const prompt = systemPrompt({
    config: DEFAULT_CONFIG,
    agent,
    directory: "/tmp",
    model: "mock/test",
    tools: ["websearch", "browser", "memory"],
  });
  assert.match(prompt, /websearch/);
  assert.match(prompt, /browser/);
  assert.match(prompt, /memory/);
});

test("memory persists facts across calls and searches by keyword", async () => {
  const box = await sandbox();
  try {
    const ctx = context(box.project);
    const saved = await memoryTool.execute(
      { action: "add", text: "User prefers pnpm over npm", tags: ["preference"] },
      ctx,
    );
    assert.match(saved.output, /Saved \[mem_/);
    const id = saved.metadata!.id as string;

    const found = await memoryTool.execute({ action: "search", text: "prefers pnpm" }, ctx);
    assert.match(found.output, /User prefers pnpm/);

    const listed = await memoryTool.execute({ action: "list" }, ctx);
    assert.match(listed.output, /preference/);

    const file = path.join(box.home, "memory", "facts.json");
    assert.ok(existsSync(file), "memory written under YOURCODE_HOME");
    assert.ok(JSON.parse(await fs.readFile(file, "utf8")).some((entry: { id: string }) => entry.id === id));

    await memoryTool.execute({ action: "remove", id }, ctx);
    assert.doesNotMatch((await memoryTool.execute({ action: "list" }, ctx)).output, /pnpm/);
  } finally {
    await box.cleanup();
  }
});

test("task tool fans out independent subagents in parallel", async () => {
  const started: string[] = [];
  const ctx = {
    ...context("/tmp"),
    async runSubagent(input: { description: string }) {
      started.push(input.description);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return `report for ${input.description}`;
    },
  };
  const result = await taskTool.execute(
    {
      tasks: [
        { description: "audit auth", prompt: "Review auth.ts" },
        { description: "audit tools", prompt: "Review tools" },
        { description: "audit store", prompt: "Review store" },
      ],
    },
    ctx,
  );
  assert.equal(result.metadata?.count, 3);
  assert.equal(result.metadata?.parallel, true);
  assert.deepEqual(started.sort(), ["audit auth", "audit store", "audit tools"]);
  assert.match(result.output, /report for audit auth/);
  assert.match(result.output, /report for audit tools/);
});

test(
  "browser drives a rendered page: open, read, click, evaluate and screenshot",
  { skip: !existsSync("/usr/bin/chromium") && !existsSync("/usr/bin/google-chrome") },
  async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><title>Browser test</title>
        <p id="status">waiting</p><button id="go" onclick="document.getElementById('status').textContent='clicked'">Go</button>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    const box = await sandbox();
    try {
      const ctx = context(box.project);
      const opened = await browserTool.execute({ action: "open", url: `http://127.0.0.1:${address.port}/` }, ctx);
      assert.match(opened.output, /Browser test/);

      const text = await browserTool.execute({ action: "text" }, ctx);
      assert.match(text.output, /waiting/);

      await browserTool.execute({ action: "click", selector: "#go" }, ctx);
      const evaluated = await browserTool.execute({ action: "js", text: "document.getElementById('status').textContent" }, ctx);
      assert.equal(evaluated.output, "clicked");

      const shot = await browserTool.execute({ action: "screenshot", path: "browser.png" }, ctx);
      assert.ok(existsSync(shot.output), "screenshot written");

      await browserTool.execute({ action: "close" }, ctx);
    } finally {
      await box.cleanup();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test("calc evaluates arithmetic safely without eval", () => {
  assert.equal(calculate("2 + 3 * 4"), 14);
  assert.equal(calculate("(2 + 3) * 4"), 20);
  assert.equal(calculate("2^10"), 1024);
  assert.equal(calculate("sqrt(16) + abs(-3)"), 7);
  assert.equal(calculate("min(5, 2, 9)"), 2);
  assert.ok(Math.abs(calculate("pi") - Math.PI) < 1e-9);
  assert.equal(calculate("-8 / 2"), -4);
  assert.throws(() => calculate("2 +"), /end of expression/i);
  assert.throws(() => calculate("foo(2)"), /unknown identifier/i);
  assert.throws(() => calculate("process.exit(1)"), /unknown identifier|unexpected/i);
});

test("analysis tools are registered as read-only and plan-safe", () => {
  const registry = new ToolRegistry();
  for (const name of ["git", "calc", "json", "datetime", "hash", "env"]) {
    const tool = registry.get(name);
    assert.ok(tool, `${name} is registered`);
    assert.equal(tool!.readOnly, true, `${name} is read-only`);
    assert.equal(tool!.planSafe, true, `${name} is plan-safe`);
    assert.equal(tool!.kind, "read", `${name} is read kind`);
  }
});

test("hash produces deterministic digests and base64 round-trips", async () => {
  const ctx = context("/tmp");
  const { hashTool } = await import("@yourcode/core");
  const a = await hashTool.execute({ action: "sha256", text: "hello" }, ctx);
  const b = await hashTool.execute({ action: "sha256", text: "hello" }, ctx);
  assert.equal(a.output, b.output);
  assert.equal(a.output.length, 64);
  const enc = await hashTool.execute({ action: "base64encode", text: "yourcode" }, ctx);
  const dec = await hashTool.execute({ action: "base64decode", text: enc.output }, ctx);
  assert.equal(dec.output, "yourcode");
  const uuids = await hashTool.execute({ action: "uuid", count: 2 }, ctx);
  assert.equal(uuids.output.split("\n").length, 2);
});

test("hash can digest a file by path to prove it is unchanged", async () => {
  const box = await sandbox();
  try {
    const { hashTool } = await import("@yourcode/core");
    await fs.writeFile(path.join(box.project, "data.txt"), "release candidate");

    const first = await hashTool.execute({ action: "sha256", path: "data.txt" }, context(box.project));
    const literal = await hashTool.execute({ action: "sha256", text: "release candidate" }, context(box.project));
    assert.equal(first.output, literal.output);
    assert.equal(first.output.length, 64);

    await fs.writeFile(path.join(box.project, "data.txt"), "release candidate!");
    const second = await hashTool.execute({ action: "sha256", path: "data.txt" }, context(box.project));
    assert.notEqual(first.output, second.output);

    await assert.rejects(
      () => hashTool.execute({ action: "sha256", path: "missing.txt" }, context(box.project)),
      /not found/i,
    );
  } finally {
    await box.cleanup();
  }
});

test("env masks secret-like variable values", () => {
  assert.notEqual(maskEnvValue("sk-abcdefgh12345678"), "sk-abcdefgh12345678");
  assert.match(maskEnvValue("sk-abcdefgh12345678"), /chars/);
  assert.equal(maskEnvValue("abc").length, 3);
});

test("json tool parses inline JSON and resolves dotted paths", async () => {
  const ctx = context("/tmp");
  const { jsonTool } = await import("@yourcode/core");
  const doc = JSON.stringify({ name: "yourcode", packages: [{ name: "core", x: 1 }] });
  const got = await jsonTool.execute({ json: doc, action: "get", query: "packages.0.name" }, ctx);
  assert.equal(got.output, "core");
  const keys = await jsonTool.execute({ json: doc, action: "keys" }, ctx);
  assert.match(keys.output, /name/);
  assert.match(keys.output, /packages/);
  const type = await jsonTool.execute({ json: doc, action: "type", query: "packages" }, ctx);
  assert.equal(type.output, "array");
});

test("git tool blocks write subcommands", async () => {
  const ctx = context("/tmp");
  const { gitTool } = await import("@yourcode/core");
  await assert.rejects(
    () => gitTool.execute({ command: "push origin main" }, ctx),
    /not allowed/i,
  );
});

test("datetime computes deterministic diffs", async () => {
  const ctx = context("/tmp");
  const { datetimeTool } = await import("@yourcode/core");
  const diff = await datetimeTool.execute(
    { action: "diff", date: "2024-01-01T00:00:00Z", other: "2024-01-02T00:00:00Z" },
    ctx,
  );
  assert.match(diff.output, /86400000 ms/);
  assert.match(diff.output, /1\.000 d/);
});

test("diff tool reports stats and a unified patch", async () => {
  const ctx = context("/tmp");
  const { diffTool } = await import("@yourcode/core");
  const result = await diffTool.execute(
    { leftText: "a\nb\nc\n", rightText: "a\nB\nc\n", label: "sample.txt" },
    ctx,
  );
  assert.equal(result.metadata?.added, 1);
  assert.equal(result.metadata?.removed, 1);
  assert.match(result.output, /sample\.txt/);
  assert.match(result.output, /-b/);
  assert.match(result.output, /\+B/);
  const same = await diffTool.execute({ leftText: "x", rightText: "x" }, ctx);
  assert.equal(same.metadata?.identical, true);
});

test("parseCsv handles quoted fields, escapes and newlines", () => {
  const parsed = parseCsv('name,note\nAda,"hello, world"\nBob,"line1\nline2"\n');
  assert.deepEqual(parsed.headers, ["name", "note"]);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0]![1], "hello, world");
  assert.match(parsed.rows[1]![1], /line1\nline2/);
});

test("csv tool counts, selects columns and filters rows", async () => {
  const ctx = context("/tmp");
  const { csvTool } = await import("@yourcode/core");
  const csv = "name,role\nAda,admin\nBob,user\nCarol,admin\n";
  const count = await csvTool.execute({ text: csv, action: "count" }, ctx);
  assert.equal(count.output, "3");
  const column = await csvTool.execute({ text: csv, action: "column", column: "name" }, ctx);
  assert.match(column.output, /Ada\nBob\nCarol/);
  const filtered = await csvTool.execute({ text: csv, action: "filter", column: "role", contains: "admin" }, ctx);
  assert.equal(filtered.metadata?.matched, 2);
  assert.match(filtered.output, /Ada/);
  assert.doesNotMatch(filtered.output, /Bob/);
});

test("regex tool reports matches, groups and named captures", async () => {
  const ctx = context("/tmp");
  const { regexTool } = await import("@yourcode/core");
  const result = await regexTool.execute(
    { pattern: "(?<word>\\w+)@(?<host>\\w+)", text: "a@b and c@d", flags: "g" },
    ctx,
  );
  assert.equal(result.metadata?.count, 2);
  assert.match(result.output, /Matches: 2/);
  assert.match(result.output, /named/);
  const none = await regexTool.execute({ pattern: "z", text: "abc" }, ctx);
  assert.equal(none.metadata?.count, 0);
  await assert.rejects(() => regexTool.execute({ pattern: "[", text: "x" }, ctx), /invalid regular expression/i);
});

test("code intelligence finds definitions across languages", async () => {
  const { findDefinitions } = await import("@yourcode/core");
  const ts = "export function greet(name: string) {\n  return name;\n}\nconst other = 1;";
  const defs = findDefinitions(ts, "greet");
  assert.equal(defs.length, 1);
  assert.equal(defs[0]!.line, 1);
  assert.match(defs[0]!.text, /function greet/);
  assert.equal(findDefinitions(ts, "greetX").length, 0);

  const py = "def compute(x):\n    return x + 1\n";
  assert.equal(findDefinitions(py, "compute")[0]!.line, 1);
});

test("code diagnostics catch unbalanced delimiters and markers", async () => {
  const { diagnose } = await import("@yourcode/core");
  const problems = diagnose("function f() {\n  // TODO: fix\n  const s = ');';\n", "a.ts");
  assert.ok(problems.some((p) => p.severity === "warn" && /Unclosed/.test(p.message)));
  assert.ok(problems.some((p) => /Marker comment/.test(p.message)));
  const clean = diagnose("const x = 1;\n", "b.ts");
  assert.equal(clean.length, 0);
});

test("code tool is registered as read-only and plan-safe", () => {
  const registry = new ToolRegistry();
  const tool = registry.get("code");
  assert.ok(tool);
  assert.equal(tool!.readOnly, true);
  assert.equal(tool!.planSafe, true);
});

test("calc rejects prototype members that are not on the allowlist", () => {
  // A plain lookup on the function table would resolve inherited members
  // such as "constructor" and "__proto__" and let them past the allowlist.
  for (const hostile of ["constructor", "__proto__", "toString", "valueOf"]) {
    assert.throws(() => calculate(hostile), /unknown identifier/i, hostile);
  }
  assert.throws(() => calculate("1 / 0"), /division by zero|not a finite/i);
});
