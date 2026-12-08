import readline from "node:readline/promises";
import type { Event, Message } from "@yourcode/protocol";
import { App, formatCost, formatDuration, formatNumber } from "@yourcode/core";
import { createLogger } from "@yourcode/core";

const log = createLogger("print");

export interface PrintOptions {
  app: App;
  sessionID: string;
  text: string;
  model?: string;
  agent?: string;
  json?: boolean;
  yes?: boolean;
  quietTools?: boolean;
}

/** Non-interactive runner: streams assistant text to stdout, tool activity to stderr. */
export async function printPrompt(options: PrintOptions): Promise<{ text: string; messages: Message[] }> {
  const { app, sessionID } = options;
  const printed = new Map<string, number>();
  let wroteText = false;
  let totalText = "";
  const toolStarted = new Map<string, number>();

  const write = (chunk: string) => {
    if (!chunk) return;
    process.stdout.write(chunk);
    wroteText = true;
  };

  const unsubscribe = app.subscribe((event: Event) => {
    if (options.json) return;
    if (event.type === "message.part.updated" && event.sessionID === sessionID) {
      const part = event.part;
      if (part.type === "text") {
        const previous = printed.get(part.id) ?? 0;
        if (part.text.length > previous) {
          write(part.text.slice(previous));
          printed.set(part.id, part.text.length);
        }
      } else if (part.type === "reasoning") {
        const previous = printed.get(part.id) ?? 0;
        if (part.text.length > previous) {
          printed.set(part.id, part.text.length);
          if (process.env.YOURCODE_SHOW_REASONING) process.stderr.write(`\x1b[2m${part.text.slice(previous)}\x1b[0m`);
        }
      }
    }
    if (event.type === "message.part.updated" && event.part.type === "tool" && !options.quietTools) {
      const part = event.part;
      if (part.state.status === "running") toolStarted.set(part.id, Date.now());
      if (part.state.status === "completed") {
        const started = toolStarted.get(part.id) ?? Date.now();
        const title = part.title ?? String(part.input.command ?? part.input.path ?? part.input.pattern ?? "");
        process.stderr.write(
          `\x1b[2m  ● ${part.name}\x1b[0m ${title} \x1b[2m(${formatDuration(Date.now() - started)})\x1b[0m\n`,
        );
      }
      if (part.state.status === "denied") {
        process.stderr.write(`\x1b[2m  ⊘ ${part.name} denied: ${part.state.reason ?? ""}\x1b[0m\n`);
      }
    }
    if (event.type === "session.error") {
      process.stderr.write(`\x1b[31m${event.error}\x1b[0m\n`);
    }
  });

  const approvals = (async () => {
    if (options.yes) {
      app.subscribe((event) => {
        if (event.type === "permission.requested") app.resolvePermission(event.request.id, "always");
      });
      return;
    }
    app.subscribe(async (event) => {
      if (event.type !== "permission.requested") return;
      if (!process.stdin.isTTY) {
        app.resolvePermission(event.request.id, "reject", "Non-interactive run: approval unavailable");
        return;
      }
      const request = event.request;
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      const answer = await rl.question(
        `\n\x1b[33mApprove ${request.tool}?\x1b[0m ${request.title}\n[y] once / [a] always / [n] deny: `,
      );
      rl.close();
      const reply = answer.trim().toLowerCase().startsWith("a") ? "always" : answer.trim().toLowerCase().startsWith("y") ? "once" : "reject";
      app.resolvePermission(request.id, reply);
    });
  })();

  try {
    const result = await app.prompt(sessionID, {
      text: options.text,
      model: options.model,
      agent: options.agent,
    });
    totalText = result.text;
    if (!options.json && wroteText) process.stdout.write("\n");
    return { text: totalText, messages: result.messages };
  } finally {
    unsubscribe();
    await approvals;
  }
}

export function printSummary(app: App, messages: Message[]): void {
  const assistant = [...messages].reverse().find((message) => message.role === "assistant");
  if (!assistant?.usage) return;
  const total = assistant.usage.input + assistant.usage.output;
  if (!total) return;
  process.stderr.write(
    `\x1b[2m${formatNumber(total)} tokens · ${formatCost(assistant.cost ?? 0)}\x1b[0m\n`,
  );
  log.debug("printed summary");
}
