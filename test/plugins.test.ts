import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { PluginManager, normaliseManifest } from "@yourcode/core";
import { sandbox } from "./helpers.ts";

test("normaliseManifest validates and maps plugin fields", () => {
  const manifest = normaliseManifest({
    name: "logger",
    version: "1.2.0",
    hooks: { onMessage: "hooks/log.js", onLoad: 42 },
    enabled: true,
    permissions: ["read"],
    config: { level: "debug" },
  });
  assert.ok(manifest);
  assert.equal(manifest!.name, "logger");
  assert.equal(manifest!.version, "1.2.0");
  assert.deepEqual(manifest!.hooks, { onMessage: "hooks/log.js" });
  assert.deepEqual(manifest!.permissions, ["read"]);
  assert.equal(normaliseManifest({ description: "no name" }), undefined);
  assert.equal(normaliseManifest(null), undefined);
});

test("PluginManager loads manifests from project plugins directory", async () => {
  const box = await sandbox();
  try {
    const dir = path.join(box.project, ".yourcode", "plugins", "demo");
    await fs.mkdir(path.join(dir, "hooks"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "plugin.json"),
      JSON.stringify({ name: "demo-plugin", version: "0.1.0", hooks: { onLoad: "hooks/load.js" } }),
    );
    await fs.writeFile(path.join(dir, "hooks", "load.js"), "// hook");

    const manager = new PluginManager(box.project);
    const plugins = await manager.load();
    assert.ok(plugins.some((p) => p.manifest.name === "demo-plugin"));
    const demo = plugins.find((p) => p.manifest.name === "demo-plugin")!;
    assert.equal(demo.errors.length, 0);
    assert.deepEqual(demo.registeredHooks, ["onLoad"]);
    assert.ok(manager.info().some((info) => info.name === "demo-plugin"));
  } finally {
    await box.cleanup();
  }
});

test("PluginManager flags missing hook files as errors", async () => {
  const box = await sandbox();
  try {
    const dir = path.join(box.project, ".yourcode", "plugins", "broken");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "plugin.jsonc"),
      `// comment\n{ "name": "broken", "version": "1", "hooks": { "onMessage": "missing.js" } }`,
    );
    const manager = new PluginManager(box.project);
    const plugins = await manager.load();
    const broken = plugins.find((p) => p.manifest.name === "broken")!;
    assert.ok(broken.errors.some((error) => error.includes("missing hook file")));
  } finally {
    await box.cleanup();
  }
});

test("PluginManager dispatches registered hooks through the sink", async () => {
  const box = await sandbox();
  try {
    const dir = path.join(box.project, ".yourcode", "plugins", "dispatcher");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "plugin.json"),
      JSON.stringify({ name: "dispatcher", version: "1", hooks: { onToolCall: "hook.js" } }),
    );
    await fs.writeFile(path.join(dir, "hook.js"), "// hook");

    const manager = new PluginManager(box.project);
    await manager.load();
    const calls: string[] = [];
    manager.setSink(async (plugin, hook) => {
      calls.push(`${plugin.manifest.name}:${hook}`);
    });
    const context = {
      directory: box.project,
      emit() {},
      log() {},
    };
    await manager.dispatch("onToolCall", context);
    await manager.dispatch("onLoad", context);
    assert.deepEqual(calls, ["dispatcher:onToolCall"]);
  } finally {
    await box.cleanup();
  }
});
