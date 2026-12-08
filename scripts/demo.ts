/**
 * Demo environment for screenshots and manual poking.
 *
 *   node --experimental-transform-types scripts/demo.ts [--port 4300] [--shot out.png]
 *
 * Creates a throwaway project + home under /tmp/yourcode-demo, starts the local
 * server against it, seeds a bot thread with a real tool-using turn, then leaves
 * a command waiting for approval so the approval card is on screen.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const demoRoot = "/tmp/yourcode-demo";
const home = path.join(demoRoot, "home");
const project = path.join(demoRoot, "proj");

const args = process.argv.slice(2);
const portFlag = args.indexOf("--port");
const port = portFlag >= 0 ? Number(args[portFlag + 1]) : 4300;
const shotFlag = args.indexOf("--shot");
const shot = shotFlag >= 0 ? path.resolve(args[shotFlag + 1]) : undefined;

async function write(relative: string, content: string) {
  const target = path.join(project, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, "utf8");
}

async function prepare() {
  await fs.rm(demoRoot, { recursive: true, force: true });
  await fs.mkdir(home, { recursive: true });
  await write(
    "package.json",
    JSON.stringify(
      {
        name: "slug-kit",
        private: true,
        type: "module",
        scripts: { test: "node --test test/*.test.ts", typecheck: "tsc --noEmit" },
        devDependencies: { typescript: "^5.7.2" },
      },
      null,
      2,
    ) + "\n",
  );
  await write("README.md", "# slug-kit\n\nTiny utilities for turning titles into URLs.\n");
  await write(
    "src/title.ts",
    `export function titleCase(input: string): string {\n  return input\n    .split(/\\s+/)\n    .filter(Boolean)\n    .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())\n    .join(" ");\n}\n`,
  );
  await write("test/title.test.ts", `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { titleCase } from "../src/title.ts";\n\ntest("titleCase", () => {\n  assert.equal(titleCase("hello world"), "Hello World");\n});\n`);
  await write("yourcode.json", JSON.stringify({ model: "mock/yourcode-1" }, null, 2) + "\n");
}

async function startServer(): Promise<{ child: ChildProcess; url: string; token: string }> {
  const child = spawn(
    process.execPath,
    ["--experimental-transform-types", path.join(root, "packages/server/src/bin.ts"), "--port", String(port), "--directory", project],
    { env: { ...process.env, YOURCODE_HOME: home }, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    if (process.env.DEBUG) process.stderr.write(text);
  });
  const info = await new Promise<{ url: string; token: string }>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("server did not start")), 20_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (line.startsWith("YOURCODE_SERVER ")) {
          clearTimeout(timer);
          resolve(JSON.parse(line.slice("YOURCODE_SERVER ".length)));
        }
      }
    });
    child.once("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
  return { child, ...info };
}

async function main() {
  await prepare();
  const server = await startServer();
  const api = async (pathname: string, init: RequestInit = {}) => {
    const response = await fetch(`${server.url}${pathname}`, {
      ...init,
      headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    if (!response.ok) throw new Error(`${pathname}: ${response.status} ${await response.text()}`);
    return response.json() as Promise<any>;
  };

  const { bots } = await api("/api/bots");
  const ada = bots.find((bot: any) => bot.handle === "ada") ?? bots[0];
  const rook = bots.find((bot: any) => bot.handle === "rook");
  const pip = bots.find((bot: any) => bot.handle === "pip");

  await api(`/api/bots/${ada.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      model: "mock/yourcode-1",
      provider: "mock",
      tagline: "Staff engineer. Ships the change.",
      emoji: "🛠️",
    }),
  });
  if (rook) {
    await api(`/api/bots/${rook.id}`, {
      method: "PATCH",
      body: JSON.stringify({ model: "mock/yourcode-1", provider: "mock", emoji: "🔍", tagline: "Reviewer. Finds what you missed." }),
    });
  }
  if (pip) {
    await api(`/api/bots/${pip.id}`, {
      method: "PATCH",
      body: JSON.stringify({ model: "mock/yourcode-1", provider: "mock", emoji: "🗺️", tagline: "Architect. Thinks before touching anything." }),
    });
  }

  const { thread } = await api(`/api/bots/${ada.id}/threads`, { method: "POST", body: JSON.stringify({ title: "Slugify helper + tests" }) });
  await api(`/api/sessions/${thread.sessionID}`, {
    method: "PATCH",
    body: JSON.stringify({ title: "Slugify helper + tests" }),
  });

  await api(`/api/bots/${ada.id}/prompt`, {
    method: "POST",
    body: JSON.stringify({ text: "Add a slugify helper with tests", threadID: thread.id }),
  });
  for (let attempt = 0; attempt < 60; attempt++) {
    const state = await api(`/api/threads/${thread.id}`);
    if (state.messages.length >= 4 && state.session?.status === "idle") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  await api(`/api/bots/${ada.id}/prompt`, {
    method: "POST",
    body: JSON.stringify({ text: "Run the suite to make sure the helper behaves", threadID: thread.id }),
  });
  let pending = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const state = await api(`/api/threads/${thread.id}`);
    pending = state.messages.some((message: any) =>
      message.parts.some((part: any) => part.type === "tool" && part.state.status === "awaiting-approval"),
    );
    if (pending) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!pending) console.warn("warning: no approval request appeared — the second turn may not have started");

  console.log(JSON.stringify({ url: server.url, token: server.token, bot: ada.id, thread: thread.id, pid: server.child.pid }, null, 2));

  if (shot) {
    const candidates = ["/usr/bin/chromium", "/usr/bin/google-chrome", "chromium"];
    let captured = false;
    for (const binary of candidates) {
      const child = spawn(
        binary,
        [
          "--headless=new",
          "--no-sandbox",
          "--disable-gpu",
          "--hide-scrollbars",
          "--force-device-scale-factor=2",
          "--window-size=1440,900",
          "--virtual-time-budget=9000",
          `--screenshot=${shot}`,
          `${server.url}/?token=${server.token}`,
        ],
        { stdio: "ignore" },
      );
      const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
      if (code === 0 && (await fs.stat(shot).catch(() => undefined))) {
        captured = true;
        break;
      }
    }
    console.log(captured ? `screenshot: ${shot}` : "could not launch a headless browser — open the URL below and capture it yourself");
    server.child.kill("SIGTERM");
    process.exit(0);
  }

  console.log(`\nOpen ${server.url} (token in the URL is injected automatically when served by the server).`);
  console.log("Ctrl+C to stop.");
  process.on("SIGINT", () => {
    server.child.kill("SIGTERM");
    process.exit(0);
  });
  await new Promise(() => {});
}

await main();
