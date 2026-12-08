import fs from "node:fs/promises";
import path from "node:path";
import { globalPath } from "./util/paths.ts";
import { readTextSafe, writeAtomic } from "./util/fs.ts";
import { createLogger } from "./util/log.ts";

const log = createLogger("auth");

export interface Credential {
  apiKey?: string;
  baseURL?: string;
  account?: string;
  updatedAt: number;
}

export type AuthFile = Record<string, Credential>;

export const ENV_KEYS: Record<string, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY", "CLAUDE_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  google: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"],
  ollama: ["OLLAMA_HOST"],
  "openai-compatible": ["OPENAI_COMPATIBLE_API_KEY", "LOCAL_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  groq: ["GROQ_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  xai: ["XAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  together: ["TOGETHER_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
};

export class Auth {
  private data: AuthFile = {};
  private loaded = false;

  constructor(private readonly file = globalPath("auth.json")) {}

  async load(): Promise<AuthFile> {
    if (this.loaded) return this.data;
    const raw = await readTextSafe(this.file);
    if (raw) {
      try {
        this.data = JSON.parse(raw) as AuthFile;
      } catch {
        log.warn("auth.json is corrupt, ignoring");
        this.data = {};
      }
    }
    this.loaded = true;
    return this.data;
  }

  async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await writeAtomic(this.file, JSON.stringify(this.data, null, 2) + "\n");
    try {
      await fs.chmod(this.file, 0o600);
    } catch {
      // best effort on Windows
    }
  }

  async get(provider: string): Promise<Credential | undefined> {
    await this.load();
    return this.data[provider];
  }

  async set(provider: string, credential: Omit<Credential, "updatedAt">): Promise<void> {
    await this.load();
    this.data[provider] = { ...credential, updatedAt: Date.now() };
    await this.save();
  }

  async remove(provider: string): Promise<void> {
    await this.load();
    delete this.data[provider];
    await this.save();
  }

  async list(): Promise<{ provider: string; account?: string; updatedAt: number; hasKey: boolean }[]> {
    await this.load();
    return Object.entries(this.data).map(([provider, credential]) => ({
      provider,
      account: credential.account,
      updatedAt: credential.updatedAt,
      hasKey: Boolean(credential.apiKey),
    }));
  }
}

export function envKey(provider: string): string | undefined {
  for (const key of ENV_KEYS[provider] ?? []) {
    const value = process.env[key];
    if (value) return value;
  }
  return undefined;
}

export function maskKey(key: string | undefined): string {
  if (!key) return "";
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}
