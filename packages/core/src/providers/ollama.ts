import type { ModelInfo, ProviderInfo } from "@yourcode/protocol";
import { STATIC_MODELS } from "./catalog.ts";
import { parseNDJSON } from "../util/sse.ts";
import {
  joinURL,
  normalizeBaseURL,
  readErrorBody,
  type ModelMessage,
  type Provider,
  type ProviderEvent,
  type ProviderRequest,
} from "./types.ts";

const INFO: ProviderInfo = {
  id: "ollama",
  name: "Ollama (local)",
  kind: "local",
  env: ["OLLAMA_HOST"],
  keyless: true,
  docs: "https://ollama.com/download",
  defaultBaseURL: "http://127.0.0.1:11434",
  supportsBaseURL: true,
};

export function toOllamaMessages(system: string[], messages: ModelMessage[]) {
  const out: Record<string, unknown>[] = [];
  if (system.length) out.push({ role: "system", content: system.join("\n\n") });
  for (const message of messages) {
    if (message.role === "tool") {
      for (const part of message.parts) {
        if (part.type !== "tool-result") continue;
        out.push({ role: "tool", content: part.isError ? `Error: ${part.output}` : part.output, tool_name: part.name });
      }
      continue;
    }
    const text = message.parts
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("");
    const images = message.parts.filter((part) => part.type === "image").map((part) => (part.type === "image" ? part.data : ""));
    const toolCalls = message.parts
      .filter((part) => part.type === "tool-call")
      .map((part) => (part.type === "tool-call" ? { function: { name: part.name, arguments: part.input ?? {} } } : null))
      .filter(Boolean);
    const entry: Record<string, unknown> = { role: message.role, content: text };
    if (images.length) entry.images = images;
    if (toolCalls.length) entry.tool_calls = toolCalls;
    out.push(entry);
  }
  return out;
}

export const ollamaProvider: Provider = {
  info: INFO,
  async models({ baseURL }): Promise<ModelInfo[]> {
    const base = normalizeBaseURL(baseURL ?? process.env.OLLAMA_HOST, INFO.defaultBaseURL!);
    try {
      const response = await fetch(joinURL(base, "api/tags"), { signal: AbortSignal.timeout(3000) });
      if (!response.ok) return STATIC_MODELS.ollama;
      const body = (await response.json()) as { models?: { name: string; details?: { parameter_size?: string } }[] };
      const models = (body.models ?? []).map<ModelInfo>((entry) => ({
        id: `ollama/${entry.name}`,
        provider: "ollama",
        model: entry.name,
        name: `${entry.name}${entry.details?.parameter_size ? ` (${entry.details.parameter_size})` : ""}`,
        context: 32_768,
        output: 8_192,
        cost: { input: 0, output: 0 },
        tools: true,
        reasoning: /r1|reason|think/.test(entry.name),
        vision: /llava|vision|qwen2\.5-vl/.test(entry.name),
        local: true,
        dynamic: true,
      }));
      return models.length ? models : STATIC_MODELS.ollama;
    } catch {
      return STATIC_MODELS.ollama;
    }
  },
  async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    const base = normalizeBaseURL(request.baseURL ?? process.env.OLLAMA_HOST, INFO.defaultBaseURL!);
    const body: Record<string, unknown> = {
      model: request.model.model,
      messages: toOllamaMessages(request.system, request.messages),
      stream: true,
      options: {
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.topP !== undefined ? { top_p: request.topP } : {}),
        ...(request.maxTokens ? { num_predict: request.maxTokens } : {}),
      },
    };
    if (request.tools.length) {
      body.tools = request.tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      }));
    }

    const response = await fetch(joinURL(base, "api/chat"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...request.headers },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok || !response.body) {
      yield* readErrorBody(response);
      return;
    }

    let toolIndex = 0;
    let sawTool = false;
    for await (const raw of parseNDJSON(response.body)) {
      const chunk = raw as {
        message?: { content?: string; thinking?: string; tool_calls?: { function: { name: string; arguments: unknown } }[] };
        done?: boolean;
        prompt_eval_count?: number;
        eval_count?: number;
        error?: string;
      };
      if (chunk.error) {
        yield { type: "error", message: chunk.error };
        continue;
      }
      if (chunk.message?.thinking) yield { type: "reasoning-delta", text: chunk.message.thinking };
      if (chunk.message?.content) yield { type: "text-delta", text: chunk.message.content };
      for (const call of chunk.message?.tool_calls ?? []) {
        sawTool = true;
        toolIndex++;
        const args = call.function.arguments;
        yield {
          type: "tool-call",
          id: `ollama_${Date.now()}_${toolIndex}`,
          name: call.function.name,
          input: (typeof args === "string" ? safeParse(args) : (args as Record<string, unknown>)) ?? {},
        };
      }
      if (chunk.done) {
        yield {
          type: "usage",
          usage: { input: chunk.prompt_eval_count ?? 0, output: chunk.eval_count ?? 0 },
        };
      }
    }
    yield { type: "finish", reason: sawTool ? "tool_calls" : "stop" };
  },
};

function safeParse(input: string): Record<string, unknown> {
  try {
    return JSON.parse(input) as Record<string, unknown>;
  } catch {
    return { _raw: input };
  }
}
