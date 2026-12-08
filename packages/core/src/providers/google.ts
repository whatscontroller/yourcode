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
  id: "google",
  name: "Google Gemini",
  kind: "cloud",
  env: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
  docs: "https://aistudio.google.com/app/apikey",
  defaultBaseURL: "https://generativelanguage.googleapis.com",
  supportsBaseURL: true,
};

type Part = Record<string, unknown>;

export function toGoogleContents(messages: ModelMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const push = (role: "user" | "model", parts: Part[]) => {
    if (!parts.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) {
      (last.parts as Part[]).push(...parts);
      return;
    }
    out.push({ role, parts });
  };

  for (const message of messages) {
    if (message.role === "tool") {
      const parts: Part[] = [];
      for (const part of message.parts) {
        if (part.type !== "tool-result") continue;
        parts.push({
          functionResponse: {
            name: part.name,
            response: part.isError ? { error: part.output } : { result: part.output },
          },
        });
      }
      push("user", parts);
      continue;
    }
    const parts: Part[] = [];
    for (const part of message.parts) {
      if (part.type === "text" && part.text) parts.push({ text: part.text });
      else if (part.type === "image") parts.push({ inlineData: { mimeType: part.mime, data: part.data } });
      else if (part.type === "tool-call") parts.push({ functionCall: { name: part.name, args: part.input ?? {} } });
    }
    push(message.role === "assistant" ? "model" : "user", parts);
  }
  return out;
}

export const googleProvider: Provider = {
  info: INFO,
  async models({ apiKey, baseURL, headers }) {
    const base = normalizeBaseURL(baseURL, INFO.defaultBaseURL!);
    if (apiKey) {
      try {
        const response = await fetch(joinURL(base, "v1beta/models"), {
          headers: { "x-goog-api-key": apiKey, ...headers },
          signal: AbortSignal.timeout(8000),
        });
        if (response.ok) {
          const body = (await response.json()) as {
            models?: { name: string; displayName?: string; inputTokenLimit?: number; outputTokenLimit?: number; supportedGenerationMethods?: string[] }[];
          };
          const staticMap = new Map(STATIC_MODELS.google.map((model) => [model.model, model]));
          const models = (body.models ?? [])
            .filter((model) => (model.supportedGenerationMethods ?? []).includes("generateContent"))
            .map((model) => model.name.replace(/^models\//, ""))
            .filter((id) => id.includes("gemini"))
            .sort();
          if (models.length) {
            return models.map((id) => {
              const known = staticMap.get(id);
              if (known) return known;
              const info = body.models?.find((model) => model.name === `models/${id}`);
              return {
                id: `google/${id}`,
                provider: "google",
                model: id,
                name: info?.displayName ?? id,
                context: info?.inputTokenLimit ?? 1_048_576,
                output: info?.outputTokenLimit ?? 65_536,
                cost: { input: 0, output: 0 },
                tools: true,
                reasoning: id.includes("2.5") || id.includes("3"),
                vision: true,
                dynamic: true,
              };
            });
          }
        }
      } catch {
        // fall through
      }
    }
    return STATIC_MODELS.google;
  },
  async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    const base = normalizeBaseURL(request.baseURL, INFO.defaultBaseURL!);
    const body: Record<string, unknown> = {
      contents: toGoogleContents(request.messages),
      generationConfig: {
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.topP !== undefined ? { topP: request.topP } : {}),
        ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}),
      },
    };
    if (request.system.length) body.systemInstruction = { parts: [{ text: request.system.join("\n\n") }] };
    if (request.tools.length) {
      body.tools = [
        {
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ];
    }
    Object.assign(body, request.options ?? {});

    const url = joinURL(base, `v1beta/models/${encodeURIComponent(request.model.model)}:streamGenerateContent?alt=sse`);
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": request.apiKey ?? "", ...request.headers },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok || !response.body) {
      yield* readErrorBody(response);
      return;
    }

    let finishReason: string | undefined;
    let emittedTools = 0;

    for await (const event of parseSSE(response.body, request.signal)) {
      let chunk: any;
      try {
        chunk = JSON.parse(event.data);
      } catch {
        continue;
      }
      if (chunk.error) {
        yield { type: "error", message: chunk.error.message ?? "gemini error" };
        continue;
      }
      const candidate = chunk.candidates?.[0];
      if (!candidate) continue;
      for (const part of candidate.content?.parts ?? []) {
        if (typeof part.text === "string" && part.text) {
          if (part.thought) yield { type: "reasoning-delta", text: part.text };
          else yield { type: "text-delta", text: part.text };
        }
        if (part.functionCall) {
          emittedTools++;
          yield {
            type: "tool-call",
            id: `gemini_${Date.now()}_${emittedTools}`,
            name: part.functionCall.name,
            input: (part.functionCall.args ?? {}) as Record<string, unknown>,
          };
        }
      }
      if (candidate.finishReason) finishReason = candidate.finishReason;
      if (chunk.usageMetadata) {
        yield {
          type: "usage",
          usage: {
            input: chunk.usageMetadata.promptTokenCount ?? 0,
            output: chunk.usageMetadata.candidatesTokenCount ?? 0,
            reasoning: chunk.usageMetadata.thoughtsTokenCount ?? 0,
            cacheRead: chunk.usageMetadata.cachedContentTokenCount ?? 0,
          },
        };
      }
    }

    yield {
      type: "finish",
      reason: emittedTools
        ? "tool_calls"
        : finishReason === "MAX_TOKENS"
          ? "length"
          : finishReason === "SAFETY" || finishReason === "PROHIBITED_CONTENT"
            ? "content_filter"
            : "stop",
    };
  },
};
