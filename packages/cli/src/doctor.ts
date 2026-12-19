import fs from "node:fs";
import path from "node:path";
import { App, globalDir } from "@yourcode/core";
import { palette as makePalette } from "./theme.ts";
import { dim, paint } from "./render.ts";

export type CheckStatus = "ok" | "warn" | "fail";

export interface DoctorCheck {
  label: string;
  status: CheckStatus;
  detail: string;
  /** One command or action that resolves a warn/fail. */
  fix?: string;
}

/** dist/ sits next to src/, so this resolves in both dev and built runs. */
function buildEntry(): string {
  return path.resolve(import.meta.dirname, "..", "dist", "index.js");
}

function desktopBundle(): string {
  return path.resolve(import.meta.dirname, "..", "..", "..", "apps", "desktop", "dist", "index.html");
}

async function reachable(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(600) });
    return response.ok;
  } catch {
    return false;
  }
}

/** Local providers are configured with nothing listening, so ask them. */
async function localReachable(id: string): Promise<boolean> {
  if (id === "ollama") {
    const base = (process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/+$/, "");
    return reachable(`${base}/api/tags`);
  }
  if (id === "openai-compatible") {
    const base = (process.env.OPENAI_BASE_URL || "http://127.0.0.1:1234/v1").replace(/\/+$/, "");
    return reachable(`${base}/models`);
  }
  return true;
}

function writable(directory: string): boolean {
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Preflight checks for "why isn't this working". Each one answers a question a
 * user would otherwise have to guess at: is the build there, is there a model,
 * can this process write its own state.
 */
export async function doctorChecks(app: App): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  const [major, minor] = process.versions.node.split(".").map(Number);
  const enginesOk = major > 20 || (major === 20 && minor >= 11);
  const testsOk = major > 22 || (major === 22 && minor >= 6);
  checks.push({
    label: "node",
    status: !enginesOk ? "fail" : testsOk ? "ok" : "warn",
    detail: `v${process.versions.node}${testsOk ? "" : " (npm test and npm run dev need Node 22.6+)"}`,
    fix: !enginesOk ? "install Node 20.11 or newer" : undefined,
  });

  const entry = buildEntry();
  const built = fs.existsSync(entry);
  checks.push({
    label: "build",
    status: built ? "ok" : "warn",
    detail: built ? entry : "dist/ not found — running from source",
    fix: built ? undefined : "npm run build",
  });

  const model = app.config.model;
  const agent = app.config.agent;
  checks.push({
    label: "config",
    status: model ? "ok" : "warn",
    detail: model ? `model ${model} · agent ${agent}` : "no default model configured",
    fix: model ? undefined : "yourcode config set model <provider/model>",
  });

  const engines = app.engines();

  let providers: Awaited<ReturnType<App["providers"]>> = [];
  try {
    providers = await app.providers();
  } catch {
    providers = [];
  }

  // "configured" is not the same as "will answer". The mock is always
  // configured, Ollama is configured with nothing running, and the CLI engines
  // are configured even when the binary is absent — so each one is probed.
  const usable: string[] = [];
  for (const provider of providers) {
    if (!provider.configured) continue;
    const id = provider.info.id;
    if (id === "mock") continue;
    if (id === "claude-cli") {
      if (engines.claude) usable.push(provider.info.name);
      continue;
    }
    if (id === "codex-cli") {
      if (engines.codex) usable.push(provider.info.name);
      continue;
    }
    if (id === "ollama" || id === "openai-compatible") {
      if (await localReachable(id)) usable.push(provider.info.name);
      continue;
    }
    usable.push(provider.info.name);
  }
  checks.push({
    label: "provider",
    status: usable.length ? "ok" : "warn",
    detail: usable.length ? usable.join(", ") : "nothing can answer yet — the offline mock can still smoke-test the loop",
    fix: usable.length ? undefined : "yourcode auth login anthropic  ·  or start Ollama  ·  or --model mock/yourcode-1",
  });

  const git = await app.git();
  checks.push({
    label: "git",
    status: git ? "ok" : "warn",
    detail: git ? `branch ${git.branch}` : "not a git repository — diffs and checkpoints are limited",
    fix: git ? undefined : "git init",
  });

  const home = globalDir();
  const canWrite = writable(home);
  checks.push({
    label: "state",
    status: canWrite ? "ok" : "fail",
    detail: canWrite ? home : `${home} is not writable`,
    fix: canWrite ? undefined : "set YOURCODE_HOME to a writable directory",
  });

  const skills = app.skillsList();
  checks.push({
    label: "skills",
    status: skills.length ? "ok" : "warn",
    detail: skills.length ? `${skills.length} available` : "none found",
    fix: skills.length ? undefined : "add a SKILL.md under .yourcode/skills/<name>/",
  });

  const desktop = desktopBundle();
  checks.push({
    label: "desktop",
    status: fs.existsSync(desktop) ? "ok" : "warn",
    detail: fs.existsSync(desktop) ? "bundle built" : "not built — only needed for `yourcode desktop`",
    fix: fs.existsSync(desktop) ? undefined : "npm run build:desktop",
  });

  return checks;
}

export async function runDoctor(app: App, flags: { json?: boolean }): Promise<void> {
  const checks = await doctorChecks(app);
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(checks, null, 2)}\n`);
    return;
  }

  const palette = makePalette();
  const symbol = (status: CheckStatus) =>
    status === "ok"
      ? paint("✓", palette.success)
      : status === "warn"
        ? paint("!", palette.warn)
        : paint("✗", palette.danger);

  const width = Math.max(...checks.map((check) => check.label.length));
  process.stdout.write("\n");
  for (const check of checks) {
    process.stdout.write(`  ${symbol(check.status)} ${paint(check.label.padEnd(width), palette.text)}  ${dim(check.detail)}\n`);
    if (check.fix) process.stdout.write(`    ${dim("→")} ${paint(check.fix, palette.accent2)}\n`);
  }

  const failed = checks.filter((check) => check.status === "fail").length;
  const warned = checks.filter((check) => check.status === "warn").length;
  const summary = failed
    ? `${failed} problem${failed === 1 ? "" : "s"} to fix`
    : warned
      ? `${warned} thing${warned === 1 ? "" : "s"} to look at — the CLI will still run`
      : "everything looks good";
  process.stdout.write(`\n  ${dim(summary)}\n\n`);
}
