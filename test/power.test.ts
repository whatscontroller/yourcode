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
