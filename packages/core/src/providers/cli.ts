import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { ProviderInfo } from "@yourcode/protocol";
import { STATIC_MODELS } from "./catalog.ts";
import { which } from "../util/process.ts";
import type { ModelMessage, Provider, ProviderEvent, ProviderRequest } from "./types.ts";

/** Flattens the conversation into a single prompt for print-mode CLIs. */
export function buildTranscript(system: string[], messages: ModelMessage[], limit = 40_000): string {
  const lines: string[] = [];
  for (const message of messages) {
    const text = message.parts
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n")
      .trim();
    if (!text) continue;
    const label = message.role === "assistant" ? "Assistant" : message.role === "tool" ? "Tool" : "User";
    lines.push(`${label}:\n${text}`);
  }
  const transcript = lines.join("\n\n");
  const systemBlock = system.length ? `${system.join("\n\n")}\n\n---\n\n` : "";
  const combined = systemBlock + transcript;
  return combined.length > limit ? combined.slice(combined.length - limit) : combined;
}

async function* linesOf(child: ChildProcess, signal?: AbortSignal): AsyncGenerator<string> {
  const stream = readline.createInterface({ input: child.stdout! });
  const onAbort = () => child.kill("SIGTERM");
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for await (const line of stream) {
      if (signal?.aborted) break;
      if (line.trim()) yield line;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    stream.close();
  }
}

/**
 * On Windows, npm installs a CLI as a `.cmd` shim, which CreateProcess cannot
 * launch directly — and even through cmd.exe, a multi-line prompt does not
 * survive as an argument. Say that plainly instead of surfacing ENOENT.
 */
function windowsShimNotice(bin: string, envVar: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  const resolved = which(bin);
  if (!resolved || !/\.(cmd|bat)$/i.test(resolved)) return undefined;
  return (
    `${bin} on this machine is a Windows shell shim (${resolved}), and this provider passes the prompt as a ` +
    `command-line argument, which cmd.exe cannot carry across multiple lines. Install the native binary and ` +
    `set ${envVar} to it, or use an API key provider instead.`
  );
}

const CLAUDE_INFO: ProviderInfo = {
  id: "claude-cli",
  name: "Claude Code CLI",
  kind: "cli",
  env: [],
  keyless: true,
  docs: "https://docs.anthropic.com/en/docs/claude-code",
};

export const claudeCliProvider: Provider = {
  info: CLAUDE_INFO,
  async models() {
    return STATIC_MODELS["claude-cli"];
  },
  async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    const bin = process.env.YOURCODE_CLAUDE_BIN || "claude";
    if (!which(bin)) {
      yield { type: "error", message: `Claude Code CLI not found (${bin}). Install it with: npm i -g @anthropic-ai/claude-code` };
      yield { type: "finish", reason: "error" };
      return;
    }
    const claudeShim = windowsShimNotice(bin, "YOURCODE_CLAUDE_BIN");
    if (claudeShim) {
      yield { type: "error", message: claudeShim };
      yield { type: "finish", reason: "error" };
      return;
    }
    const permissionMode = String(request.options?.permissionMode ?? "acceptEdits");
    const args = [
      "-p",
      buildTranscript(request.system, request.messages),
      "--output-format",
      "stream-json",
      "--verbose",
    ];
    if (request.model.model && request.model.model !== "claude") args.push("--model", request.model.model);
    if (permissionMode) args.push("--permission-mode", permissionMode);
    if (request.maxTokens) args.push("--max-turns", "24");

    const child = spawn(bin, args, {
      cwd: request.cwd ?? process.cwd(),
      env: { ...process.env, ...(request.options?.env as Record<string, string> | undefined) },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const tools = new Map<string, { name: string; input: Record<string, unknown> }>();
    let sawText = false;

    for await (const line of linesOf(child, request.signal)) {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === "assistant" && event.message?.content) {
        for (const block of event.message.content as any[]) {
          if (block.type === "text" && block.text) {
            sawText = true;
            yield { type: "text-delta", text: block.text };
          } else if (block.type === "tool_use") {
            tools.set(block.id, { name: block.name, input: block.input ?? {} });
            yield { type: "activity", name: block.name, input: block.input ?? {}, title: block.name };
          } else if (block.type === "thinking" && block.thinking) {
            yield { type: "reasoning-delta", text: block.thinking };
          }
        }
      } else if (event.type === "user" && event.message?.content) {
        for (const block of event.message.content as any[]) {
          if (block.type !== "tool_result") continue;
          const meta = tools.get(block.tool_use_id);
          const output =
            typeof block.content === "string"
              ? block.content
              : Array.isArray(block.content)
                ? block.content.map((part: any) => part.text ?? "").join("\n")
                : "";
          yield {
            type: "activity",
            name: meta?.name ?? "tool",
            input: meta?.input ?? {},
            output: output.slice(0, 4000),
            title: meta?.name ?? "tool",
          };
        }
      } else if (event.type === "result") {
        if (event.usage) {
          yield {
            type: "usage",
            usage: {
              input: event.usage.input_tokens ?? 0,
              output: event.usage.output_tokens ?? 0,
              cacheRead: event.usage.cache_read_input_tokens ?? 0,
            },
          };
        }
        if (event.is_error) yield { type: "error", message: event.result ?? "claude CLI reported an error" };
      }
    }

    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("close", () => resolve());
    });

    if (child.exitCode && child.exitCode !== 0 && !sawText) {
      yield { type: "error", message: stderr.trim() || `claude exited with code ${child.exitCode}` };
      yield { type: "finish", reason: "error" };
      return;
    }
    yield { type: "finish", reason: "stop" };
  },
};

const CODEX_INFO: ProviderInfo = {
  id: "codex-cli",
  name: "Codex CLI",
  kind: "cli",
  env: [],
  keyless: true,
  docs: "https://github.com/openai/codex",
};

export const codexCliProvider: Provider = {
  info: CODEX_INFO,
  async models() {
    return STATIC_MODELS["codex-cli"];
  },
  async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    const bin = process.env.YOURCODE_CODEX_BIN || "codex";
    if (!which(bin)) {
      yield { type: "error", message: `Codex CLI not found (${bin}). Install it with: npm i -g @openai/codex` };
      yield { type: "finish", reason: "error" };
      return;
    }
    const codexShim = windowsShimNotice(bin, "YOURCODE_CODEX_BIN");
    if (codexShim) {
      yield { type: "error", message: codexShim };
      yield { type: "finish", reason: "error" };
      return;
    }
    const args = ["exec", "--json", "--skip-git-repo-check", buildTranscript(request.system, request.messages)];
    if (request.model.model && request.model.model !== "codex") args.push("--model", request.model.model);
    if (request.options?.autoApprove) args.push("--dangerously-bypass-approvals-and-sandbox");
    else args.push("--full-auto");
    if (request.cwd) args.push("--cd", request.cwd);

    const child = spawn(bin, args, {
      cwd: request.cwd ?? process.cwd(),
      env: { ...process.env, ...(request.options?.env as Record<string, string> | undefined) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    let sawText = false;
    for await (const line of linesOf(child, request.signal)) {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      const item = event.item;
      if (event.type === "item.completed" && item) {
        if (item.type === "agent_message" && item.text) {
          sawText = true;
          yield { type: "text-delta", text: item.text };
        } else if (item.type === "reasoning" && item.text) {
          yield { type: "reasoning-delta", text: item.text };
        } else if (item.type === "command_execution") {
          yield {
            type: "activity",
            name: "bash",
            input: { command: item.command },
            output: item.aggregated_output ?? "",
            title: item.command,
          };
        } else if (item.type === "file_change") {
          const paths = (item.changes ?? []).map((change: any) => change.path).join(", ");
          yield { type: "activity", name: "patch", input: { path: paths }, output: item.status ?? "applied", title: paths };
        } else if (item.type === "mcp_tool_call") {
          yield {
            type: "activity",
            name: item.tool ?? "mcp",
            input: item.arguments ?? {},
            output: typeof item.result === "string" ? item.result : JSON.stringify(item.result ?? ""),
            title: item.tool ?? "mcp",
          };
        }
      } else if (event.type === "turn.completed" && event.usage) {
        yield {
          type: "usage",
          usage: { input: event.usage.input_tokens ?? 0, output: event.usage.output_tokens ?? 0 },
        };
      } else if (event.type === "error") {
        yield { type: "error", message: event.message ?? "codex error" };
      }
    }

    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("close", () => resolve());
    });

    if (child.exitCode && child.exitCode !== 0 && !sawText) {
      yield { type: "error", message: stderr.trim() || `codex exited with code ${child.exitCode}` };
      yield { type: "finish", reason: "error" };
      return;
    }
    yield { type: "finish", reason: "stop" };
  },
};

export function cliEngineStatus() {
  return {
    claude: Boolean(which(process.env.YOURCODE_CLAUDE_BIN || "claude")),
    codex: Boolean(which(process.env.YOURCODE_CODEX_BIN || "codex")),
  };
}
