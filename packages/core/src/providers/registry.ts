import type { AppConfig, ModelInfo, ProviderInfo } from "@yourcode/protocol";
import { Auth, envKey } from "../auth.ts";
import { createLogger } from "../util/log.ts";
import { anthropicProvider } from "./anthropic.ts";
import { googleProvider } from "./google.ts";
import { ollamaProvider } from "./ollama.ts";
import { compatibleProvider, openaiProvider, openrouterProvider } from "./openai.ts";
import { claudeCliProvider, codexCliProvider } from "./cli.ts";
import { mockProvider } from "./mock.ts";
import { FALLBACK_MODEL, findStaticModel } from "./catalog.ts";
import type { Provider, ProviderEnv } from "./types.ts";

const log = createLogger("provider");

const PROVIDERS: Record<string, Provider> = {
  anthropic: anthropicProvider,
  openai: openaiProvider,
  google: googleProvider,
  ollama: ollamaProvider,
  "openai-compatible": compatibleProvider,
  openrouter: openrouterProvider,
  "claude-cli": claudeCliProvider,
  "codex-cli": codexCliProvider,
  mock: mockProvider,
};

const ALIASES: Record<string, string> = {
  claude: "anthropic",
  gpt: "openai",
  gemini: "google",
  local: "ollama",
  lmstudio: "openai-compatible",
  vllm: "openai-compatible",
  or: "openrouter",
  llama: "ollama",
  mock: "mock",
};

export class ProviderRegistry {
  private cache = new Map<string, { at: number; models: ModelInfo[] }>();

  constructor(
    private config: AppConfig,
    private auth: Auth,
  ) {}

  updateConfig(config: AppConfig) {
    this.config = config;
    this.cache.clear();
  }

  ids(): string[] {
    return Object.keys(PROVIDERS).filter((id) => this.config.providers[id]?.enabled !== false);
  }

  info(id: string): ProviderInfo | undefined {
    return this.resolveID(id) ? PROVIDERS[this.resolveID(id)!]?.info : undefined;
  }

  resolveID(id: string): string | undefined {
    if (PROVIDERS[id]) return id;
    const alias = ALIASES[id];
    if (alias && PROVIDERS[alias]) return alias;
    return undefined;
  }

  provider(id: string): Provider {
    const resolved = this.resolveID(id);
    if (!resolved) throw new Error(`Unknown provider "${id}". Known providers: ${Object.keys(PROVIDERS).join(", ")}`);
    return PROVIDERS[resolved]!;
  }

  async credentials(providerID: string): Promise<ProviderEnv> {
    const id = this.resolveID(providerID) ?? providerID;
    const stored = await this.auth.get(id);
    const configured = this.config.providers[id] ?? {};
    const apiKey = envKey(id) ?? stored?.apiKey ?? configured.apiKey;
    const baseURL = configured.baseURL ?? stored?.baseURL;
    return { apiKey, baseURL, headers: configured.headers };
  }

  async models(providerID: string, force = false): Promise<ModelInfo[]> {
    const id = this.resolveID(providerID) ?? providerID;
    const cached = this.cache.get(id);
    if (!force && cached && Date.now() - cached.at < 60_000) return cached.models;
    const provider = this.provider(id);
    const credentials = await this.credentials(id);
    let models: ModelInfo[] = [];
    try {
      models = await provider.models(credentials);
    } catch (error) {
      log.warn(`model discovery failed for ${id}`, String(error));
      models = [];
    }
    if (!models.length) models = [];
    this.cache.set(id, { at: Date.now(), models });
    return models;
  }

  async allModels(): Promise<{ provider: ProviderInfo; models: ModelInfo[]; error?: string }[]> {
    const ids = this.ids();
    const results = await Promise.all(
      ids.map(async (id) => {
        const provider = PROVIDERS[id]!;
        try {
          const models = await this.models(id);
          return { provider: provider.info, models };
        } catch (error) {
          return { provider: provider.info, models: [], error: String(error) };
        }
      }),
    );
    return results;
  }

  async resolve(modelID: string | undefined): Promise<{ model: ModelInfo; env: ProviderEnv; provider: Provider }> {
    const requested = modelID || this.config.model;
    const [providerPart, ...rest] = requested.split("/");
    const providerID = this.resolveID(providerPart);
    const modelName = rest.join("/");

    if (!providerID || !modelName) {
      const fallback = findStaticModel(requested) ?? FALLBACK_MODEL;
      const provider = this.provider(fallback.provider);
      return { model: fallback, env: await this.credentials(fallback.provider), provider };
    }

    const provider = this.provider(providerID);
    const known = await this.models(providerID);
    const match = known.find((model) => model.id === requested || model.model === modelName);
    const model: ModelInfo =
      match ?? {
        id: `${providerID}/${modelName}`,
        provider: providerID,
        model: modelName,
        name: modelName,
        context: 128_000,
        output: 16_384,
        cost: { input: 0, output: 0 },
        tools: providerID !== "mock",
        reasoning: false,
        vision: false,
        dynamic: true,
      };

    const env = await this.credentials(providerID);
    const needsKey = provider.info.kind === "cloud" && !provider.info.keyless;
    if (needsKey && !env.apiKey) {
      throw new Error(
        `No API key for ${provider.info.name}. Run \`yourcode auth login ${providerID}\` or set ${provider.info.env[0]}. ` +
          `No key yet? \`yourcode --print --mock "hello"\` runs offline, and \`yourcode doctor\` lists what else is missing.`,
      );
    }
    return { model, env, provider };
  }

  async defaultModel(): Promise<ModelInfo> {
    try {
      return (await this.resolve(this.config.model)).model;
    } catch {
      return FALLBACK_MODEL;
    }
  }
}
