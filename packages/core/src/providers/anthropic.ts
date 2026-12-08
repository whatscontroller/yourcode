import type { ProviderInfo } from "@yourcode/protocol";
import { STATIC_MODELS } from "./catalog.ts";
import { parseSSE } from "../util/sse.ts";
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
  id: "anthropic",
  name: "Anthropic",
  kind: "cloud",
  env: ["ANTHROPIC_API_KEY"],
  docs: "https://console.anthropic.com/settings/keys",
  defaultBaseURL: "https://api.anthropic.com",
  supportsBaseURL: true,
};

type Block = Record<string, unknown>;

export function toAnthropicMessages(messages: ModelMessage[]): Block[] {
  const out: Block[] = [];
  const push = (role: "user" | "assistant", content: Block[]) => {
    if (!content.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) {
      (last.content as Block[]).push(...content);
      return;
    }
    out.push({ role, content });
  };

  for (const message of messages) {
    if (message.role === "tool") {
      const blocks: Block[] = [];
      for (const part of message.parts) {
        if (part.type !== "tool-result") continue;
        blocks.push({
          type: "tool_result",
          tool_use_id: part.id,
          content: part.isError ? `Error: ${part.output}` : part.output,
          ...(part.isError ? { is_error: true } : {}),
        });
      }
      push("user", blocks);
      continue;
    }
    const blocks: Block[] = [];
    for (const part of message.parts) {
      if (part.type === "text" && part.text) blocks.push({ type: "text", text: part.text });
      else if (part.type === "image") {
        blocks.push({
          type: "image",
          source: { type: "base64", media_type: part.mime, data: part.data },
        });
      } else if (part.type === "tool-call") {
        blocks.push({ type: "tool_use", id: part.id, name: part.name, input: part.input ?? {} });
      } else if (part.type === "reasoning" && part.signature) {
        blocks.push({ type: "thinking", thinking: part.text, signature: part.signature });
      }
    }
    push(message.role === "assistant" ? "assistant" : "user", blocks);
  }
  return out;
}

export const anthropicProvider: Provider = {
  info: INFO,
  async models() {
    return STATIC_MODELS.anthropic;
  },
  async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    const base = normalizeBaseURL(request.baseURL, INFO.defaultBaseURL!);
    const body: Record<string, unknown> = {
      model: request.model.model,
      max_tokens: request.maxTokens ?? Math.min(request.model.output, 32_000),
      messages: toAnthropicMessages(request.messages),
      stream: true,
    };
    if (request.system.length) body.system = request.system.join("\n\n");
    if (request.tools.length) {
      body.tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }));
    }
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.topP !== undefined) body.top_p = request.topP;
    Object.assign(body, request.options ?? {});

    const response = await fetch(joinURL(base, "v1/messages"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": request.apiKey ?? "",
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "interleaved-thinking-2025-05-14",
        ...request.headers,
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok || !response.body) {
      yield* readErrorBody(response);
      return;
    }

    const blocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();
    let stopReason = "end_turn";

    for await (const event of parseSSE(response.body, request.signal)) {
      let data: any;
      try {
        data = JSON.parse(event.data);
      } catch {
        continue;
      }
      switch (data.type) {
        case "message_start":
          if (data.message?.usage) {
            yield {
              type: "usage",
              usage: {
                input: data.message.usage.input_tokens ?? 0,
                output: data.message.usage.output_tokens ?? 0,
                cacheRead: data.message.usage.cache_read_input_tokens ?? 0,
                cacheWrite: data.message.usage.cache_creation_input_tokens ?? 0,
              },
            };
          }
          break;
        case "content_block_start": {
          const block = data.content_block ?? {};
          blocks.set(data.index, { type: block.type, id: block.id, name: block.name, json: "" });
          if (block.type === "text" && block.text) yield { type: "text-delta", text: block.text };
          if (block.type === "thinking" && block.thinking) yield { type: "reasoning-delta", text: block.thinking };
          break;
        }
        case "content_block_delta": {
          const delta = data.delta ?? {};
          if (delta.type === "text_delta" && delta.text) yield { type: "text-delta", text: delta.text };
          else if (delta.type === "thinking_delta" && delta.thinking) {
            yield { type: "reasoning-delta", text: delta.thinking };
          } else if (delta.type === "signature_delta" && delta.signature) {
            yield { type: "reasoning-signature", signature: delta.signature };
          } else if (delta.type === "input_json_delta" && delta.partial_json) {
            const current = blocks.get(data.index);
            if (current) current.json += delta.partial_json;
          }
          break;
        }
        case "content_block_stop": {
          const current = blocks.get(data.index);
          if (current?.type === "tool_use" && current.name) {
            let input: Record<string, unknown> = {};
            if (current.json.trim()) {
              try {
                input = JSON.parse(current.json) as Record<string, unknown>;
              } catch {
                input = { _raw: current.json };
              }
            }
            yield {
              type: "tool-call",
              id: current.id ?? `toolu_${Math.random().toString(36).slice(2, 10)}`,
              name: current.name,
              input,
            };
          }
          break;
        }
        case "message_delta":
          if (data.delta?.stop_reason) stopReason = data.delta.stop_reason;
          if (data.usage) {
            yield {
              type: "usage",
              usage: {
                input: 0,
                output: data.usage.output_tokens ?? 0,
              },
            };
          }
          break;
        case "error":
          yield { type: "error", message: data.error?.message ?? "anthropic error" };
          break;
      }
    }

    const hasTools = [...blocks.values()].some((block) => block.type === "tool_use");
    yield {
      type: "finish",
      reason: hasTools
        ? "tool_calls"
        : stopReason === "max_tokens"
          ? "length"
          : stopReason === "refusal"
            ? "content_filter"
            : "stop",
    };
  },
};
