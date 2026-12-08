import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_CONFIG,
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
