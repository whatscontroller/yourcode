#!/usr/bin/env node
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import readline from "node:readline/promises";
import { App, VERSION, formatNumber, which, type AppConfig } from "@yourcode/core";
import { createServer } from "@yourcode/server";
import { palette as makePalette, THEMES, THEME_NAMES } from "./theme.ts";
import { dim, paint, rule, wordmark, mark } from "./render.ts";
import { Tui } from "./tui.ts";
import { printPrompt, printSummary } from "./print.ts";
import { initProject } from "./init.ts";
import { runDoctor } from "./doctor.ts";

interface Flags {
  directory: string;
  model?: string;
  agent?: string;
  session?: string;
  continue: boolean;
  yes: boolean;
  json: boolean;
  mock: boolean;
  print: boolean;
  port?: number;
  hostname?: string;
  command: string;
  positionals: string[];
  theme?: string;
}

function parse(argv: string[]): Flags {
  const flags: Flags = {
    directory: process.cwd(),
    continue: false,
    yes: false,
    json: false,
    mock: false,
    print: false,
    command: "",
    positionals: [],
  };
  const commands = new Set(["run", "serve", "models", "providers", "agents", "sessions", "bots", "mcp", "plugins", "skills", "stats", "auth", "init", "desktop", "help", "session", "version", "tools", "themes", "config", "doctor"]);
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "-d" || arg === "--directory" || arg === "--cwd") flags.directory = path.resolve(argv[++index] ?? ".");
    else if (arg === "-m" || arg === "--model") flags.model = argv[++index];
    else if (arg === "-a" || arg === "--agent") flags.agent = argv[++index];
    else if (arg === "--session" || arg === "-s") flags.session = argv[++index];
    else if (arg === "-c" || arg === "--continue") flags.continue = true;
    else if (arg === "-y" || arg === "--yes") flags.yes = true;
    else if (arg === "--json") flags.json = true;
    else if (arg === "--mock") flags.mock = true;
    else if (arg === "--print") flags.print = true;
    else if (arg === "--port" || arg === "-p") flags.port = Number(argv[++index] ?? 4096);
    else if (arg === "--hostname" || arg === "--host") flags.hostname = argv[++index];
    else if (arg === "--theme") flags.theme = argv[++index];
    else if (arg === "--no-color") process.env.NO_COLOR = "1";
    else if (arg === "-h" || arg === "--help") flags.command = "help";
    else if (arg === "-v" || arg === "--version") flags.command = "version";
    else if (!arg.startsWith("-") && !flags.command && commands.has(arg)) flags.command = arg;
    else if (!arg.startsWith("-")) flags.positionals.push(arg);
    else flags.positionals.push(arg);
  }
  return flags;
}

function help(): void {
  const palette = makePalette(process.env.YOURCODE_THEME);
  const width = Math.min(process.stdout.columns || 90, 100);
  const lines: string[] = [""];
  for (const line of wordmark(palette, width)) lines.push("  " + line);
  lines.push("");
  lines.push("  " + paint("the open-source, model-agnostic coding agent", palette.muted));
  lines.push("");
  lines.push("  " + rule(width - 4, palette));
  lines.push("");
  const section = (title: string, rows: [string, string][]) => {
    lines.push("  " + paint(title.toUpperCase(), palette.faint));
    for (const [usage, description] of rows) {
      lines.push("    " + paint(usage.padEnd(34), palette.text) + dim(description));
    }
    lines.push("");
  };
  section("usage", [
    ["yourcode", "start the terminal UI"],
    ["yourcode \"fix the failing test\"", "start with a prompt"],
    ["yourcode run \"…\"", "non-interactive (CI friendly)"],
    ["yourcode serve [--port 4096]", "local API + desktop UI server"],
    ["yourcode desktop", "open the desktop app"],
  ]);
  section("models and agents", [
    ["yourcode models", "list every available model"],
    ["yourcode providers", "provider + key status"],
    ["yourcode agents", "list agents and modes"],
    ["yourcode tools", "list agent tools"],
    ["yourcode themes", "list CLI color themes"],
    ["yourcode doctor", "check the install and print what is missing"],
  ]);
  section("account", [
    ["yourcode auth login [provider]", "store an API key in ~/.yourcode/auth.json"],
    ["yourcode auth list", "show stored credentials"],
    ["yourcode auth logout <provider>", "remove a credential"],
  ]);
  section("sessions and bots", [
    ["yourcode sessions", "recent sessions for this project"],
    ["yourcode session export <id> [file]", "export a session as portable JSON"],
    ["yourcode session import <file>", "import a session from JSON"],
    ["yourcode session share <id>", "create a shareable session link"],
    ["yourcode session import-link <link>", "import a shared session link"],
    ["yourcode bots", "the bot roster"],
    ["yourcode mcp", "MCP server status"],
    ["yourcode plugins", "list installed plugins"],
    ["yourcode skills", "list available skills"],
    ["yourcode init", "scaffold AGENTS.md and config"],
    ["yourcode config import <file>", "import opencode.json / OpenMausBot config"],
  ]);
  section("options", [
    ["-m, --model <provider/model>", "model for this run"],
    ["-a, --agent <name>", "build, plan, review or a custom agent"],
    ["-d, --directory <path>", "project directory"],
    ["-c, --continue", "resume the most recent session"],
    ["-s, --session <id>", "resume a specific session"],
    ["-y, --yes", "auto-approve tool calls (print mode)"],
    ["--json", "machine-readable output"],
    ["--mock", "offline demo model, no API key needed"],
  ]);
  lines.push("  " + dim("https://yourcode.dev · MIT licensed"));
  lines.push("");
  process.stdout.write(lines.join("\n"));
}

function banner(flags: Flags): void {
  const palette = makePalette(flags.theme);
  if (!process.stdout.isTTY) return;
  process.stdout.write(
    `\n  ${mark(palette)} ${paint("yourcode", palette.text, "\u001b[1m")} ${dim(VERSION)}  ${dim(flags.directory)}\n\n`,
  );
}

async function main(): Promise<void> {
  const flags = parse(process.argv.slice(2));
  if (flags.command === "help") return help();
  if (flags.command === "version") return void process.stdout.write(VERSION + "\n");

  if (flags.command === "desktop") return launchDesktop(flags);

  const config = flags.mock ? { model: "mock/yourcode-1" } : {};
  const app = await App.create({ directory: flags.directory, config });

  try {
    switch (flags.command) {
      case "serve":
        return await serve(app, flags);
      case "models":
        return await listModels(app);
      case "providers":
        return await listProviders(app);
      case "agents":
        return await listAgents(app);
      case "tools":
        return await listTools(app);
      case "themes":
        return listThemes();
      case "config":
        return await configCommand(app, flags);
      case "sessions":
        return await listSessions(app, flags);
      case "session":
        return await showSession(app, flags);
      case "bots":
        return await listBots(app);
      case "mcp":
        return await listMcp(app);
      case "plugins":
        return await listPlugins(app);
      case "skills":
        return await listSkills(app, flags);
      case "doctor":
        return await runDoctor(app, flags);
      case "stats":
        return await showStats(app, flags);
      case "auth":
        return await authCommand(app, flags);
      case "init": {
        const result = await initProject(app);
        process.stdout.write(
          result.created.length ? `created ${result.created.join(", ")}\n` : "nothing to do — AGENTS.md already exists\n",
        );
        return;
      }
      case "run": {
        const text = flags.positionals.join(" ").trim();
        if (!text) {
          process.stderr.write("usage: yourcode run \"<prompt>\"\n");
          process.exitCode = 1;
          return;
        }
        return await runOnce(app, flags, text);
      }
      default: {
        const text = flags.positionals.join(" ").trim();
        const session = await resolveSession(app, flags);
        if (!process.stdin.isTTY || flags.print || !process.stdout.isTTY) {
          if (!text) {
            process.stderr.write("No TTY detected. Pass a prompt: yourcode run \"<prompt>\"\n");
            process.exitCode = 1;
            return;
          }
          return await runOnce(app, flags, text, session.id);
        }
        const tui = new Tui({
          app,
          sessionID: session.id,
          model: flags.model ?? session.model ?? app.config.model,
          agent: flags.agent ?? session.agent ?? app.config.agent,
          theme: flags.theme ?? app.config.theme,
          onExit: () => {
            app.dispose();
            process.exit(0);
          },
        });
        await tui.start();
        if (text) {
          setTimeout(() => void tui.submitText(text), 60);
        }
        return;
      }
    }
  } catch (error) {
    process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n`);
    app.dispose();
    process.exitCode = 1;
  }
}

async function resolveSession(app: App, flags: Flags) {
  if (flags.session) {
    const session = await app.getSession(flags.session);
    if (!session) throw new Error(`Session not found: ${flags.session}`);
    return session;
  }
  if (flags.continue) {
    const sessions = await app.listSessions();
    if (sessions[0]) return sessions[0];
  }
  return app.createSession({ agent: flags.agent ?? app.config.agent, model: flags.model ?? app.config.model });
}

async function runOnce(app: App, flags: Flags, text: string, sessionID?: string): Promise<void> {
  const session = sessionID ? await app.getSession(sessionID) : await resolveSession(app, flags);
  if (!session) throw new Error("Could not create a session");
  banner(flags);
  const result = await printPrompt({
    app,
    sessionID: session.id,
    text,
    model: flags.model,
    agent: flags.agent,
    json: flags.json,
    yes: flags.yes,
  });
  if (flags.json) {
    process.stdout.write(
      JSON.stringify({ sessionID: session.id, text: result.text, messages: result.messages }, null, 2) + "\n",
    );
  } else {
    printSummary(app, result.messages);
  }
  app.dispose();
}

async function serve(app: App, flags: Flags): Promise<void> {
  const running = await createServer({
    app,
    port: flags.port ?? 4096,
    hostname: flags.hostname ?? "127.0.0.1",
  });
  banner(flags);
  process.stdout.write(
    `  ${paint("server", makePalette(flags.theme).accent, "\u001b[1m")}  ${running.url}\n` +
      `  ${dim("token")}   ${running.token}\n` +
      `  ${dim("project")} ${app.directory}\n\n` +
      `  ${dim("Desktop app:")} yourcode desktop\n  ${dim("API docs:")}    ${running.url}/api/health\n\n`,
  );
  await new Promise<void>((resolve) => {
    process.on("SIGINT", () => resolve());
    process.on("SIGTERM", () => resolve());
  });
  await running.close();
}

async function listModels(app: App): Promise<void> {
  const palette = makePalette();
  const groups = await app.providers();
  for (const group of groups) {
    if (!group.models.length) continue;
    process.stdout.write(
      `\n  ${paint(group.info.name, palette.accent, "\u001b[1m")} ${dim(group.configured ? "" : "(no key)")}\n`,
    );
    for (const model of group.models) {
      const price = model.cost.input ? `$${model.cost.input}/M in · $${model.cost.output}/M out` : "free";
      process.stdout.write(
        `    ${model.id.padEnd(46)} ${dim(`${formatNumber(model.context)} ctx`).padEnd(4)} ${dim(price)}\n`,
      );
    }
  }
  process.stdout.write("\n");
}

async function listProviders(app: App): Promise<void> {
  const palette = makePalette();
  const providers = await app.providers();
  process.stdout.write("\n");
  for (const provider of providers) {
    const status = provider.configured ? paint("ready", palette.success) : paint("needs a key", palette.warn);
    process.stdout.write(`  ${provider.info.name.padEnd(34)} ${status}  ${dim(`${provider.models.length} models`)}\n`);
    if (provider.error) process.stdout.write(`    ${dim(provider.error)}\n`);
  }
  const engines = app.engines();
  process.stdout.write("\n");
  process.stdout.write(`  ${"Claude Code CLI".padEnd(34)} ${engines.claude ? paint("installed", palette.success) : dim("not found")}\n`);
  process.stdout.write(`  ${"Codex CLI".padEnd(34)} ${engines.codex ? paint("installed", palette.success) : dim("not found")}\n\n`);
}

async function listAgents(app: App): Promise<void> {
  const palette = makePalette();
  process.stdout.write("\n");
  for (const agent of app.agentList()) {
    process.stdout.write(`  ${paint(agent.name.padEnd(12), palette.accent, "\u001b[1m")} ${dim(agent.description ?? "")}\n`);
  }
  for (const agent of app.subagents()) {
    process.stdout.write(`  ${dim(agent.name.padEnd(12))} ${dim(agent.description ?? "")} ${dim("(subagent)")}\n`);
  }
  process.stdout.write("\n");
}

async function listTools(app: App): Promise<void> {
  const palette = makePalette();
  process.stdout.write("\n");
  for (const tool of await app.toolsInfo()) {
    const flag = tool.planSafe ? paint("plan", palette.success) : paint("build", palette.warn);
    process.stdout.write(`  ${tool.name.padEnd(12)} ${flag}  ${dim(tool.description.slice(0, 90))}\n`);
  }
  process.stdout.write("\n");
}

function listThemes(): void {
  process.stdout.write("\n  Available CLI themes (use --theme <name> or YOURCODE_THEME):\n\n");
  for (const name of THEME_NAMES) {
    const p = THEMES[name]!;
    const swatch = paint("████", p.accent, `\u001b[48;2;${hexRgb(p.bg).join(";")}m`);
    process.stdout.write(`  ${name.padEnd(11)} ${swatch}  ${paint("accent", p.accent)} ${paint("accent2", p.accent2)}\n`);
  }
  process.stdout.write(`\n  ${dim("system")}       follows your terminal default\n\n`);
}

function hexRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

async function listSessions(app: App, flags: Flags): Promise<void> {
  const sessions = await app.listSessions();
  if (flags.json) return void process.stdout.write(JSON.stringify(sessions, null, 2) + "\n");
  const palette = makePalette();
  process.stdout.write("\n");
  if (!sessions.length) process.stdout.write(`  ${dim("no sessions yet — run yourcode to start one")}\n\n`);
  for (const session of sessions.slice(0, 20)) {
    const when = new Date(session.updatedAt).toLocaleString();
    process.stdout.write(
      `  ${paint(session.id, palette.accent)}  ${session.title.slice(0, 50).padEnd(50)} ${dim(when)} ${dim(`${session.messageCount} msgs`)}\n`,
    );
  }
  process.stdout.write("\n");
}

async function showSession(app: App, flags: Flags): Promise<void> {
  const id = flags.positionals[0];
  if (id === "export" || id === "import" || id === "share" || id === "import-link") {
    return void (await sessionTransfer(app, id, flags.positionals.slice(1)));
  }
  if (!id) throw new Error("usage: yourcode session <id> [prompt]");
  const session = await app.getSession(id);
  if (!session) throw new Error(`Session not found: ${id}`);
  const messages = await app.messages(id);
  const palette = makePalette();
  process.stdout.write(`\n  ${paint(session.title, palette.text, "\u001b[1m")} ${dim(session.id)}\n\n`);
  for (const message of messages) {
    const text = message.parts
      .map((part) => {
        if (part.type === "text") return part.text;
        if (part.type === "tool") return dim(`[${part.name} ${part.state.status}]`);
        return "";
      })
      .filter(Boolean)
      .join("\n");
    if (!text) continue;
    process.stdout.write(`  ${paint(message.role, message.role === "user" ? palette.accent : palette.muted)}: ${text}\n\n`);
  }
}

async function sessionTransfer(app: App, action: "export" | "import" | "share" | "import-link", args: string[]): Promise<void> {
  if (action === "share") {
    const id = args[0];
    if (!id) throw new Error("usage: yourcode session share <session-id>");
    const { createShareLink, shareURL, markShared } = await import("@yourcode/core");
    const envelope = await app.exportSession(id);
    const link = createShareLink(envelope);
    const session = await app.getSession(id);
    if (session) {
      await app.updateSession(id, { share: markShared(session, shareURL(link)).share });
    }
    process.stdout.write(`\n  Share link:\n    ${link}\n\n  Browser URL:\n    ${shareURL(link)}\n\n`);
    return;
  }
  if (action === "import-link") {
    const link = args[0];
    if (!link) throw new Error("usage: yourcode session import-link <link>");
    const { parseShareLink } = await import("@yourcode/core");
    const { envelope } = parseShareLink(link);
    const session = await app.importSession(envelope);
    process.stdout.write(`imported shared session ${session.id} (${session.messageCount} messages)\n`);
    return;
  }
  if (action === "export") {
    const id = args[0];
    if (!id) throw new Error("usage: yourcode session export <session-id> [output.json]");
    const envelope = await app.exportSession(id);
    const json = JSON.stringify(envelope, null, 2) + "\n";
    const output = args[1];
    if (output) {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(output, json, "utf8");
      process.stdout.write(`exported ${id} -> ${output} (${envelope.messages.length} messages)\n`);
    } else {
      process.stdout.write(json);
    }
    return;
  }
  // import
  const input = args[0];
  if (!input) throw new Error("usage: yourcode session import <file.json> [--keep-id]");
  const { readFile } = await import("node:fs/promises");
  const { normaliseExport } = await import("@yourcode/core");
  const raw = await readFile(input, "utf8");
  const envelope = normaliseExport(JSON.parse(raw));
  const session = await app.importSession(envelope, { keepID: flagsKeepID(process.argv.slice(2)) });
  process.stdout.write(`imported session ${session.id} (${session.messageCount} messages)\n`);
}

function flagsKeepID(argv: string[]): boolean {
  return argv.includes("--keep-id");
}

async function configCommand(app: App, flags: Flags): Promise<void> {
  const action = flags.positionals[0];
  const file = flags.positionals[1];
  if (action !== "import" || !file) throw new Error("usage: yourcode config import <opencode.json|openmausbot.json> [--dry-run]");
  const { importConfigFile } = await import("@yourcode/core");
  const { kind, result } = await importConfigFile(file);
  const palette = makePalette();
  process.stdout.write(`\n  ${paint(`Imported ${kind} config`, palette.accent)} from ${file}\n\n`);
  for (const note of result.notes) process.stdout.write(`    • ${note}\n`);
  if (flags.positionals.includes("--dry-run")) {
    process.stdout.write(`\n  ${dim("dry run — no changes written")}\n\n`);
    return;
  }
  const patch: Partial<AppConfig> = { ...result.config };
  if (Object.keys(result.agents).length) {
    const current = app.config.agents ?? {};
    patch.agents = { ...current, ...result.agents };
  }
  if (Object.keys(result.mcp).length) patch.mcp = { ...app.config.mcp, ...result.mcp };
  await app.updateConfig(patch);
  process.stdout.write(`\n  ${paint("Config updated", palette.success)} — restart for model/provider changes to take effect.\n\n`);
}

async function listBots(app: App): Promise<void> {
  const bots = await app.bots();
  const palette = makePalette();
  process.stdout.write("\n");
  for (const bot of bots) {
    process.stdout.write(
      `  ${bot.emoji} ${paint(bot.name.padEnd(10), palette.accent, "\u001b[1m")} ${dim(bot.model.padEnd(34))} ${bot.tagline}\n`,
    );
  }
  process.stdout.write("\n");
}

async function listMcp(app: App): Promise<void> {
  const servers = app.mcpStatus();
  process.stdout.write("\n");
  if (!servers.length) process.stdout.write("  no MCP servers configured (add them under \"mcp\" in yourcode.json)\n");
  for (const server of servers) {
    process.stdout.write(`  ${server.name.padEnd(20)} ${server.error ? `error: ${server.error}` : `${server.tools} tools`}\n`);
  }
  process.stdout.write("\n");
}

async function listPlugins(app: App): Promise<void> {
  const plugins = app.plugins.info();
  const palette = makePalette();
  process.stdout.write("\n");
  if (!plugins.length) {
    process.stdout.write(`  ${dim("no plugins installed")} ${dim("(add plugin.json folders under ~/.yourcode/plugins or .yourcode/plugins)")}\n`);
  }
  for (const plugin of plugins) {
    const hooks = plugin.hooks.length ? plugin.hooks.join(",") : dim("no hooks");
    const status = plugin.errors.length ? paint(`${plugin.errors.length} error(s)`, palette.danger) : paint("ok", palette.success);
    process.stdout.write(`  ${plugin.name.padEnd(22)} ${dim(`v${plugin.version}`).padEnd(12)} ${status}  ${hooks}\n`);
    for (const error of plugin.errors) process.stdout.write(`    ${dim("•")} ${dim(error)}\n`);
  }
  process.stdout.write("\n");
}

async function listSkills(app: App, flags: Flags): Promise<void> {
  const skills = app.skillsList();
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(skills, null, 2)}\n`);
    return;
  }
  const palette = makePalette();
  process.stdout.write("\n");
  if (!skills.length) {
    process.stdout.write(`  ${dim("no skills installed")} ${dim("(add SKILL.md folders under ~/.yourcode/skills or .yourcode/skills)")}\n`);
  }
  for (const skill of skills) {
    const scope = skill.scope === "bundled" ? paint("bundled", palette.accent2) : paint(skill.scope, palette.success);
    process.stdout.write(`  ${paint(skill.name.padEnd(22), palette.accent, "\u001b[1m")} ${scope.padEnd(18)} ${dim(skill.description.slice(0, 70))}\n`);
    process.stdout.write(`    ${dim(skill.path)}\n`);
  }
  process.stdout.write("\n");
}

async function showStats(app: App, flags: Flags): Promise<void> {
  const stats = await app.stats();
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
    return;
  }
  const palette = makePalette();
  const money = (value: number) => `$${value.toFixed(4)}`;
  const tokens = (value: number) => formatNumber(value);
  const total = stats.total;
  const sum = total.input + total.output + total.cacheRead + total.cacheWrite;

  process.stdout.write("\n");
  if (!total.sessions) {
    process.stdout.write(`  ${dim("no sessions recorded yet")}\n\n`);
    return;
  }
  process.stdout.write(`  ${paint("Usage", palette.accent)}  ${dim(`${total.sessions} session(s), ${total.messages} message(s)`)}\n`);
  process.stdout.write(`    ${dim("input")}      ${tokens(total.input)}\n`);
  process.stdout.write(`    ${dim("output")}     ${tokens(total.output)}\n`);
  if (total.cacheRead) process.stdout.write(`    ${dim("cache read")}  ${tokens(total.cacheRead)}\n`);
  if (total.cacheWrite) process.stdout.write(`    ${dim("cache write")} ${tokens(total.cacheWrite)}\n`);
  if (total.reasoning) process.stdout.write(`    ${dim("reasoning")}   ${tokens(total.reasoning)}\n`);
  process.stdout.write(`    ${dim("tokens")}     ${tokens(sum)}\n`);
  process.stdout.write(`    ${dim("cost")}       ${paint(money(total.cost), total.cost > 0 ? palette.warn : palette.success)}\n`);

  if (stats.byModel.length) {
    process.stdout.write(`\n  ${paint("By model", palette.accent)}\n`);
    for (const row of stats.byModel) {
      const used = row.input + row.output;
      process.stdout.write(`    ${row.model.padEnd(38)} ${tokens(used).padStart(12)}  ${money(row.cost)}\n`);
    }
  }
  if (stats.byProvider.length > 1) {
    process.stdout.write(`\n  ${paint("By provider", palette.accent)}\n`);
    for (const row of stats.byProvider) {
      const used = row.input + row.output;
      process.stdout.write(`    ${row.provider.padEnd(38)} ${tokens(used).padStart(12)}  ${money(row.cost)}\n`);
    }
  }
  if (stats.topSessions.length) {
    process.stdout.write(`\n  ${paint("Top sessions", palette.accent)}\n`);
    for (const row of stats.topSessions.slice(0, 5)) {
      const title = row.title || row.id;
      process.stdout.write(`    ${title.slice(0, 36).padEnd(38)} ${tokens(row.input + row.output).padStart(12)}  ${money(row.cost)}\n`);
    }
  }
  process.stdout.write("\n");
}

async function authCommand(app: App, flags: Flags): Promise<void> {
  const sub = flags.positionals[0] ?? "list";
  const palette = makePalette();
  if (sub === "list") {
    const entries = await app.auth.list();
    process.stdout.write("\n");
    if (!entries.length) process.stdout.write(`  ${dim("no stored credentials")}\n`);
    for (const entry of entries) {
      process.stdout.write(`  ${entry.provider.padEnd(20)} ${entry.hasKey ? paint("key stored", palette.success) : dim("no key")} ${dim(entry.account ?? "")}\n`);
    }
    process.stdout.write("\n");
    return;
  }
  if (sub === "logout") {
    const provider = flags.positionals[1];
    if (!provider) throw new Error("usage: yourcode auth logout <provider>");
    await app.auth.remove(provider);
    process.stdout.write(`removed credential for ${provider}\n`);
    return;
  }
  if (sub === "login") {
    const provider = flags.positionals[1];
    if (!provider) {
      process.stdout.write("providers: anthropic, openai, google, openrouter, groq, deepseek, xai, ollama\n");
      throw new Error("usage: yourcode auth login <provider>");
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const key = await rl.question(`Paste your ${provider} API key: `);
    rl.close();
    if (!key.trim()) throw new Error("No key provided");
    await app.auth.set(provider, { apiKey: key.trim() });
    process.stdout.write(`\nstored in ${path.join(os.homedir(), ".yourcode", "auth.json")} (mode 600)\n`);
    return;
  }
  throw new Error(`unknown auth command: ${sub}`);
}

function launchDesktop(flags: Flags): Promise<void> {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
  const electron = path.join(root, "apps", "desktop", "node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
  const local = which(electron);
  if (!local) {
    throw new Error(
      "Electron is not installed yet. Run:\n  npm install\n  npm run build:desktop\n  yourcode desktop",
    );
  }
  const child = spawn(electron, [path.join(root, "apps", "desktop")], {
    cwd: root,
    env: { ...process.env, YOURCODE_DIRECTORY: flags.directory },
    stdio: "inherit",
  });
  return new Promise((resolve, reject) => {
    child.on("exit", (code) => (code && code !== 0 ? reject(new Error(`desktop exited with ${code}`)) : resolve()));
    child.on("error", reject);
  });
}

await main();
