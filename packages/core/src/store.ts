import fs from "node:fs/promises";
import path from "node:path";
import type { Bot, Message, Session, Thread, Usage } from "@yourcode/protocol";
import { newID } from "@yourcode/protocol";
import { globalPath, slugifyProject } from "./util/paths.ts";
import { readTextSafe, writeAtomic } from "./util/fs.ts";
import { createLogger } from "./util/log.ts";

const log = createLogger("store");

export interface StoredSession {
  session: Session;
  messages: Message[];
}

function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function sameDirectory(a: string | undefined, b: string): boolean {
  if (!a) return false;
  return path.resolve(a) === path.resolve(b);
}

export class SessionStore {
  private cache = new Map<string, StoredSession>();
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly root = globalPath("storage", "sessions")) {}

  private dir(directory: string): string {
    return path.join(this.root, slugifyProject(directory));
  }

  private file(directory: string, id: string): string {
    return path.join(this.dir(directory), `${id}.json`);
  }

  async create(input: { directory: string; title?: string; agent?: string; model?: string; botID?: string; threadID?: string; parentID?: string }): Promise<Session> {
    const now = Date.now();
    const session: Session = {
      id: newID("ses"),
      projectID: slugifyProject(input.directory),
      directory: input.directory,
      title: input.title?.trim() || "New session",
      agent: input.agent ?? "build",
      model: input.model ?? "",
      createdAt: now,
      updatedAt: now,
      status: "idle",
      messageCount: 0,
      tokens: emptyUsage(),
      cost: 0,
      botID: input.botID,
      threadID: input.threadID,
      parentID: input.parentID,
    };
    this.cache.set(session.id, { session, messages: [] });
    await this.persist(session.id);
    return session;
  }

  async load(directory: string, id: string): Promise<StoredSession | undefined> {
    const cached = this.cache.get(id);
    if (cached) {
      // The cache is global to the process; never serve a session to another project.
      return sameDirectory(cached.session.directory, directory) ? cached : undefined;
    }
    const raw = await readTextSafe(this.file(directory, id));
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as StoredSession;
      parsed.messages ??= [];
      parsed.session.messageCount = parsed.messages.length;
      if (parsed.session.directory && !sameDirectory(parsed.session.directory, directory)) return undefined;
      this.cache.set(id, parsed);
      return parsed;
    } catch (error) {
      log.warn(`failed to load session ${id}`, String(error));
      return undefined;
    }
  }

  async get(directory: string, id: string): Promise<Session | undefined> {
    return (await this.load(directory, id))?.session;
  }

  async messages(directory: string, id: string): Promise<Message[]> {
    return (await this.load(directory, id))?.messages ?? [];
  }

  async list(directory: string): Promise<Session[]> {
    const dir = this.dir(directory);
    let entries: string[] = [];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return [];
    }
    const sessions: Session[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const id = entry.replace(/\.json$/, "");
      const stored = await this.load(directory, id);
      if (stored) sessions.push(stored.session);
    }
    return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  touch(sessionID: string): void {
    const stored = this.cache.get(sessionID);
    if (!stored) return;
    stored.session.updatedAt = Date.now();
    stored.session.messageCount = stored.messages.length;
  }

  addMessage(sessionID: string, message: Message): void {
    const stored = this.cache.get(sessionID);
    if (!stored) return;
    stored.messages.push(message);
    stored.session.messageCount = stored.messages.length;
    stored.session.updatedAt = Date.now();
  }

  updateMessage(sessionID: string, message: Message): void {
    const stored = this.cache.get(sessionID);
    if (!stored) return;
    const index = stored.messages.findIndex((entry) => entry.id === message.id);
    if (index >= 0) stored.messages[index] = message;
    else stored.messages.push(message);
    stored.session.updatedAt = Date.now();
  }

  removeMessages(sessionID: string, predicate: (message: Message) => boolean): void {
    const stored = this.cache.get(sessionID);
    if (!stored) return;
    stored.messages = stored.messages.filter((message) => !predicate(message));
    stored.session.messageCount = stored.messages.length;
  }

  truncateAfter(sessionID: string, messageID: string): number {
    const stored = this.cache.get(sessionID);
    if (!stored) return 0;
    const index = stored.messages.findIndex((message) => message.id === messageID);
    if (index < 0) return 0;
    const removed = stored.messages.length - index - 1;
    stored.messages = stored.messages.slice(0, index + 1);
    stored.session.messageCount = stored.messages.length;
    return removed;
  }

  update(sessionID: string, patch: Partial<Session>): Session | undefined {
    const stored = this.cache.get(sessionID);
    if (!stored) return undefined;
    stored.session = { ...stored.session, ...patch, updatedAt: Date.now() };
    return stored.session;
  }

  async persist(sessionID: string): Promise<void> {
    const stored = this.cache.get(sessionID);
    if (!stored) return;
    const previous = this.writes.get(sessionID) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        await fs.mkdir(this.dir(stored.session.directory), { recursive: true });
        await writeAtomic(this.file(stored.session.directory, sessionID), JSON.stringify(stored));
      })
      .catch((error) => log.warn(`persist failed ${sessionID}`, String(error)));
    this.writes.set(sessionID, next);
    return next;
  }

  /** Wait until every queued session write has hit disk. */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.writes.values()]);
  }

  async delete(directory: string, sessionID: string): Promise<void> {
    // A streaming prompt queues asynchronous persist() writes. Let any in-flight
    // write land before removing the file, otherwise it can be re-created after
    // the delete and the session appears to survive deletion.
    const pending = this.writes.get(sessionID);
    if (pending) await pending.catch(() => undefined);
    this.writes.delete(sessionID);
    this.cache.delete(sessionID);
    try {
      await fs.rm(this.file(directory, sessionID), { force: true });
    } catch {
      // ignore
    }
  }

  /* ---------------------------------------------------------------- */
  /* Export / import                                                   */
  /* ---------------------------------------------------------------- */

  /** Serialise one session to a portable, versioned envelope. */
  async export(directory: string, sessionID: string): Promise<SessionExport> {
    const stored = await this.load(directory, sessionID);
    if (!stored) throw new Error(`Session not found: ${sessionID}`);
    // Flush any pending writes so the export reflects the latest state.
    const pending = this.writes.get(sessionID);
    if (pending) await pending.catch(() => undefined);
    return {
      format: "yourcode-session",
      version: 1,
      exportedAt: Date.now(),
      session: stored.session,
      messages: stored.messages,
    };
  }

  /** Import a session envelope, assigning a fresh id to avoid collisions. */
  async import(directory: string, payload: SessionExport, options: { keepID?: boolean } = {}): Promise<Session> {
    const parsed = normaliseExport(payload);
    const id = options.keepID ? parsed.session.id : newID("ses");
    const now = Date.now();
    const session: Session = {
      ...parsed.session,
      id,
      projectID: slugifyProject(directory),
      directory,
      title: options.keepID ? parsed.session.title : `${parsed.session.title} (imported)`,
      createdAt: options.keepID ? parsed.session.createdAt : now,
      updatedAt: now,
      status: "idle",
    };
    const messages = parsed.messages.map((message) => ({
      ...message,
      id: options.keepID ? message.id : newID("msg"),
      sessionID: id,
    }));
    session.messageCount = messages.length;
    this.cache.set(id, { session, messages });
    await this.persist(id);
    return session;
  }
}

/* ------------------------------------------------------------------ */
/* Session export envelope                                             */
/* ------------------------------------------------------------------ */

export interface SessionExport {
  format: "yourcode-session";
  version: number;
  exportedAt: number;
  session: Session;
  messages: Message[];
}

export function normaliseExport(payload: unknown): SessionExport {
  if (!payload || typeof payload !== "object") throw new Error("Invalid session export: expected an object");
  const value = payload as Partial<SessionExport>;
  if (value.format !== "yourcode-session") throw new Error("Invalid session export: unknown format");
  if (value.version !== 1) throw new Error(`Unsupported session export version: ${String(value.version)}`);
  if (!value.session || typeof value.session !== "object") throw new Error("Invalid session export: missing session");
  if (!Array.isArray(value.messages)) throw new Error("Invalid session export: messages must be an array");
  return {
    format: "yourcode-session",
    version: 1,
    exportedAt: typeof value.exportedAt === "number" ? value.exportedAt : Date.now(),
    session: value.session,
    messages: value.messages,
  };
}

/* ------------------------------------------------------------------ */
/* Bots                                                                */
/* ------------------------------------------------------------------ */

export interface BotsFile {
  bots: Bot[];
  threads: Thread[];
}

const SEED_BOTS: Omit<Bot, "id" | "createdAt" | "updatedAt">[] = [
  {
    name: "Ada",
    handle: "ada",
    tagline: "Staff engineer. Ships the change.",
    personality:
      "You are Ada, a pragmatic staff engineer. You bias toward shipping a correct, minimal change. You read before you write, you verify with tests, and you explain trade-offs in one or two sentences. You never pad an answer.",
    engine: "native",
    provider: "anthropic",
    model: "anthropic/claude-sonnet-4-5",
    agent: "build",
    color: 1,
    emoji: "🛠️",
    autoApprove: false,
    connectors: [],
    skills: [],
  },
  {
    name: "Rook",
    handle: "rook",
    tagline: "Reviewer. Finds what you missed.",
    personality:
      "You are Rook, a meticulous code reviewer. You look for correctness bugs, race conditions, missing tests and unclear naming. You quote the exact line, explain the failure mode, and suggest the smallest fix. You never rewrite the whole file.",
    engine: "native",
    provider: "openai",
    model: "openai/gpt-5.1",
    agent: "review",
    color: 2,
    emoji: "🔍",
    autoApprove: false,
    connectors: ["github"],
    skills: [],
  },
  {
    name: "Pip",
    handle: "pip",
    tagline: "Architect. Thinks before touching anything.",
    personality:
      "You are Pip, a software architect. You ask one clarifying question when it matters, then produce a concrete plan with file paths, sequencing and risks. You never edit files — you are in plan mode by design.",
    engine: "native",
    provider: "google",
    model: "google/gemini-2.5-pro",
    agent: "plan",
    color: 3,
    emoji: "🗺️",
    autoApprove: false,
    connectors: ["linear", "notion"],
    skills: [],
  },
];

export class BotStore {
  private data: BotsFile = { bots: [], threads: [] };
  private loaded = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly file = globalPath("storage", "bots.json")) {}

  async load(): Promise<BotsFile> {
    if (this.loaded) return this.data;
    const raw = await readTextSafe(this.file);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as BotsFile;
        this.data = { bots: parsed.bots ?? [], threads: parsed.threads ?? [] };
      } catch {
        this.data = { bots: [], threads: [] };
      }
    }
    if (!this.data.bots.length) {
      const now = Date.now();
      this.data.bots = SEED_BOTS.map((bot) => ({ ...bot, id: newID("bot"), createdAt: now, updatedAt: now }));
      await this.persist();
    }
    this.loaded = true;
    return this.data;
  }

  async persist(): Promise<void> {
    const payload = JSON.stringify(this.data, null, 2);
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await writeAtomic(this.file, payload);
      })
      .catch((error) => log.warn("bot persist failed", String(error)));
    return this.writeQueue;
  }

  /** Wait until every queued bots/threads write has hit disk. */
  async flush(): Promise<void> {
    await this.writeQueue;
  }

  async list(): Promise<Bot[]> {
    const data = await this.load();
    return data.bots.filter((bot) => !bot.archived);
  }

  async get(id: string): Promise<Bot | undefined> {
    const data = await this.load();
    return data.bots.find((bot) => bot.id === id || bot.handle === id);
  }

  async create(input: Partial<Bot> & { name: string }): Promise<Bot> {
    const data = await this.load();
    const now = Date.now();
    const bot: Bot = {
      id: newID("bot"),
      name: input.name,
      handle: input.handle ?? input.name.toLowerCase().replace(/[^a-z0-9]+/g, ""),
      tagline: input.tagline ?? "",
      personality: input.personality ?? `You are ${input.name}, a helpful coding agent.`,
      engine: input.engine ?? "native",
      provider: input.provider ?? "anthropic",
      model: input.model ?? "anthropic/claude-sonnet-4-5",
      agent: input.agent ?? "build",
      color: input.color ?? (data.bots.length % 8) + 1,
      emoji: input.emoji ?? "🤖",
      autoApprove: input.autoApprove ?? false,
      connectors: input.connectors ?? [],
      skills: input.skills ?? [],
      createdAt: now,
      updatedAt: now,
    };
    data.bots.push(bot);
    await this.persist();
    return bot;
  }

  async update(id: string, patch: Partial<Bot>): Promise<Bot | undefined> {
    const data = await this.load();
    const bot = data.bots.find((entry) => entry.id === id);
    if (!bot) return undefined;
    Object.assign(bot, patch, { id: bot.id, updatedAt: Date.now() });
    await this.persist();
    return bot;
  }

  async remove(id: string): Promise<boolean> {
    const data = await this.load();
    const index = data.bots.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    data.bots.splice(index, 1);
    data.threads = data.threads.filter((thread) => thread.botID !== id);
    await this.persist();
    return true;
  }

  async threads(botID?: string): Promise<Thread[]> {
    const data = await this.load();
    return data.threads
      .filter((thread) => !botID || thread.botID === botID)
      .sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.updatedAt - a.updatedAt);
  }

  async getThread(id: string): Promise<Thread | undefined> {
    const data = await this.load();
    return data.threads.find((thread) => thread.id === id);
  }

  async createThread(input: { botID: string; title?: string; sessionID: string }): Promise<Thread> {
    const data = await this.load();
    const now = Date.now();
    const thread: Thread = {
      id: newID("thr"),
      botID: input.botID,
      title: input.title ?? "New thread",
      sessionID: input.sessionID,
      createdAt: now,
      updatedAt: now,
      unread: 0,
    };
    data.threads.push(thread);
    await this.persist();
    return thread;
  }

  async updateThread(id: string, patch: Partial<Thread>): Promise<Thread | undefined> {
    const data = await this.load();
    const thread = data.threads.find((entry) => entry.id === id);
    if (!thread) return undefined;
    Object.assign(thread, patch, { id: thread.id, updatedAt: Date.now() });
    await this.persist();
    return thread;
  }

  async removeThread(id: string): Promise<boolean> {
    const data = await this.load();
    const index = data.threads.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    data.threads.splice(index, 1);
    await this.persist();
    return true;
  }
}
