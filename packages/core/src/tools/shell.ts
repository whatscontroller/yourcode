import type { ToolDefinition } from "@yourcode/protocol";
import { runShell } from "../util/process.ts";
import { formatDuration } from "../util/strings.ts";
import { optionalNumber, optionalString, requireString, truncateOutput } from "./shared.ts";

export const bashTool: ToolDefinition = {
  name: "bash",
  title: "Run command",
  description:
    "Execute a shell command in the project directory. Use it for builds, tests, git and scripts. Long output is truncated. Never run interactive commands.",
  kind: "command",
  readOnly: false,
  // Allowed in plan mode, but the plan agent's permission rules still gate every
  // command: read-only git/ls/cat are allowed, anything else asks first.
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to run" },
      description: { type: "string", description: "One short sentence describing why" },
      timeout: { type: "number", description: "Timeout in seconds (default 120, max 600)" },
      cwd: { type: "string", description: "Working directory (default: project root)" },
    },
    required: ["command"],
  },
  async execute(input, ctx) {
    const command = requireString(input, "command");
    const description = optionalString(input, "description");
    const timeout = Math.min(Math.max(optionalNumber(input, "timeout") ?? 120, 1), 600) * 1000;
    const cwd = optionalString(input, "cwd") ?? ctx.directory;

    const result = await runShell(command, {
      cwd,
      timeout,
      signal: ctx.signal,
      env: { YOURCODE: "1", CI: process.env.CI ?? "1", TERM: "dumb", GIT_PAGER: "cat", PAGER: "cat" },
    });

    const parts: string[] = [];
    if (result.stdout.trim()) parts.push(result.stdout.trimEnd());
    if (result.stderr.trim()) parts.push(`[stderr]\n${result.stderr.trimEnd()}`);
    if (result.timedOut) parts.push(`[timed out after ${timeout / 1000}s]`);
    if (result.aborted) parts.push("[aborted]");
    if (result.code !== 0) parts.push(`[exit code ${result.code}]`);

    return {
      title: description ?? command.split("\n")[0].slice(0, 80),
      output: truncateOutput(parts.join("\n\n") || "(no output)"),
      metadata: {
        command,
        exitCode: result.code,
        duration: result.duration,
        durationLabel: formatDuration(result.duration),
        stderr: result.stderr.slice(0, 4000),
      },
    };
  },
};
