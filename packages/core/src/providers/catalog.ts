import type { ModelInfo } from "@yourcode/protocol";

interface StaticModel {
  model: string;
  name: string;
  family?: string;
  context: number;
  output: number;
  input: number;
  outputCost: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: boolean;
  vision?: boolean;
}

const ANTHROPIC: StaticModel[] = [
  {
    model: "claude-opus-4-1",
    name: "Claude Opus 4.1",
    family: "claude",
    context: 200_000,
    output: 32_000,
    input: 15,
    outputCost: 75,
    cacheRead: 1.5,
    cacheWrite: 18.75,
    reasoning: true,
    vision: true,
  },
  {
    model: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    family: "claude",
    context: 200_000,
    output: 64_000,
    input: 3,
    outputCost: 15,
    cacheRead: 0.3,
    cacheWrite: 3.75,
    reasoning: true,
    vision: true,
  },
  {
    model: "claude-haiku-4-5",
    name: "Claude Haiku 4.5",
    family: "claude",
    context: 200_000,
    output: 32_000,
    input: 1,
    outputCost: 5,
    cacheRead: 0.1,
    cacheWrite: 1.25,
    reasoning: true,
    vision: true,
  },
  {
    model: "claude-3-5-haiku-latest",
    name: "Claude Haiku 3.5",
    family: "claude",
    context: 200_000,
    output: 8_192,
    input: 0.8,
    outputCost: 4,
    cacheRead: 0.08,
    vision: true,
  },
];

const OPENAI: StaticModel[] = [
  {
    model: "gpt-5.1",
    name: "GPT-5.1",
    family: "gpt",
    context: 400_000,
    output: 128_000,
    input: 1.25,
    outputCost: 10,
    cacheRead: 0.125,
    reasoning: true,
    vision: true,
  },
  {
    model: "gpt-5.1-codex",
    name: "GPT-5.1 Codex",
    family: "gpt",
    context: 400_000,
    output: 128_000,
    input: 1.25,
    outputCost: 10,
    cacheRead: 0.125,
    reasoning: true,
    vision: true,
  },
  {
    model: "gpt-5-mini",
    name: "GPT-5 mini",
    family: "gpt",
    context: 400_000,
    output: 128_000,
    input: 0.25,
    outputCost: 2,
    cacheRead: 0.025,
    reasoning: true,
    vision: true,
  },
  {
    model: "gpt-4.1",
    name: "GPT-4.1",
    family: "gpt",
    context: 1_047_576,
    output: 32_768,
    input: 2,
    outputCost: 8,
    cacheRead: 0.5,
    vision: true,
  },
  {
    model: "gpt-4.1-mini",
    name: "GPT-4.1 mini",
    family: "gpt",
    context: 1_047_576,
    output: 32_768,
    input: 0.4,
    outputCost: 1.6,
    cacheRead: 0.1,
    vision: true,
  },
  {
    model: "o4-mini",
    name: "o4-mini",
    family: "o",
    context: 200_000,
    output: 100_000,
    input: 1.1,
    outputCost: 4.4,
    cacheRead: 0.275,
    reasoning: true,
    vision: true,
  },
];

const GOOGLE: StaticModel[] = [
  {
    model: "gemini-3-pro-preview",
    name: "Gemini 3 Pro (preview)",
    family: "gemini",
    context: 1_048_576,
    output: 65_536,
    input: 2,
    outputCost: 12,
    cacheRead: 0.2,
    reasoning: true,
    vision: true,
  },
  {
    model: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    family: "gemini",
    context: 1_048_576,
    output: 65_536,
    input: 1.25,
    outputCost: 10,
    cacheRead: 0.31,
    reasoning: true,
    vision: true,
  },
  {
    model: "gemini-2.5-flash",
    name: "Gemini 2.5 Flash",
    family: "gemini",
    context: 1_048_576,
    output: 65_536,
    input: 0.3,
    outputCost: 2.5,
    cacheRead: 0.075,
    reasoning: true,
    vision: true,
  },
  {
    model: "gemini-2.5-flash-lite",
    name: "Gemini 2.5 Flash Lite",
    family: "gemini",
    context: 1_048_576,
    output: 65_536,
    input: 0.1,
    outputCost: 0.4,
    cacheRead: 0.025,
    vision: true,
  },
];

const OPENAI_COMPATIBLE_STARTER: StaticModel[] = [
  {
    model: "qwen3-coder-30b",
    name: "Qwen3 Coder 30B",
    family: "qwen",
    context: 262_144,
    output: 32_768,
    input: 0,
    outputCost: 0,
  },
  {
    model: "llama-3.3-70b-instruct",
    name: "Llama 3.3 70B",
    family: "llama",
    context: 131_072,
    output: 8_192,
    input: 0,
    outputCost: 0,
  },
];

const OLLAMA_STARTER: StaticModel[] = [
  { model: "qwen2.5-coder:7b", name: "Qwen2.5 Coder 7B", family: "qwen", context: 32_768, output: 8_192, input: 0, outputCost: 0 },
  { model: "qwen2.5-coder:14b", name: "Qwen2.5 Coder 14B", family: "qwen", context: 32_768, output: 8_192, input: 0, outputCost: 0 },
  { model: "llama3.3:70b", name: "Llama 3.3 70B", family: "llama", context: 131_072, output: 8_192, input: 0, outputCost: 0 },
  { model: "deepseek-r1:14b", name: "DeepSeek R1 14B", family: "deepseek", context: 131_072, output: 16_384, input: 0, outputCost: 0, reasoning: true },
];

function toModelInfo(provider: string, entry: StaticModel, local = false): ModelInfo {
  return {
    id: `${provider}/${entry.model}`,
    provider,
    model: entry.model,
    name: entry.name,
    family: entry.family,
    context: entry.context,
    output: entry.output,
    cost: {
      input: entry.input,
      output: entry.outputCost,
      cacheRead: entry.cacheRead,
      cacheWrite: entry.cacheWrite,
    },
    tools: true,
    reasoning: entry.reasoning ?? false,
    vision: entry.vision ?? false,
    local,
  };
}

const OPENROUTER_STARTER: StaticModel[] = [
  {
    model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    name: "Nemotron 3 Ultra (free)",
    context: 1_000_000,
    output: 32_000,
    input: 0,
    outputCost: 0,
    reasoning: true,
  },
  {
    model: "google/gemma-4-31b-it:free",
    name: "Gemma 4 31B (free)",
    context: 262_144,
    output: 32_000,
    input: 0,
    outputCost: 0,
    reasoning: true,
  },
  {
    model: "openrouter/free",
    name: "OpenRouter Free Router",
    context: 200_000,
    output: 32_000,
    input: 0,
    outputCost: 0,
    reasoning: true,
  },
  {
    model: "deepseek/deepseek-chat-v3-0324:free",
    name: "DeepSeek V3 (free)",
    context: 163_840,
    output: 32_000,
    input: 0,
    outputCost: 0,
    reasoning: true,
  },
  {
    model: "deepseek/deepseek-r1-0528:free",
    name: "DeepSeek R1 (free)",
    context: 163_840,
    output: 32_000,
    input: 0,
    outputCost: 0,
    reasoning: true,
  },
  {
    model: "qwen/qwen3-coder-480b-a35b-instruct:free",
    name: "Qwen3 Coder 480B (free)",
    context: 262_144,
    output: 66_000,
    input: 0,
    outputCost: 0,
    reasoning: true,
  },
  {
    model: "meta-llama/llama-3.3-70b-instruct:free",
    name: "Llama 3.3 70B (free)",
    context: 131_072,
    output: 32_000,
    input: 0,
    outputCost: 0,
  },
  {
    model: "microsoft/mai-ds-r1:free",
    name: "MAI DeepSeek R1 (free)",
    context: 163_840,
    output: 32_000,
    input: 0,
    outputCost: 0,
    reasoning: true,
  },
];

export const STATIC_MODELS: Record<string, ModelInfo[]> = {
  anthropic: ANTHROPIC.map((entry) => toModelInfo("anthropic", entry)),
  openai: OPENAI.map((entry) => toModelInfo("openai", entry)),
  google: GOOGLE.map((entry) => toModelInfo("google", entry)),
  ollama: OLLAMA_STARTER.map((entry) => toModelInfo("ollama", entry, true)),
  "openai-compatible": OPENAI_COMPATIBLE_STARTER.map((entry) => toModelInfo("openai-compatible", entry, true)),
  openrouter: OPENROUTER_STARTER.map((entry) => toModelInfo("openrouter", entry)),
  mock: [
    {
      id: "mock/yourcode-1",
      provider: "mock",
      model: "yourcode-1",
      name: "YourCode Mock (offline)",
      family: "mock",
      context: 128_000,
      output: 8_192,
      cost: { input: 0, output: 0 },
      tools: true,
      reasoning: true,
      vision: false,
      local: true,
    },
  ],
  "claude-cli": [
    {
      id: "claude-cli/claude",
      provider: "claude-cli",
      model: "claude",
      name: "Claude Code CLI",
      family: "claude",
      context: 200_000,
      output: 32_000,
      cost: { input: 0, output: 0 },
      tools: true,
      reasoning: true,
      vision: true,
      local: true,
    },
  ],
  "codex-cli": [
    {
      id: "codex-cli/codex",
      provider: "codex-cli",
      model: "codex",
      name: "Codex CLI",
      family: "codex",
      context: 272_000,
      output: 32_000,
      cost: { input: 0, output: 0 },
      tools: true,
      reasoning: true,
      vision: false,
      local: true,
    },
  ],
};

export const FALLBACK_MODEL: ModelInfo = STATIC_MODELS.anthropic![1]!;

export function findStaticModel(id: string): ModelInfo | undefined {
  for (const models of Object.values(STATIC_MODELS)) {
    const match = models.find((model) => model.id === id);
    if (match) return match;
  }
  return undefined;
}

export function costFor(model: ModelInfo, usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number }): number {
  const perMillion = (tokens: number, price?: number) => ((tokens || 0) / 1_000_000) * (price ?? 0);
  return (
    perMillion(usage.input, model.cost.input) +
    perMillion(usage.output, model.cost.output) +
    perMillion(usage.cacheRead ?? 0, model.cost.cacheRead) +
    perMillion(usage.cacheWrite ?? 0, model.cost.cacheWrite)
  );
}
