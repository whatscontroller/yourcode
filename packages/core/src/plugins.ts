import fs from "node:fs/promises";
import path from "node:path";
import type { Event } from "@yourcode/protocol";
import { globalPath } from "./util/paths.ts";
import { readTextSafe } from "./util/fs.ts";
import { parseJsonc } from "./config/config.ts";
import { createLogger } from "./util/log.ts";

const log = createLogger("plugins");

export type PluginHook = "onLoad" | "onSession" | "onMessage" | "onToolCall" | "onIdle";

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  author?: string;
  enabled: boolean;
  hooks: Partial<Record<PluginHook, string>>;
  permissions?: string[];
  config?: Record<string, unknown>;
}

export interface LoadedPlugin {
  id: string;
  manifest: PluginManifest;
  dir: string;
  /** recorded hook names for introspection */
  registeredHooks: PluginHook[];
  errors: string[];
}

export interface PluginContext {
  directory: string;
  sessionID?: string;
  emit(event: Event): void;
  log(level: "info" | "warn" | "error", message: string): void;
}

function normaliseManifest(raw: unknown): PluginManifest | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name) return undefined;
  const hooks: PluginManifest["hooks"] = {};
  const rawHooks = value.hooks && typeof value.hooks === "object" ? (value.hooks as Record<string, unknown>) : {};
  for (const hook of ["onLoad", "onSession", "onMessage", "onToolCall", "onIdle"] as PluginHook[]) {
    if (typeof rawHooks[hook] === "string") hooks[hook] = rawHooks[hook] as string;
  }
  return {
    name,
    version: typeof value.version === "string" ? value.version : "0.0.0",
    description: typeof value.description === "string" ? value.description : undefined,
    author: typeof value.author === "string" ? value.author : undefined,
    enabled: value.enabled !== false,
    hooks,
    permissions: Array.isArray(value.permissions) ? value.permissions.map(String) : undefined,
    config: value.config && typeof value.config === "object" ? (value.config as Record<string, unknown>) : undefined,
  };
}

const MANIFEST_NAMES = ["plugin.json", "plugin.jsonc", "yourcode-plugin.json"];

async function loadFromDir(root: string, scope: "global" | "project"): Promise<LoadedPlugin[]> {
  const out: LoadedPlugin[] = [];
  let entries: string[] = [];
  try {
    entries = await fs.readdir(root);
  } catch {
    return out;
  }
  for (const entry of entries.sort()) {
    const dir = path.join(root, entry);
    let stat;
    try {
      stat = await fs.stat(dir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    let manifestText: string | undefined;
    for (const candidate of MANIFEST_NAMES) {
      const text = await readTextSafe(path.join(dir, candidate));
      if (text !== undefined) {
        manifestText = text;
        break;
      }
    }
    if (!manifestText) continue;
    let manifest: PluginManifest | undefined;
    try {
      manifest = normaliseManifest(parseJsonc(manifestText));
    } catch (error) {
      log.warn(`plugin ${entry}: invalid manifest`, String(error));
      continue;
    }
    if (!manifest) {
      log.warn(`plugin ${entry}: missing name`);
      continue;
    }
    const errors: string[] = [];
    for (const [hook, file] of Object.entries(manifest.hooks)) {
      if (!await readTextSafe(path.join(dir, file!))) errors.push(`missing hook file: ${file}`);
    }
    out.push({
      id: `${scope}:${entry}`,
      manifest,
      dir,
      registeredHooks: Object.keys(manifest.hooks) as PluginHook[],
      errors,
    });
  }
  return out;
}

/**
 * Manages lightweight, manifest-driven plugins. Plugins declare hook files;
 * this manager records and dispatches hook invocations to a sink function so
 * the host can decide how to execute them (e.g. via a sandbox or a script).
 */
export class PluginManager {
  private plugins = new Map<string, LoadedPlugin>();
  private sink?: (plugin: LoadedPlugin, hook: PluginHook, context: PluginContext) => Promise<void> | void;

  constructor(private readonly projectDirectory: string) {}

  async load(): Promise<LoadedPlugin[]> {
    this.plugins.clear();
    const roots = [
      { root: globalPath("plugins"), scope: "global" as const },
      { root: path.join(this.projectDirectory, ".yourcode", "plugins"), scope: "project" as const },
    ];
    for (const { root, scope } of roots) {
      for (const plugin of await loadFromDir(root, scope)) {
        if (!plugin.manifest.enabled) continue;
        this.plugins.set(plugin.id, plugin);
      }
    }
    return this.list();
  }

  list(): LoadedPlugin[] {
    return [...this.plugins.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): LoadedPlugin | undefined {
    return this.plugins.get(id);
  }

  setSink(sink: (plugin: LoadedPlugin, hook: PluginHook, context: PluginContext) => Promise<void> | void): void {
    this.sink = sink;
  }

  async dispatch(hook: PluginHook, context: PluginContext): Promise<void> {
    for (const plugin of this.list()) {
      if (!plugin.manifest.hooks[hook] || !this.sink) continue;
      try {
        await this.sink(plugin, hook, context);
      } catch (error) {
        plugin.errors.push(`${hook} failed: ${error instanceof Error ? error.message : String(error)}`);
        log.warn(`plugin ${plugin.id} hook ${hook} failed`, String(error));
      }
    }
  }

  info(): { id: string; name: string; version: string; enabled: boolean; hooks: PluginHook[]; errors: string[] }[] {
    return this.list().map((plugin) => ({
      id: plugin.id,
      name: plugin.manifest.name,
      version: plugin.manifest.version,
      enabled: plugin.manifest.enabled,
      hooks: plugin.registeredHooks,
      errors: plugin.errors,
    }));
  }
}

export { normaliseManifest };
