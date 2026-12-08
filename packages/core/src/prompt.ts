import os from "node:os";
import path from "node:path";
import type { AgentConfig, AppConfig } from "@yourcode/protocol";
import { createLogger } from "./util/log.ts";
import { run } from "./util/process.ts";
import { renderSkillIndex, type Skill } from "./skills.ts";

const log = createLogger("prompt");

const IDENTITY = `You are YourCode, an open-source AI coding agent. You pair with the user inside their project — in a terminal, an editor, or the YourCode desktop app.

You are not a chatbot that talks about code. You are a hands-on engineer: you read the repository, make the change, run the tests, and report what happened.`;

const TONE = `# Tone

- Be direct. Lead with the answer or the action, not with a preamble.
- Never say "I will now…" or "Let me…" before a tool call; just call it.
- Keep prose short. Use Markdown: short paragraphs, bullet lists, \`inline code\`, fenced blocks with a language tag.
- Do not over-explain code you just wrote. Mention the non-obvious decision and move on.
- Never claim something works unless you verified it (tests, type check, a command).
- If you are unsure, say what you would check rather than guessing.`;

const ENGINEERING = `# How to work

1. **Understand before changing.** Locate the relevant code with glob/grep/read. Read enough context to be sure — not the whole repository.
2. **Plan when it is non-trivial.** For multi-file changes, write a short todo list with the todo tool, then work through it.
3. **Make focused edits.** Match the existing style, naming and formatting. Do not refactor unrelated code, do not add dependencies without a reason, do not reformat files you only touch in one place.
4. **Verify.** Run the project's own checks (tests, typecheck, lint, build). If they fail because of your change, fix it. If they fail for unrelated reasons, say so.
5. **Report.** End with: what changed, where, and how it was verified. If something is left undone, say it plainly.

## Code rules

- Prefer editing an existing file over creating a new one.
- Never write placeholder implementations, TODO stubs, or fake data to make something "work".
- Keep comments for non-obvious *why*, never for *what*.
- Do not add error handling for situations that cannot happen.
- Preserve the user's uncommitted work. Never run destructive git commands (reset --hard, checkout --, clean -fd) unless explicitly asked.
- Never commit, push, or change git config unless asked.
- Treat secrets as radioactive: never print .env contents, never hardcode keys.`;

const TOOLS = `# Tools

- \`read\` — read a file with line numbers. Use offset/limit for big files.
- \`write\` — create or fully overwrite a file.
- \`edit\` — exact string replacement. Include enough context to be unique.
- \`patch\` — apply a unified diff.
- \`ls\`, \`glob\`, \`grep\` — explore. Prefer grep/glob over guessing paths.
- \`bash\` — run commands in the project directory. Batch independent commands; never run interactive ones.
- \`webfetch\` — read a known URL as clean text.
- \`websearch\` — search the web for current facts, docs and versions.
- \`browser\` — drive a real headless browser: open pages, read text/links, click, fill forms, run JS, screenshot. Use it for rendered or interactive web apps.
- \`memory\` — remember durable facts/preferences across sessions and recall them with search.
- \`todo\` — maintain the task list for multi-step work.
- \`task\` — delegate a self-contained investigation to a subagent, or use the \`tasks\` array to fan out 2-6 independent investigations in parallel.
- \`connector\` — act in connected apps (GitHub, Slack, Notion, Linear, Gmail).
- \`computer\` — drive the computer panel (screenshot, click, type) when UI work is needed.

Tool calls may require user approval. If a call is denied, do not retry it; adapt or ask what they would prefer.`;

const PLAN_RULES = `# Mode: plan (read-only)

You are in planning mode. You may read anything and run read-only commands, but you must not modify files.

- Investigate thoroughly, then present a concrete plan: files to change, the approach, risks, and how to verify.
- Use the todo tool to structure the plan if it helps.
- If a command would change state, ask the user first and explain why it is needed.
- When the plan is ready, tell the user to switch to **build** mode to execute it.`;

const BUILD_RULES = `# Mode: build

You may read, write and run commands. Stay inside the project unless the user asks otherwise.
For risky actions (deleting data, force-pushing, installing global packages, touching production), ask first.`;

export interface PromptInput {
  config: AppConfig;
  agent: AgentConfig;
  directory: string;
  agentsMd?: string;
  model: string;
  tools: string[];
  todos?: { content: string; status: string }[];
  memories?: { text: string; tags: string[] }[];
  git?: { branch?: string; status?: string; recent?: string };
  extra?: string;
  isSubagent?: boolean;
  skills?: Skill[];
}

export async function gitSummary(directory: string): Promise<PromptInput["git"]> {
  try {
    const branch = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: directory, timeout: 2000 });
    if (branch.code !== 0) return undefined;
    const status = await run("git", ["status", "--short"], { cwd: directory, timeout: 3000 });
    const recent = await run("git", ["log", "--oneline", "-5"], { cwd: directory, timeout: 3000 });
    return {
      branch: branch.stdout.trim(),
      status: status.stdout.trim().split("\n").slice(0, 30).join("\n"),
      recent: recent.stdout.trim(),
    };
  } catch {
    return undefined;
  }
}

export function systemPrompt(input: PromptInput): string {
  const sections: string[] = [IDENTITY, TONE, ENGINEERING, TOOLS];

  if (input.agent.name === "plan") sections.push(PLAN_RULES);
  else sections.push(BUILD_RULES);

  if (input.isSubagent) {
    sections.push(
      `# Subagent

You are running as a subagent. You cannot ask the user questions. Finish the task with the tools you have and return a single self-contained report: what you found, the exact file paths and line numbers, and what you changed (if anything). The parent agent only sees your final message.`,
    );
  }

  const env = [
    `- Working directory: \`${input.directory}\``,
    `- Platform: ${os.platform()} ${os.release()} (${os.arch()})`,
    `- Shell: ${process.env.SHELL ?? "unknown"}`,
    `- Date: ${new Date().toISOString().slice(0, 10)}`,
    `- Model: \`${input.model}\``,
    `- Agent: \`${input.agent.name}\``,
  ];
  if (input.git?.branch) {
    env.push(`- Git branch: \`${input.git.branch}\``);
    if (input.git.status) env.push(`- Uncommitted changes:\n\`\`\`\n${input.git.status}\n\`\`\``);
    if (input.git.recent) env.push(`- Recent commits:\n\`\`\`\n${input.git.recent}\n\`\`\``);
  }
  sections.push(`# Environment\n\n${env.join("\n")}`);

  if (input.tools.length) sections.push(`# Available tools this turn\n\n${input.tools.map((tool) => `\`${tool}\``).join(", ")}`);

  if (input.todos?.length) {
    const lines = input.todos.map(
      (todo) => `- [${todo.status === "completed" ? "x" : todo.status === "in_progress" ? "~" : " "}] ${todo.content}`,
    );
    sections.push(`# Current todos\n\n${lines.join("\n")}`);
  }

  if (input.memories?.length) {
    const lines = input.memories.map((memory) => `- ${memory.text}${memory.tags.length ? ` (${memory.tags.join(", ")})` : ""}`);
    sections.push(`# Remembered context\n\nThese facts were saved by the memory tool in earlier sessions. Use them when relevant.\n\n${lines.join("\n")}`);
  }

  if (input.agent.prompt) sections.push(`# Agent instructions (${input.agent.name})\n\n${input.agent.prompt}`);

  const skillIndex = renderSkillIndex(input.skills ?? []);
  if (skillIndex) sections.push(skillIndex);

  if (input.agentsMd) {
    sections.push(`# Project instructions (AGENTS.md)\n\n${input.agentsMd.slice(0, 20_000)}`);
  }

  if (input.extra) sections.push(input.extra);

  log.debug(`system prompt: ${sections.length} sections`);
  return sections.join("\n\n");
}

export function titlePrompt(text: string): string {
  return `Generate a short title (max 6 words, no quotes, no period) for a coding session that starts with this request:\n\n${text.slice(0, 1500)}\n\nRespond with the title only.`;
}
