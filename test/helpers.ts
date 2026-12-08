import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { App } from "@yourcode/core";

export interface Sandbox {
  root: string;
  home: string;
  project: string;
  app: App;
  cleanup(): Promise<void>;
}

/**
 * Creates an isolated project + YOURCODE_HOME pair so tests never touch the
 * developer's real ~/.yourcode. Each test file runs in its own process, so the
 * env var cannot leak between files.
 */
export async function sandbox(config: Record<string, unknown> = {}): Promise<Sandbox> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "yourcode-test-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(project, { recursive: true });
  process.env.YOURCODE_HOME = home;
  process.env.NO_COLOR = "1";

  const app = await App.create({
    directory: project,
    loadMcp: false,
    config: { model: "mock/yourcode-1", smallModel: "mock/yourcode-1", ...config } as never,
  });

  return {
    root,
    home,
    project,
    app,
    async cleanup() {
      app.dispose();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

export async function waitFor(check: () => boolean | Promise<boolean>, timeout = 8000, label = "condition"): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out after ${timeout}ms waiting for ${label}`);
}

export async function readProject(project: string, relative: string): Promise<string> {
  return fs.readFile(path.join(project, relative), "utf8");
}

export async function fileExists(file: string): Promise<boolean> {
  return Boolean(await fs.stat(file).catch(() => undefined));
}

/** Flattens every part of every message into a compact list for assertions. */
export function partSummary(messages: { role: string; parts: { type: string; [key: string]: unknown }[] }[]) {
  return messages.flatMap((message) =>
    message.parts.map((part) => ({
      role: message.role,
      type: part.type,
      name: typeof part.name === "string" ? part.name : undefined,
      status:
        part.type === "tool" && part.state && typeof part.state === "object"
          ? (part.state as { status?: string }).status
          : undefined,
      text: typeof part.text === "string" ? part.text : undefined,
    })),
  );
}

export const MOCK_WRITE = (relative: string, content: string) =>
  `TOOL:${JSON.stringify({ name: "write", input: { path: relative, content } })}`;
