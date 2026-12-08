# Providers

YourCode is model-agnostic: every provider implements the same streaming interface, and the agent loop never knows which one it is talking to.

```ts
interface Provider {
  info: ProviderInfo;
  models(env?: ProviderEnv): Promise<ModelInfo[]>;
  stream(request: ProviderRequest): AsyncGenerator<ProviderEvent>;
}
```

`ProviderEvent` is `text-delta`, `reasoning-delta`, `tool-call`, `usage`, `error` or `finish`. Adding a provider means implementing `stream()` and registering it — nothing else changes.

## Selecting a model

Model ids are always `provider/model`:

```
anthropic/claude-sonnet-4-5
openai/gpt-5.1
google/gemini-2.5-pro
ollama/qwen2.5-coder:14b
openai-compatible/qwen3-coder
openrouter/nvidia/nemotron-3-ultra-550b-a55b:free
openrouter/google/gemma-4-31b-it:free
openrouter/openrouter/free
claude-cli/claude
codex-cli/codex
mock/yourcode-1
```

Resolution order for a turn: explicit `--model` / request model → agent `model` → session model → `config.model`.

```bash
yourcode models                          # catalogue with context + price
yourcode --model openai/gpt-5.1          # this session
yourcode run "fix tests" -m ollama/qwen2.5-coder:14b
```

Inside the TUI, `/model` opens the picker; `/model openai/gpt-5.1` sets it directly.

## Credentials

Resolution order per provider:

1. environment variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, …)
2. `~/.yourcode/auth.json` (written by `yourcode auth login`, mode `0600`)
3. `providers.<id>.apiKey` in config (not recommended — config is often committed)

```bash
yourcode auth login anthropic        # prompts, never echoes the key
yourcode auth list
yourcode auth logout anthropic
```

`yourcode providers` shows which providers are ready and which are missing a key.

## Anthropic

- Env: `ANTHROPIC_API_KEY`
- Default base URL: `https://api.anthropic.com`
- Native Messages API: streaming text, thinking blocks, tool_use/tool_result, prompt caching, usage and cost.

## OpenAI

- Env: `OPENAI_API_KEY`
- Default base URL: `https://api.openai.com/v1`
- Chat Completions with streamed tool-call deltas; models enumerated from `/models` when a key is present.

## Google

- Env: `GEMINI_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`
- Default base URL: `https://generativelanguage.googleapis.com`
- `generateContent` streaming with function calling.

## Ollama (local)

- Env: `OLLAMA_HOST` (optional)
- Default base URL: `http://127.0.0.1:11434`
- Models are enumerated at runtime from `/api/tags`; the built-in catalogue is only a starter list.

```jsonc
{ "providers": { "ollama": { "enabled": true, "baseURL": "http://127.0.0.1:11434" } } }
```

```bash
ollama pull qwen2.5-coder:14b
yourcode -m ollama/qwen2.5-coder:14b
```

## OpenRouter

`openrouter` is a cloud provider at `https://openrouter.ai/api/v1` using the OpenAI wire format. Set `OPENROUTER_API_KEY` or run `yourcode auth login openrouter`; the key is stored in `~/.yourcode/auth.json` with mode `0600`.

Models are discovered live from `/api/v1/models`, including the free tier. Good free choices for coding (all `$0` input and output at the time of writing):

| Model id | Context | Notes |
| --- | --- | --- |
| `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | 1M | Strongest free reasoning + tool-calling model; used as the default here. |
| `openrouter/google/gemma-4-31b-it:free` | 262k | Solid general model with tool calling. |
| `openrouter/openrouter/free` | 200k | Router that spreads requests across free models; useful as a fallback. |

Free models have per-minute rate limits and may change; run `yourcode models` to refresh the live catalogue.

## OpenAI-compatible endpoints

Anything that speaks `/v1/chat/completions` with SSE: vLLM, LM Studio, llama.cpp server, OpenRouter, Groq, Together, Fireworks, DeepSeek.

```jsonc
{
  "providers": {
    "openai-compatible": {
      "enabled": true,
      "baseURL": "http://127.0.0.1:1234/v1",
      "apiKey": "not-needed"
    }
  }
}
```

The model list is discovered from `/models`; if discovery fails, use `provider/model` anyway and it will be attempted directly.

## Claude Code and Codex CLIs

If you already pay for Claude Code or ChatGPT/Codex, YourCode can drive those binaries instead of calling an API. No key is needed; the CLI's own login is used.

| Provider | Binary | Override | Notes |
| --- | --- | --- | --- |
| `claude-cli` | `claude` | `YOURCODE_CLAUDE_BIN` | Runs `claude -p … --output-format stream-json --verbose`, parses streamed JSON, maps tool use back to YourCode tool calls. |
| `codex-cli` | `codex` | `YOURCODE_CODEX_BIN` | Runs `codex exec` style JSON output, parses events. |

`yourcode engines` reports detection status. These providers are ideal for the desktop roster: each bot can use a different engine while sharing the same approval UI.

## The mock provider

`mock/yourcode-1` is deterministic and offline. It exists so the whole pipeline — streaming, tools, permissions, persistence, SSE — can be exercised without a key.

| Prompt | Behaviour |
| --- | --- |
| `PLAN: <goal>` | Streams a structured plan. |
| `TOOL:{"name":"write","input":{…}}` | Emits real tool calls (one JSON object per line for multiple). |
| `DEMO:…` or a message mentioning slugify | Two `write` calls: a helper and its test. |
| `run …` | A `bash` call running `npm test`. |
| anything else | Explains the pipeline and how to try a tool call. |

## Pricing and context

`ModelInfo` carries `context`, `output` and per-million `cost`, so the TUI and desktop show a running cost estimate. Local and CLI models are priced at zero. Usage from each provider is accumulated per message and per session.

## Adding a provider

1. Create `packages/core/src/providers/<name>.ts` exporting a `Provider`.
2. Add its `ProviderInfo` (id, kind, env vars, base URL support).
3. Register it in `packages/core/src/providers/index.ts`.
4. Add starter models to `catalog.ts` (optional if the provider enumerates them).
5. Add it to `BUILTIN_PROVIDERS` in `config/defaults.ts`.

Keep the provider free of policy: no permission checks, no file writes, no retries that hide errors. The loop owns those decisions.
