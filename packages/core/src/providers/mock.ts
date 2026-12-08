import type { ProviderInfo } from "@yourcode/protocol";
import { STATIC_MODELS } from "./catalog.ts";
import type { Provider, ProviderEvent, ProviderRequest } from "./types.ts";
import { sleep } from "../util/bus.ts";

const INFO: ProviderInfo = {
  id: "mock",
  name: "YourCode Mock (offline)",
  kind: "local",
  env: [],
  keyless: true,
  docs: "https://yourcode.dev/docs/providers#mock",
};

function lastUserText(request: ProviderRequest): string {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const message = request.messages[i];
    if (message.role !== "user") continue;
    return message.parts
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n");
  }
  return "";
}

function toolResultText(request: ProviderRequest): string | undefined {
  const last = request.messages[request.messages.length - 1];
  if (!last || last.role !== "tool") return undefined;
  return last.parts
    .filter((part) => part.type === "tool-result")
    .map((part) => (part.type === "tool-result" ? `${part.name}: ${part.output.slice(0, 400)}` : ""))
    .join("\n");
}

async function* chunkText(text: string, signal?: AbortSignal): AsyncGenerator<ProviderEvent> {
  const tokens = text.match(/\S+\s*/g) ?? [];
  for (const token of tokens) {
    if (signal?.aborted) return;
    yield { type: "text-delta", text: token };
    await sleep(6, signal);
  }
}

/**
 * Deterministic offline provider. Used for `yourcode --mock`, demos and the E2E suite.
 *
 * Directives (first line of the user message):
 *   TOOL:{"name":"write","input":{...}}   -> emits one or more tool calls
 *   PLAN:                                  -> returns a plan-shaped answer
 */
export const mockProvider: Provider = {
  info: INFO,
  async models() {
    return STATIC_MODELS.mock;
  },
  async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    const text = lastUserText(request);
    const toolResult = toolResultText(request);

    if (toolResult) {
      yield* chunkText(`Done — the tool reported:\n\n\`\`\`\n${toolResult}\n\`\`\`\n\nAnything else you want me to change?`);
      yield { type: "usage", usage: { input: 120, output: 40 } };
      yield { type: "finish", reason: "stop" };
      return;
    }

    if (text.trimStart().startsWith("TOOL:")) {
      const payload = text.trimStart().slice(5).trim();
      const calls = payload
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      yield* chunkText("On it. Let me make that change.\n\n");
      for (const [index, line] of calls.entries()) {
        let parsed: { name?: string; input?: Record<string, unknown> } = {};
        try {
          parsed = JSON.parse(line) as { name?: string; input?: Record<string, unknown> };
        } catch {
          yield { type: "error", message: `Mock directive is not valid JSON: ${line.slice(0, 80)}` };
          yield { type: "finish", reason: "error" };
          return;
        }
        yield {
          type: "tool-call",
          id: `mock_call_${Date.now()}_${index}`,
          name: parsed.name ?? "read",
          input: parsed.input ?? {},
        };
      }
      yield { type: "usage", usage: { input: 200, output: 30 } };
      yield { type: "finish", reason: "tool_calls" };
      return;
    }

    if (text.trimStart().startsWith("DEMO:") || /slugify/i.test(text) || /^run\b/i.test(text.trimStart())) {
      const raw = text.trimStart();
      const scenario = (raw.startsWith("DEMO:") ? raw.slice(5) : raw).trim().toLowerCase();
      if (toolResult) {
        yield* chunkText(
          [
            "Done. Two files changed:",
            "",
            "- `src/slug.ts` — the helper, no dependencies",
            "- `test/slug.test.ts` — table-driven tests for the edge cases",
            "",
            "```ts",
            "export function slugify(input: string): string {",
            "  return input",
            "    .normalize(\"NFKD\")",
            "    .replace(/[\\u0300-\\u036f]/g, \"\")",
            "    .toLowerCase()",
            "    .replace(/[^a-z0-9]+/g, \"-\")",
            "    .replace(/^-+|-+$/g, \"\");",
            "}",
            "```",
            "",
            "Collapses runs of punctuation into a single dash and trims both ends, so `\"  Hello, World!  \"` becomes `hello-world`.",
            "",
            "I have not run the suite yet — say the word and I will.",
          ].join("\n"),
        );
        yield { type: "usage", usage: { input: 640, output: 210 } };
        yield { type: "finish", reason: "stop" };
        return;
      }
      if (scenario.startsWith("run") || scenario.startsWith("test")) {
        yield* chunkText("Running the suite to make sure the helper behaves.\n\n");
        yield { type: "tool-call", id: `mock_call_${Date.now()}`, name: "bash", input: { command: "npm test", description: "Run the unit tests" } };
        yield { type: "finish", reason: "tool_calls" };
        return;
      }
      yield { type: "reasoning-delta", text: "Two small files, no dependencies, tests alongside. That is the whole change." };
      yield* chunkText(
        "I'll add a dependency-free `slugify` helper and a table-driven test next to it.\n\nThe rule: normalize unicode, lowercase, collapse every run of non-alphanumerics into one dash, trim the ends.",
      );
      yield {
        type: "tool-call",
        id: `mock_call_${Date.now()}_a`,
        name: "write",
        input: {
          path: "src/slug.ts",
          content:
            "export function slugify(input: string): string {\n  return input\n    .normalize(\"NFKD\")\n    .replace(/[\\u0300-\\u036f]/g, \"\")\n    .toLowerCase()\n    .replace(/[^a-z0-9]+/g, \"-\")\n    .replace(/^-+|-+$/g, \"\");\n}\n",
        },
      };
      yield {
        type: "tool-call",
        id: `mock_call_${Date.now()}_b`,
        name: "write",
        input: {
          path: "test/slug.test.ts",
          content:
            "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { slugify } from \"../src/slug.ts\";\n\ntest(\"slugify\", () => {\n  assert.equal(slugify(\"Hello, World!\"), \"hello-world\");\n  assert.equal(slugify(\"  Crème brûlée  \"), \"creme-brulee\");\n  assert.equal(slugify(\"a---b\"), \"a-b\");\n  assert.equal(slugify(\"!!!\"), \"\");\n});\n",
        },
      };
      yield { type: "usage", usage: { input: 480, output: 160 } };
      yield { type: "finish", reason: "tool_calls" };
      return;
    }

    if (text.trimStart().startsWith("PLAN:")) {
      const goal = text.replace(/^PLAN:\s*/i, "").trim() || "the requested change";
      const plan = [
        `## Plan — ${goal}`,
        "",
        "I read the project structure and the files that matter. Here is how I would approach it.",
        "",
        "### 1. Understand the current behaviour",
        "- Trace the entry point and the data flow around the area you mentioned.",
        "- Check for existing tests so the change lands with coverage.",
        "",
        "### 2. Make the change",
        "- Keep the public surface stable; add the new behaviour behind it.",
        "- Update types first, then the implementation, then callers.",
        "",
        "### 3. Verify",
        "- Run the unit tests and the type checker.",
        "- Add one regression test for the edge case we discussed.",
        "",
        "> Plan mode is read-only. Switch to **build** when you want me to apply this.",
      ].join("\n");
      yield* chunkText(plan);
      yield { type: "usage", usage: { input: 320, output: 180 } };
      yield { type: "finish", reason: "stop" };
      return;
    }

    const reply = [
      "Here's how I'd think about that:",
      "",
      `You asked: **${text.trim().slice(0, 200) || "(empty prompt)"}**`,
      "",
      "I'm the offline mock model, so I can't reason about your code — but the whole pipeline around me is real:",
      "",
      "1. Your prompt is streamed through the same agent loop the cloud models use.",
      "2. Tools are registered with JSON Schema and gated by the permission engine.",
      "3. Every part is persisted to `~/.yourcode` and broadcast over SSE.",
      "",
      "```ts",
      "// Try a real tool call:",
      '// TOOL:{"name":"write","input":{"path":"hello.txt","content":"hi"}}',
      "```",
      "",
      "Pick a provider with `/model`, or run `yourcode auth login`.",
    ].join("\n");
    yield { type: "reasoning-delta", text: "The user wants a demonstration. I should show the pipeline works end to end." };
    yield* chunkText(reply);
    yield { type: "usage", usage: { input: 150, output: 120 } };
    yield { type: "finish", reason: "stop" };
  },
};
