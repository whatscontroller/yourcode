import path from "node:path";
import type {
  AgentConfig,
  AppConfig,
  Bot,
  ComputerState,
  ConnectorInfo,
  Event,
  Message,
  ModelInfo,
  PermissionDecision,
  PermissionReply,
  PromptRequest,
  ProviderInfo,
  Session,
  Thread,
  ToolInfo,
} from "@yourcode/protocol";
import { newID, VERSION } from "@yourcode/protocol";
import { Auth } from "./auth.ts";
import { loadConfig, saveConfig, merge, type LoadedConfig } from "./config/config.ts";
import { DEFAULT_CONFIG } from "./config/defaults.ts";
import { ProviderRegistry, cliEngineStatus } from "./providers/index.ts";
import { ToolRegistry, readTodos } from "./tools/index.ts";
import { SessionStore, BotStore, type SessionExport } from "./store.ts";
import { PermissionManager } from "./permission.ts";
import { Snapshots } from "./snapshots.ts";
import { ConnectorManager } from "./connectors.ts";
import { LocalComputer } from "./computer.ts";
import { McpManager } from "./mcp.ts";
import { PluginManager } from "./plugins.ts";
import { loadSkills, type Skill } from "./skills.ts";
import { computeStats, type UsageStats } from "./stats.ts";
import { runPrompt, compact, deriveTitle, type AgentHost } from "./agent.ts";
import { Bus } from "./util/bus.ts";
import { globalPath } from "./util/paths.ts";
import { createLogger } from "./util/log.ts";
import { gitSummary } from "./prompt.ts";

const log = createLogger("app");

export interface AppOptions {
  directory?: string;
  config?: Partial<AppConfig>;
  loadMcp?: boolean;
}

export class App implements AgentHost {
  readonly bus = new Bus<Event>();
  config: AppConfig;
  readonly auth: Auth;
  readonly registry: ProviderRegistry;
  readonly tools: ToolRegistry;
  readonly store: SessionStore;
  readonly permissions: PermissionManager;
  readonly snapshots: Snapshots;
  readonly connectors: ConnectorManager;
  readonly computer: LocalComputer;
  readonly mcp: McpManager;
  readonly plugins: PluginManager;
  directory: string;
  agentsMd?: string;
  skills: Skill[];
  private loaded: LoadedConfig;
  private controllers = new Map<string, AbortController>();
  private running = new Set<Promise<unknown>>();

  private constructor(directory: string, loaded: LoadedConfig, skills: Skill[]) {
    this.directory = directory;
    this.loaded = loaded;
    this.config = loaded.config;
    this.agentsMd = loaded.agentsMd;
    this.skills = skills;
    this.auth = new Auth();
    this.registry = new ProviderRegistry(this.config, this.auth);
    this.connectors = new ConnectorManager(this.auth, () => this.config.connectors);
    this.computer = new LocalComputer(directory);
    this.mcp = new McpManager();
    this.plugins = new PluginManager(directory);
    this.tools = new ToolRegistry({ connectors: this.connectors, computer: this.computer });
    this.store = new SessionStore();
    this.snapshots = new Snapshots();
    this.permissions = new PermissionManager(
      (request) => this.emit({ type: "permission.requested", request }),
      (requestID, decision) => this.emit({ type: "permission.resolved", requestID, decision }),
    );
  }

  static async create(options: AppOptions = {}): Promise<App> {
    const directory = path.resolve(options.directory ?? process.cwd());
    const loaded = await loadConfig(directory, options.config ?? {});
    const skills = await loadSkills(directory);
    const app = new App(directory, loaded, skills);
    if (options.loadMcp !== false) await app.plugins.load();
    if (options.loadMcp !== false && Object.keys(app.config.mcp ?? {}).length) {
      await app.mcp.connectAll(app.config.mcp);
      for (const tool of app.mcp.toolDefinitions()) app.tools.register(tool);
    }
    return app;
  }

  emit(event: Event): void {
    this.bus.emit(event);
  }

  subscribe(listener: (event: Event) => void): () => void {
    return this.bus.subscribe(listener);
  }

  /* ---------------------------------------------------------------- */
  /* Sessions                                                         */
  /* ---------------------------------------------------------------- */

  async createSession(input: {
    title?: string;
    agent?: string;
    model?: string;
    botID?: string;
    threadID?: string;
    parentID?: string;
  } = {}): Promise<Session> {
    const session = await this.store.create({
      directory: this.directory,
      title: input.title ?? "New session",
      agent: input.agent ?? this.config.agent ?? "build",
      model: input.model ?? this.config.model,
      botID: input.botID,
      threadID: input.threadID,
      parentID: input.parentID,
    });
    this.emit({ type: "session.created", session });
    log.info(`session created ${session.id}`);
    return session;
  }

  async getSession(id: string): Promise<Session | undefined> {
    return this.store.get(this.directory, id);
  }

  async listSessions(): Promise<Session[]> {
    return this.store.list(this.directory);
  }

  async messages(sessionID: string): Promise<Message[]> {
    return this.store.messages(this.directory, sessionID);
  }

  async deleteSession(id: string): Promise<void> {
    this.abort(id);
    await this.store.delete(this.directory, id);
    this.emit({ type: "session.deleted", sessionID: id });
  }

  async stats(): Promise<UsageStats> {
    return computeStats(await this.listSessions());
  }

  async exportSession(id: string): Promise<SessionExport> {
    return this.store.export(this.directory, id);
  }

  async importSession(payload: SessionExport, options: { keepID?: boolean } = {}): Promise<Session> {
    const session = await this.store.import(this.directory, payload, options);
    this.emit({ type: "session.created", session });
    return session;
  }

  async updateSession(id: string, patch: Partial<Session>): Promise<Session | undefined> {
    const session = this.store.update(id, patch);
    if (session) {
      this.emit({ type: "session.updated", session });
      await this.store.persist(id);
    }
    return session;
  }

  /* ---------------------------------------------------------------- */
  /* Prompting                                                        */
  /* ---------------------------------------------------------------- */

  async prompt(sessionID: string, request: PromptRequest): Promise<{ session: Session; messages: Message[]; text: string }> {
    if (this.controllers.has(sessionID)) throw new Error("This session is already running. Wait for it to finish or abort it.");
    const session = await this.getSession(sessionID);
    if (!session) throw new Error(`Session not found: ${sessionID}`);
    const controller = new AbortController();
    this.controllers.set(sessionID, controller);
    const run = this.executePrompt(sessionID, request, controller);
    this.running.add(run);
    try {
      return await run;
    } finally {
      this.running.delete(run);
    }
  }

  private async executePrompt(sessionID: string, request: PromptRequest, controller: AbortController) {
    try {
      return await runPrompt(this, sessionID, {
        text: request.text,
        agent: request.agent,
        model: request.model,
        attachments: request.attachments,
        instructions: request.instructions,
        signal: controller.signal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error(`prompt failed ${sessionID}`, message);
      this.emit({ type: "session.error", sessionID, error: message });
      this.store.update(sessionID, { status: "error" });
      throw error;
    } finally {
      this.controllers.delete(sessionID);
    }
  }

  abort(sessionID: string): boolean {
    const controller = this.controllers.get(sessionID);
    if (!controller) return false;
    controller.abort();
    this.permissions.rejectAll(sessionID, "The run was aborted");
    this.controllers.delete(sessionID);
    const session = this.store.update(sessionID, { status: "idle" });
    if (session) this.emit({ type: "session.updated", session });
    this.emit({ type: "session.idle", sessionID });
    return true;
  }

  isBusy(sessionID: string): boolean {
    return this.controllers.has(sessionID);
  }

  async revert(sessionID: string, messageID?: string): Promise<{ restored: number; removed: number }> {
    const stored = await this.store.load(this.directory, sessionID);
    if (!stored) throw new Error("Session not found");
    const target =
      messageID ??
      [...stored.messages].reverse().find((message) => message.role === "user" && !message.summary)?.id;
    if (!target) return { restored: 0, removed: 0 };
    const restored = await this.snapshots.restore(sessionID);
    const removed = this.store.truncateAfter(sessionID, target);
    const session = this.store.update(sessionID, {
      revert: { messageID: target, at: Date.now() },
      status: "idle",
    });
    if (session) this.emit({ type: "session.updated", session });
    this.emit({ type: "message.deleted", sessionID, messageID: "all" });
    await this.store.persist(sessionID);
    return { restored, removed };
  }

  async compact(sessionID: string): Promise<number> {
    return compact(this, sessionID);
  }

  /* ---------------------------------------------------------------- */
  /* Permissions                                                      */
  /* ---------------------------------------------------------------- */

  resolvePermission(requestID: string, reply: PermissionReply, answer?: string): boolean {
    return this.permissions.resolve(requestID, {
      reply,
      answer,
      at: Date.now(),
      by: "user",
    } satisfies PermissionDecision);
  }

  /* ---------------------------------------------------------------- */
  /* Config + providers                                               */
  /* ---------------------------------------------------------------- */

  async reloadConfig(): Promise<void> {
    const loaded = await loadConfig(this.directory);
    this.loaded = loaded;
    this.config = loaded.config;
    this.agentsMd = loaded.agentsMd;
    this.skills = await loadSkills(this.directory);
    this.registry.updateConfig(this.config);
    this.emit({ type: "log", level: "info", message: "Configuration reloaded" });
  }

  async updateConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
    this.config = merge(this.config, patch);
    this.registry.updateConfig(this.config);
    await saveConfig(this.loaded.globalFile, this.config);
    return this.config;
  }

  async providers(): Promise<{ info: ProviderInfo; models: ModelInfo[]; configured: boolean; error?: string }[]> {
    const models = await this.registry.allModels();
    return Promise.all(
      models.map(async (entry) => {
        const credentials = await this.registry.credentials(entry.provider.id);
        return {
          info: entry.provider,
          models: entry.models,
          configured: entry.provider.kind !== "cloud" || Boolean(credentials.apiKey),
          error: entry.error,
        };
      }),
    );
  }

  async models(): Promise<ModelInfo[]> {
    const groups = await this.registry.allModels();
    return groups.flatMap((group) => group.models);
  }

  async toolsInfo(): Promise<ToolInfo[]> {
    return this.tools.info();
  }

  /** Skills visible to this project: bundled, global, then project-scoped. */
  skillsList(): Skill[] {
    return this.skills;
  }

  agentList(): AgentConfig[] {
    return Object.values(this.config.agents).filter((agent) => !agent.hidden && agent.mode !== "subagent");
  }

  subagents(): AgentConfig[] {
    return Object.values(this.config.agents).filter((agent) => agent.mode === "subagent");
  }

  async todos(sessionID: string) {
    return readTodos(sessionID);
  }

  async git() {
    return gitSummary(this.directory);
  }

  engines() {
    return cliEngineStatus();
  }

  /* ---------------------------------------------------------------- */
  /* Bots                                                             */
  /* ---------------------------------------------------------------- */

  private botStore = new BotStore();

  async bots(): Promise<Bot[]> {
    return this.botStore.list();
  }

  async bot(id: string): Promise<Bot | undefined> {
    return this.botStore.get(id);
  }

  async createBot(input: Partial<Bot> & { name: string }): Promise<Bot> {
    const bot = await this.botStore.create(input);
    this.emit({ type: "bot.created", bot });
    return bot;
  }

  async updateBot(id: string, patch: Partial<Bot>): Promise<Bot | undefined> {
    const bot = await this.botStore.update(id, patch);
    if (bot) this.emit({ type: "bot.updated", bot });
    return bot;
  }

  async deleteBot(id: string): Promise<boolean> {
    const ok = await this.botStore.remove(id);
    if (ok) this.emit({ type: "bot.deleted", botID: id });
    return ok;
  }

  async threads(botID?: string): Promise<Thread[]> {
    return this.botStore.threads(botID);
  }

  async thread(id: string): Promise<Thread | undefined> {
    return this.botStore.getThread(id);
  }

  async ensureThread(botID: string): Promise<{ bot: Bot; thread: Thread; session: Session }> {
    const bot = await this.botStore.get(botID);
    if (!bot) throw new Error(`Bot not found: ${botID}`);
    const threads = await this.botStore.threads(bot.id);
    const existing = threads[0];
    if (existing) {
      const session = await this.getSession(existing.sessionID);
      if (session) return { bot, thread: existing, session };
    }
    const session = await this.createSession({
      title: "New thread",
      agent: bot.agent,
      model: bot.model,
      botID: bot.id,
    });
    const thread = await this.botStore.createThread({ botID: bot.id, sessionID: session.id });
    this.store.update(session.id, { threadID: thread.id, botID: bot.id });
    this.emit({ type: "thread.updated", thread });
    return { bot, thread, session };
  }

  async createThread(botID: string, title?: string): Promise<Thread> {
    const bot = await this.botStore.get(botID);
    if (!bot) throw new Error(`Bot not found: ${botID}`);
    const session = await this.createSession({
      title: title ?? "New thread",
      agent: bot.agent,
      model: bot.model,
      botID: bot.id,
    });
    const thread = await this.botStore.createThread({ botID: bot.id, sessionID: session.id, title });
    this.store.update(session.id, { threadID: thread.id, botID: bot.id });
    this.emit({ type: "thread.updated", thread });
    return thread;
  }

  async updateThread(id: string, patch: Partial<Thread>): Promise<Thread | undefined> {
    const thread = await this.botStore.updateThread(id, patch);
    if (thread) this.emit({ type: "thread.updated", thread });
    return thread;
  }

  async deleteThread(id: string): Promise<boolean> {
    const thread = await this.botStore.getThread(id);
    if (!thread) return false;
    await this.deleteSession(thread.sessionID);
    const ok = await this.botStore.removeThread(id);
    if (ok) this.emit({ type: "thread.deleted", botID: thread.botID, threadID: id });
    return ok;
  }

  /** Bot chat: ensure a thread, then prompt with the bot's personality and model. */
  async botPrompt(botID: string, request: PromptRequest & { threadID?: string }): Promise<{ session: Session; messages: Message[]; text: string }> {
    const bot = await this.botStore.get(botID);
    if (!bot) throw new Error(`Bot not found: ${botID}`);
    let thread = request.threadID ? await this.botStore.getThread(request.threadID) : undefined;
    if (!thread) thread = (await this.ensureThread(bot.id)).thread;
    const session = await this.getSession(thread.sessionID);
    if (!session) throw new Error("Thread session not found");
    if (session.title === "New thread" || session.title === "New session") {
      await this.updateSession(session.id, { title: deriveTitle(request.text) });
      await this.botStore.updateThread(thread.id, { title: deriveTitle(request.text) });
    }
    const personality = `${bot.personality}\n\nYou are "${bot.name}" (@${bot.handle}). ${bot.tagline}`;
    return this.prompt(session.id, {
      ...request,
      agent: bot.agent,
      model: bot.model,
      instructions: personality,
    });
  }

  /* ---------------------------------------------------------------- */
  /* Integrations                                                     */
  /* ---------------------------------------------------------------- */

  connectorsList(): ConnectorInfo[] {
    return this.connectors.list();
  }

  async connectConnector(id: string, token: string): Promise<ConnectorInfo> {
    const result = await this.connectors.connect(id, token);
    const current = this.config.connectors[id] ?? { enabled: true };
    await this.updateConfig({
      connectors: { ...this.config.connectors, [id]: { ...current, enabled: true, account: result.account } },
    });
    const info = this.connectorsList().find((entry) => entry.id === id)!;
    this.emit({ type: "connector.updated", connector: info });
    return info;
  }

  async disconnectConnector(id: string): Promise<void> {
    await this.connectors.disconnect(id);
    const current = this.config.connectors[id] ?? { enabled: false };
    await this.updateConfig({ connectors: { ...this.config.connectors, [id]: { ...current, enabled: false } } });
    const info = this.connectorsList().find((entry) => entry.id === id)!;
    this.emit({ type: "connector.updated", connector: info });
  }

  computerState(): ComputerState {
    return this.computer.snapshot();
  }

  async computerAct(action: Parameters<LocalComputer["act"]>[0]): Promise<{ ok: boolean; detail: string; screenshot?: string }> {
    const result = await this.computer.act(action);
    this.emit({ type: "computer.updated", computer: this.computer.snapshot() });
    return result;
  }

  mcpStatus() {
    return this.mcp.status();
  }

  async connectMcp(): Promise<void> {
    await this.mcp.connectAll(this.config.mcp);
    for (const tool of this.mcp.toolDefinitions()) this.tools.register(tool);
  }

  /* ---------------------------------------------------------------- */

  version(): string {
    return VERSION;
  }

  sources(): string[] {
    return this.loaded.sources;
  }

  dispose(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    this.mcp.close();
  }

  /** Drain in-flight runs and queued writes so a shutdown cannot leave partial files. */
  async flush(): Promise<void> {
    for (let attempt = 0; attempt < 50 && this.running.size; attempt++) {
      await Promise.allSettled([...this.running]);
    }
    await Promise.all([this.store.flush(), this.botStore.flush()]);
  }
}

export { DEFAULT_CONFIG };
