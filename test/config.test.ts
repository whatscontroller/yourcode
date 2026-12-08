import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_CONFIG,
  DEFAULT_AGENTS,
  STATIC_MODELS,
  findStaticModel,
  agentFromMarkdown,
  loadConfig,
  merge,
  parseFrontmatter,
  parseJsonc,
  resolveModelAlias,
} from "@yourcode/core";
import { sandbox } from "./helpers.ts";

test("parseJsonc strips line comments, block comments and trailing commas", () => {
  const input = `{
    // the model to use
    "model": "openai/gpt-5",
    /* agents can be nested */
    "agents": { "build": { "maxSteps": 10, }, },
  }`;
  const parsed = parseJsonc(input) as { model: string; agents: { build: { maxSteps: number } } };
  assert.equal(parsed.model, "openai/gpt-5");
  assert.equal(parsed.agents.build.maxSteps, 10);
});

test("parseJsonc leaves // inside strings alone", () => {
  const parsed = parseJsonc('{ "url": "http://127.0.0.1:11434" }') as { url: string };
  assert.equal(parsed.url, "http://127.0.0.1:11434");
});

test("merge is deep for objects and replaces arrays", () => {
  const base = { a: 1, nested: { b: 2, c: 3 }, list: [1, 2] };
  const merged = merge(base, { nested: { c: 9 }, list: [3] });
  assert.deepEqual(merged, { a: 1, nested: { b: 2, c: 9 }, list: [3] });
  assert.deepEqual(base, { a: 1, nested: { b: 2, c: 3 }, list: [1, 2] }, "base must not be mutated");
});

test("merge ignores undefined overrides", () => {
  assert.deepEqual(merge({ a: 1 }, { a: undefined }), { a: 1 });
});

test("parseFrontmatter reads YAML-ish headers and body", () => {
  const { frontmatter, body } = parseFrontmatter(
    ["---", "description: Reviews diffs", "mode: subagent", "tools:", "  edit: false", "---", "", "You review code."].join("\n"),
  );
  assert.equal(frontmatter.description, "Reviews diffs");
  assert.equal(frontmatter.mode, "subagent");
  assert.deepEqual(frontmatter.tools, { edit: "false" });
  assert.equal(body, "You review code.");
});

test("agentFromMarkdown maps frontmatter onto an agent config", () => {
  const agent = agentFromMarkdown("reviewer", [
    "---",
    "description: Finds bugs",
    "model: anthropic/claude-sonnet-4-5",
    "steps: 12",
    "hidden: true",
    "tools:",
    "  write: false",
    "---",
    "Be strict.",
  ].join("\n"));
  assert.equal(agent.name, "reviewer");
  assert.equal(agent.mode, "primary");
  assert.equal(agent.maxSteps, 12);
  assert.equal(agent.hidden, true);
  assert.equal(agent.tools?.write, false);
  assert.equal(agent.prompt, "Be strict.");
});

test("loadConfig layers defaults, global config, project config and overrides", async () => {
  const box = await sandbox();
  try {
    await fs.writeFile(
      path.join(box.home, "config.json"),
      JSON.stringify({ model: "openai/gpt-5", theme: "daylight", agents: { build: { maxSteps: 7 } } }),
    );
    await fs.writeFile(
      path.join(box.project, "yourcode.jsonc"),
      `{
        // project overrides the global model
        "model": "google/gemini-2.5-pro",
        "agents": { "build": { "description": "project build agent" } }
      }`,
    );

    const loaded = await loadConfig(box.project);
    assert.equal(loaded.config.model, "google/gemini-2.5-pro");
    assert.equal(loaded.config.theme, "daylight", "global-only keys survive");
    assert.equal(loaded.config.agents.build?.maxSteps, 7, "agent fields merge across layers");
    assert.equal(loaded.config.agents.build?.description, "project build agent");
    assert.equal(loaded.projectFile, path.join(box.project, "yourcode.jsonc"));
    assert.deepEqual(loaded.sources, [path.join(box.home, "config.json"), path.join(box.project, "yourcode.jsonc")]);

    const overridden = await loadConfig(box.project, { model: "mock/yourcode-1" });
    assert.equal(overridden.config.model, "mock/yourcode-1");
  } finally {
    await box.cleanup();
  }
});

test("loadConfig discovers AGENTS.md and custom agents from markdown", async () => {
  const box = await sandbox();
  try {
    await fs.writeFile(path.join(box.project, "AGENTS.md"), "# House rules\n\nAlways write tests.");
    await fs.mkdir(path.join(box.project, ".yourcode", "agent"), { recursive: true });
    await fs.writeFile(
      path.join(box.project, ".yourcode", "agent", "auditor.md"),
      ["---", "description: Audits dependencies", "tools:", "  write: false", "---", "Audit only."].join("\n"),
    );

    const loaded = await loadConfig(box.project);
    assert.match(loaded.agentsMd ?? "", /Always write tests/);
    assert.equal(loaded.config.agents.auditor?.description, "Audits dependencies");
    assert.equal(loaded.config.agents.auditor?.tools?.write, false);
    assert.ok(loaded.config.agents.build, "built-in agents are still present");
  } finally {
    await box.cleanup();
  }
});

test("invalid project config is ignored instead of crashing startup", async () => {
  const box = await sandbox();
  try {
    await fs.writeFile(path.join(box.project, "yourcode.json"), "{ this is not json ");
    const loaded = await loadConfig(box.project);
    assert.equal(loaded.config.model, DEFAULT_CONFIG.model, "falls back to the built-in default");
  } finally {
    await box.cleanup();
  }
});

test("resolveModelAlias expands bare model names against the configured provider", () => {
  const config = { ...DEFAULT_CONFIG, model: "anthropic/claude-sonnet-4-5" };
  assert.equal(resolveModelAlias("openai/gpt-5", config), "openai/gpt-5");
  assert.equal(resolveModelAlias("claude-sonnet-4-5", config), "anthropic/claude-sonnet-4-5");
  assert.equal(resolveModelAlias("gpt-5", config), "anthropic/gpt-5");
});

test("specialized agents are present with tailored prompts and safe tool sets", () => {
  for (const name of ["debug", "docs", "test", "refactor"]) {
    const agent = DEFAULT_AGENTS[name];
    assert.ok(agent, `${name} agent exists`);
    assert.equal(agent!.mode, "primary");
    assert.ok(agent!.prompt && agent!.prompt.length > 80, `${name} has instructions`);
    assert.equal(agent!.tools?.computer, false, `${name} disables computer control`);
  }
  assert.match(DEFAULT_AGENTS.debug!.prompt!, /root cause/i);
  assert.match(DEFAULT_AGENTS.test!.prompt!, /regression/i);
  assert.match(DEFAULT_AGENTS.docs!.prompt!, /verify/i);
  assert.match(DEFAULT_AGENTS.refactor!.prompt!, /behaviour/i);
});

test("model catalog includes a range of free OpenRouter models", () => {
  const free = STATIC_MODELS.openrouter!.filter((m) => m.id.endsWith(":free") || m.id === "openrouter/free");
  assert.ok(free.length >= 6, "at least six free OpenRouter models");
  for (const model of free) {
    assert.equal(model.cost.input, 0);
    assert.equal(model.cost.output, 0);
  }
  const ids = free.map((m) => m.id);
  assert.ok(ids.some((id) => id.includes("deepseek")), "DeepSeek free model present");
  assert.ok(ids.some((id) => id.includes("qwen")), "Qwen free model present");
  assert.ok(findStaticModel("openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"), "Nemotron free model resolvable");
});

test("importOpenCode maps model, providers, agents and MCP servers", async () => {
  const { importOpenCode } = await import("@yourcode/core");
  const raw = JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: "anthropic/claude-sonnet-4-5",
    provider: { openrouter: { baseURL: "https://openrouter.ai/api/v1" } },
    agent: {
      reviewer: { description: "Reviews code", mode: "primary", tools: { write: false }, steps: 12 },
    },
    mcp: { files: { command: ["npx", "-y", "server-filesystem"] } },
    unknownKey: 42,
  });
  const result = importOpenCode(raw);
  assert.equal(result.config.model, "anthropic/claude-sonnet-4-5");
  assert.equal(result.config.providers?.openrouter?.baseURL, "https://openrouter.ai/api/v1");
  assert.equal(result.agents.reviewer?.name, "reviewer");
  assert.equal(result.agents.reviewer?.tools?.write, false);
  assert.equal(result.agents.reviewer?.maxSteps, 12);
  assert.equal(result.mcp.files?.type, "local");
  assert.deepEqual(result.mcp.files?.command, ["npx", "-y", "server-filesystem"]);
  assert.ok(result.notes.some((note) => note.includes("unknownKey")));
});

test("importOpenCode handles JSONC and unqualified model names", async () => {
  const { importOpenCode } = await import("@yourcode/core");
  const result = importOpenCode(`{
    // comment
    "model": "gpt-5",
  }`);
  assert.equal(result.config.model, "openai/gpt-5");
});

test("importOpenMausBot reads default model and theme", async () => {
  const { importOpenMausBot } = await import("@yourcode/core");
  const result = importOpenMausBot(JSON.stringify({ defaultModel: "dracula", settings: { theme: "dracula" }, bots: [] }));
  assert.equal(result.config.model, "openai/dracula");
  assert.equal(result.config.theme, "dracula");
  assert.ok(result.notes.some((note) => note.includes("no bots")));
});

test("computeStats aggregates tokens and cost across sessions", async () => {
  const { computeStats, totalTokens } = await import("@yourcode/core");
  const sessions = [
    {
      id: "ses_1",
      title: "First",
      model: "openai/gpt-5",
      messageCount: 4,
      tokens: { input: 100, output: 50, cacheRead: 10, cacheWrite: 5 },
      cost: 0.25,
    },
    {
      id: "ses_2",
      title: "Second",
      model: "anthropic/claude-sonnet-4-5",
      messageCount: 2,
      tokens: { input: 200, output: 100 },
      cost: 0.75,
    },
    {
      id: "ses_3",
      title: "Third",
      model: "openai/gpt-5",
      messageCount: 1,
      tokens: { input: 10, output: 5 },
      cost: 0.01,
    },
  ] as never[];
  const stats = computeStats(sessions);
  assert.equal(stats.total.sessions, 3);
  assert.equal(stats.total.messages, 7);
  assert.equal(stats.total.input, 310);
  assert.equal(stats.total.output, 155);
  assert.ok(Math.abs(stats.total.cost - 1.01) < 1e-9);
  assert.equal(stats.total.cacheRead, 10);
  assert.equal(totalTokens(stats.total), 310 + 155 + 10 + 5);

  // Models are ranked by cost, so the most expensive model leads.
  assert.equal(stats.byModel[0]!.model, "anthropic/claude-sonnet-4-5");
  assert.equal(stats.byModel.length, 2);
  assert.equal(stats.byModel.find((m) => m.model === "openai/gpt-5")!.sessions, 2);

  // Providers are derived from the model prefix.
  assert.equal(stats.byProvider.length, 2);
  assert.equal(stats.byProvider.find((p) => p.provider === "openai")!.sessions, 2);

  // Top sessions are capped at the requested size and sorted by cost.
  assert.equal(stats.topSessions.length, 3);
  assert.equal(stats.topSessions[0]!.id, "ses_2");
  assert.equal(computeStats(sessions, 1).topSessions.length, 1);
});

test("computeStats handles an empty session list", async () => {
  const { computeStats } = await import("@yourcode/core");
  const stats = computeStats([]);
  assert.equal(stats.total.sessions, 0);
  assert.equal(stats.total.cost, 0);
  assert.equal(stats.byModel.length, 0);
  assert.equal(stats.topSessions.length, 0);
});
