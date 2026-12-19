/**
 * End-to-end smoke test for the real binaries: the CLI in print mode, the HTTP
 * server with its event stream, and the built desktop bundle.
 *
 *   npm run test:e2e
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer } from "@yourcode/server";

const ROOT = path.resolve(import.meta.dirname, "..");
const CLI = path.join(ROOT, "packages/cli/src/index.ts");

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function cli(args: string[], env: Record<string, string>, cwd: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--experimental-transform-types", CLI, ...args], {
      cwd,
      env: { ...process.env, ...env, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`CLI timed out: yourcode ${args.join(" ")}`));
    }, 60_000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 0, stdout, stderr });
    });
  });
}

const checks: string[] = [];
function ok(label: string): void {
  checks.push(label);
  process.stdout.write(`  \x1b[32m✓\x1b[0m ${label}\n`);
}

async function main(): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "yourcode-e2e-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(project, { recursive: true });
  process.env.YOURCODE_HOME = home;
  await fs.writeFile(path.join(project, "yourcode.json"), JSON.stringify({ model: "mock/yourcode-1" }, null, 2));
  const env = { YOURCODE_HOME: home };

  process.stdout.write("\nYourCode end-to-end\n\n");

  try {
    /* ---------------- CLI ---------------- */

    const version = await cli(["--version"], env, project);
    assert.equal(version.code, 0);
    assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);
    ok(`CLI reports version ${version.stdout.trim()}`);

    const help = await cli(["--help"], env, project);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /yourcode serve/);
    assert.match(help.stdout, /--mock/);
    ok("CLI help lists commands and flags");

    const plan = await cli(["run", "PLAN: add a health endpoint", "--mock"], env, project);
    assert.equal(plan.code, 0, plan.stderr);
    assert.match(plan.stdout, /## Plan/);
    ok("print mode streams a plan from the offline model");

    const write = await cli(
      ["run", `TOOL:${JSON.stringify({ name: "write", input: { path: "e2e.txt", content: "hello from e2e\n" } })}`, "--mock", "-y"],
      env,
      project,
    );
    assert.equal(write.code, 0, write.stderr);
    assert.equal(await fs.readFile(path.join(project, "e2e.txt"), "utf8"), "hello from e2e\n");
    ok("print mode executes an approved tool call");

    const models = await cli(["models"], env, project);
    assert.equal(models.code, 0);
    assert.match(models.stdout, /mock\/yourcode-1/);
    ok("CLI lists the model catalog");

    const agents = await cli(["agents"], env, project);
    assert.equal(agents.code, 0);
    assert.match(agents.stdout, /build/);
    assert.match(agents.stdout, /plan/);
    ok("CLI lists agents and modes");

    const skills = await cli(["skills"], env, project);
    assert.equal(skills.code, 0);
    assert.match(skills.stdout, /analysis-toolkit/);
    ok("CLI lists available skills");

    const doctor = await cli(["doctor"], env, project);
    assert.equal(doctor.code, 0);
    assert.match(doctor.stdout, /node/);
    assert.match(doctor.stdout, /build/);
    assert.match(doctor.stdout, /skills/);
    const doctorJson = await cli(["doctor", "--json"], env, project);
    assert.equal(doctorJson.code, 0);
    const doctorChecks = JSON.parse(doctorJson.stdout) as { label: string; status: string }[];
    assert.ok(doctorChecks.every((check) => ["ok", "warn", "fail"].includes(check.status)));
    ok("doctor reports preflight checks as JSON");

    const init = await cli(["init"], env, project);
    assert.equal(init.code, 0);
    assert.match(await fs.readFile(path.join(project, "AGENTS.md"), "utf8"), /Project notes/);
    ok("init scaffolds AGENTS.md");

    /* ---------------- server ---------------- */

    const server = await createServer({ directory: project, port: 0, silent: true, token: "e2e-token" });
    const api = async (pathname: string, init: RequestInit = {}) => {
      const response = await fetch(server.url + pathname, {
        ...init,
        headers: { "Content-Type": "application/json", Authorization: "Bearer e2e-token", ...(init.headers as object) },
      });
      return { status: response.status, body: await response.json() };
    };

    const health = await api("/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    ok(`server boots on ${server.url}`);

    const modelsApi = await api("/api/models");
    assert.ok(modelsApi.body.models.length > 5);
    ok(`${modelsApi.body.models.length} models exposed over the API`);

    const configApi = await api("/api/config");
    const toolNames = (configApi.body.tools ?? []).map((tool: { name: string }) => tool.name);
    for (const name of ["websearch", "browser", "memory"]) {
      assert.ok(toolNames.includes(name), `${name} is exposed over the API`);
    }
    ok(`power tools exposed over the API (${toolNames.length} tools total)`);

    const created = await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "E2E" }) });
    const sessionID = created.body.session.id as string;

    const events: string[] = [];
    const streamResponse = await fetch(`${server.url}/api/event?token=e2e-token`);
    const reader = streamResponse.body!.getReader();
    const decoder = new TextDecoder();
    const pump = (async () => {
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const line = frame.split("\n").find((entry) => entry.startsWith("data: "));
          if (line) events.push(JSON.parse(line.slice(6)).type);
        }
      }
    })();

    await api(`/api/sessions/${sessionID}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text: `TOOL:${JSON.stringify({ name: "write", input: { path: "api.txt", content: "from api\n" } })}` }),
    });

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const read = await api(`/api/sessions/${sessionID}`);
      if (read.body.messages.length >= 4) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const read = await api(`/api/sessions/${sessionID}`);
    assert.ok(read.body.messages.length >= 4, "user + assistant + tool + assistant");
    assert.equal(await fs.readFile(path.join(project, "api.txt"), "utf8"), "from api\n");
    ok("server runs the full tool loop and streams events");

    assert.ok(events.includes("server.connected"));
    assert.ok(events.includes("message.completed"));
    ok(`SSE delivered ${events.length} events`);
    reader.cancel().catch(() => undefined);
    await pump.catch(() => undefined);

    await server.close();
    ok("server shuts down cleanly");

    /* ---------------- desktop bundle ---------------- */

    const index = path.join(ROOT, "apps/desktop/dist/index.html");
    const html = await fs.readFile(index, "utf8").catch(() => "");
    assert.match(html, /<div id="root">/);
    const assets = await fs.readdir(path.join(ROOT, "apps/desktop/dist/assets"));
    assert.ok(assets.some((file) => file.endsWith(".js")));
    assert.ok(assets.some((file) => file.endsWith(".css")));
    ok("desktop bundle is built and self-contained");

    process.stdout.write(`\n\x1b[32m${checks.length} checks passed\x1b[0m\n\n`);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`\n\x1b[31me2e failed:\x1b[0m ${error instanceof Error ? error.stack : String(error)}\n\n`);
  process.exit(1);
});
