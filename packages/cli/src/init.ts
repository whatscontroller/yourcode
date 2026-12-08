import fs from "node:fs/promises";
import path from "node:path";
import type { App } from "@yourcode/core";
import { exists, readTextSafe, writeText } from "@yourcode/core";

const AGENTS_MD = `# Project notes for YourCode

YourCode reads this file at the start of every session. Keep it short and factual:
the things a new engineer (or an agent) cannot guess from the code.

## Commands

- Install: \`<fill in>\`
- Test: \`<fill in>\`
- Typecheck: \`<fill in>\`
- Lint: \`<fill in>\`

## Architecture

Describe the main packages, how they talk to each other, and where the entry points are.

## Conventions

- Formatting, naming, error handling, and anything you do not want changed.
- Things that look wrong but are deliberate.

## Never

- Files or directories an agent must not touch.
- Destructive commands that are not allowed in this repository.
`;

const PROJECT_CONFIG = `{
  "$schema": "https://yourcode.dev/schema/config.json",
  "model": "anthropic/claude-sonnet-4-5",
  "agent": "build",
  "permissions": {
    "rules": [
      { "permission": "bash", "pattern": "npm test*", "action": "allow" },
      { "permission": "bash", "pattern": "npm run *", "action": "allow" }
    ]
  }
}
`;

export async function initProject(app: App): Promise<{ created: string[] }> {
  const created: string[] = [];
  const agentsFile = path.join(app.directory, "AGENTS.md");
  if (!(await exists(agentsFile))) {
    const pkg = await readTextSafe(path.join(app.directory, "package.json"));
    let body = AGENTS_MD;
    if (pkg) {
      try {
        const parsed = JSON.parse(pkg) as { scripts?: Record<string, string> };
        const scripts = Object.entries(parsed.scripts ?? {})
          .map(([name, command]) => `- \`npm run ${name}\` — ${command}`)
          .join("\n");
        if (scripts) body = body.replace("- Install: `<fill in>`\n- Test: `<fill in>`\n- Typecheck: `<fill in>`\n- Lint: `<fill in>`", scripts);
      } catch {
        // ignore
      }
    }
    await writeText(agentsFile, body);
    created.push("AGENTS.md");
  }
  const configFile = path.join(app.directory, "yourcode.json");
  if (!(await exists(configFile))) {
    await writeText(configFile, PROJECT_CONFIG);
    created.push("yourcode.json");
  }
  await fs.mkdir(path.join(app.directory, ".yourcode", "agent"), { recursive: true });
  const exampleAgent = path.join(app.directory, ".yourcode", "agent", "docs.md");
  if (!(await exists(exampleAgent))) {
    await writeText(
      exampleAgent,
      `---
description: Documentation writer. Updates README and docs, never source code.
mode: primary
tools:
  bash: false
  edit: true
  write: true
---

You write and maintain documentation. Read the code to be accurate, then update the
relevant Markdown. Keep the existing voice. Never change source files.
`,
    );
    created.push(".yourcode/agent/docs.md");
  }
  return { created };
}
