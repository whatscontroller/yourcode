import type { ModelInfo, ProviderInfo } from "@yourcode/protocol";
import { STATIC_MODELS } from "./catalog.ts";
import { parseSSE } from "../util/sse.ts";
import {
  ProviderError,
  joinURL,
  normalizeBaseURL,
  readErrorBody,
  type ModelMessage,
  type Provider,
  type ProviderEvent,
  type ProviderRequest,
} from "./types.ts";

const INFO: ProviderInfo = {
  id: "openai",
  name: "OpenAI",
  kind: "cloud",
  env: ["OPENAI_API_KEY"],
  docs: "https://platform.openai.com/api-keys",
  defaultBaseURL: "https://api.openai.com/v1",
  supportsBaseURL: true,
};

export function toOpenAIMessages(system: string[], messages: ModelMessage[]) {
  const out: Record<string, unknown>[] = [];
  if (system.length) out.push({ role: "system", content: system.join("\n\n") });
  for (const message of messages) {
    if (message.role === "tool") {
      for (const part of message.parts) {
        if (part.type !== "tool-result") continue;
        out.push({
          role: "tool",
          tool_call_id: part.id,
          content: part.isError ? `Error: ${part.output}` : part.output,
        });
      }
      continue;
    }
    const content: Record<string, unknown>[] = [];
    for (const part of message.parts) {
      if (part.type === "text") content.push({ type: "text", text: part.text });
      else if (part.type === "image") {
        content.push({ type: "image_url", image_url: { url: `data:${part.mime};base64,${part.data}` } });
      }
    }
    const toolCalls = message.parts
      .filter((part): part is Extract<typeof part, { type: "tool-call" }> => part.type === "tool-call")
      .map((part) => ({
        id: part.id,
        type: "function",
        function: { name: part.name, arguments: JSON.stringify(part.input ?? {}) },
      }));
    if (message.role === "assistant") {
      const entry: Record<string, unknown> = { role: "assistant" };
      entry.content = content.length ? content : null;
      if (toolCalls.length) entry.tool_calls = toolCalls;
      out.push(entry);
    } else {
      out.push({ role: "user", content: content.length ? content : [{ type: "text", text: "" }] });
    }
  }
  return out;
}

export function toOpenAITools(tools: ProviderRequest["tools"]) {
  return tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

export function createOpenAIProvider(overrides: Partial<ProviderInfo> = {}): Provider {
  const info = { ...INFO, ...overrides };
  return {
    info,
    async models({ apiKey, baseURL, headers }) {
      const base = normalizeBaseURL(baseURL, info.defaultBaseURL!);
      if (apiKey) {
        try {
          const response = await fetch(joinURL(base, "models"), {
            headers: { Authorization: `Bearer ${apiKey}`, ...headers },
            signal: AbortSignal.timeout(8000),
          });
          if (response.ok) {
            const body = (await response.json()) as { data?: { id: string }[] };
            const known = new Map(STATIC_MODELS[info.id]?.map((model) => [model.model, model]) ?? []);
            return (body.data ?? [])
              .map((entry) => entry.id)
              .filter((id) => id && !id.includes("embedding") && !id.includes("whisper") && !id.includes("tts"))
              .sort()
              .map<ModelInfo>((id) => {
                const staticModel = known.get(id);
                if (staticModel) return staticModel;
                return {
                  id: `${info.id}/${id}`,
                  provider: info.id,
                  model: id,
                  name: id,
                  context: 128_000,
                  output: 16_384,
                  cost: { input: 0, output: 0 },
                  tools: true,
                  reasoning: /^(o\d|gpt-5)/.test(id),
                  vision: /gpt-4|gpt-5|o\d/.test(id),
                  dynamic: true,
                };
              });
          }
        } catch {
          // fall through to static list
        }
      }
      return STATIC_MODELS[info.id] ?? [];
    },
    async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
      const base = normalizeBaseURL(request.baseURL, info.defaultBaseURL!);
      const body: Record<string, unknown> = {
        model: request.model.model,
        messages: toOpenAIMessages(request.system, request.messages),
        stream: true,
        stream_options: { include_usage: true },
      };
      if (request.tools.length) {
        body.tools = toOpenAITools(request.tools);
        body.tool_choice = "auto";
      }
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.topP !== undefined) body.top_p = request.topP;
      if (request.maxTokens) {
        body.max_completion_tokens = request.maxTokens;
        body.max_tokens = request.maxTokens;
      }
      Object.assign(body, request.options ?? {});

      const response = await fetch(joinURL(base, "chat/completions"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${request.apiKey ?? ""}`,
          ...request.headers,
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });

      if (!response.ok || !response.body) {
        yield* readErrorBody(response);
        return;
      }

      const pending = new Map<number, { id: string; name: string; args: string }>();
      let finish: "stop" | "tool_calls" | "length" | "content_filter" = "stop";
      let sawText = false;

      for await (const event of parseSSE(response.body, request.signal)) {
        if (event.data === "[DONE]") break;
        let chunk: any;
        try {
          chunk = JSON.parse(event.data);
        } catch {
          continue;
        }
        if (chunk.error) {
          yield { type: "error", message: chunk.error.message ?? "provider error" };
          continue;
        }
        const choice = chunk.choices?.[0];
        if (choice) {
          const delta = choice.delta ?? {};
          const reasoning = delta.reasoning_content ?? delta.reasoning;
          if (typeof reasoning === "string" && reasoning) yield { type: "reasoning-delta", text: reasoning };
          if (typeof delta.content === "string" && delta.content) {
            sawText = true;
            yield { type: "text-delta", text: delta.content };
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const call of delta.tool_calls) {
              const index = typeof call.index === "number" ? call.index : 0;
              const current = pending.get(index) ?? { id: "", name: "", args: "" };
              if (call.id) current.id = call.id;
              if (call.function?.name) current.name += call.function.name;
              if (call.function?.arguments) current.args += call.function.arguments;
              pending.set(index, current);
            }
          }
          if (choice.finish_reason) {
            const reason = String(choice.finish_reason);
            if (reason === "length") finish = "length";
            else if (reason === "content_filter") finish = "content_filter";
            else if (reason === "tool_calls" || reason === "function_call") finish = "tool_calls";
          }
        }
        if (chunk.usage) {
          yield {
            type: "usage",
            usage: {
              input: chunk.usage.prompt_tokens ?? 0,
              output: chunk.usage.completion_tokens ?? 0,
              cacheRead: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
              reasoning: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
            },
          };
        }
      }

      for (const [, call] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
        if (!call.name) continue;
        let input: Record<string, unknown> = {};
        if (call.args.trim()) {
          try {
            input = JSON.parse(call.args) as Record<string, unknown>;
          } catch {
            input = { _raw: call.args };
          }
        }
        yield {
          type: "tool-call",
          id: call.id || `call_${Math.random().toString(36).slice(2, 10)}`,
          name: call.name,
          input,
        };
        finish = "tool_calls";
      }

      yield { type: "finish", reason: pending.size ? "tool_calls" : sawText ? finish : finish };
    },
  };
}

export const openaiProvider = createOpenAIProvider();
export const openrouterProvider = createOpenAIProvider({
  id: "openrouter",
  name: "OpenRouter",
  kind: "cloud",
  env: ["OPENROUTER_API_KEY"],
  defaultBaseURL: "https://openrouter.ai/api/v1",
  docs: "https://openrouter.ai/docs",
  supportsBaseURL: true,
});

export const compatibleProvider = createOpenAIProvider({
  id: "openai-compatible",
  name: "OpenAI-compatible (LM Studio, vLLM, llama.cpp)",
  kind: "local",
  env: ["OPENAI_COMPATIBLE_API_KEY", "LOCAL_API_KEY"],
  defaultBaseURL: "http://127.0.0.1:1234/v1",
  docs: "https://yourcode.dev/docs/providers#openai-compatible",
});

export { ProviderError };
