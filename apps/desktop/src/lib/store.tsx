import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type {
  Bot,
  ComputerAction,
  ComputerState,
  ConnectorInfo,
  Message,
  ModelInfo,
  PermissionReply,
  PermissionRequest,
  Session,
  Thread,
} from "@yourcode/protocol";
import { api, subscribe, type ConfigPayload } from "./api";

export type PanelTab = "computer" | "apps" | "files" | "activity";

export const DESKTOP_THEMES = [
  "midnight", "daylight", "aurora", "dracula", "nord",
  "gruvbox", "forest", "ocean", "ember", "cyberpunk", "mono",
] as const;
export type DesktopTheme = (typeof DESKTOP_THEMES)[number];
export function isDesktopTheme(value: string | null): value is DesktopTheme {
  return Boolean(value && (DESKTOP_THEMES as readonly string[]).includes(value));
}

interface Toast {
  id: number;
  kind: "info" | "error" | "success";
  text: string;
}

interface Store {
  ready: boolean;
  connection: "connecting" | "online" | "offline";
  error?: string;
  bots: Bot[];
  threads: Thread[];
  activeBot?: Bot;
  activeThread?: Thread;
  session?: Session;
  messages: Message[];
  permissions: PermissionRequest[];
  config?: ConfigPayload;
  models: ModelInfo[];
  credentials: { provider: string; hasKey: boolean; account?: string }[];
  connectors: ConnectorInfo[];
  computer?: ComputerState;
  mcp: { name: string; tools: number; error?: string }[];
  engines: { claude: boolean; codex: boolean };
  git?: { branch?: string; status?: string; recent?: string };
  busy: boolean;
  panel: PanelTab | null;
  toasts: Toast[];
  selectBot(id: string): Promise<void>;
  selectThread(id: string): Promise<void>;
  newThread(): Promise<void>;
  deleteThread(id: string): Promise<void>;
  send(text: string): Promise<void>;
  abort(): Promise<void>;
  approve(id: string, reply: PermissionReply, answer?: string): Promise<void>;
  revert(): Promise<void>;
  computerAct(action: ComputerAction): Promise<void>;
  connect(id: string, token: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  saveKey(provider: string, key: string): Promise<void>;
  removeKey(provider: string): Promise<void>;
  saveConfig(patch: Record<string, unknown>): Promise<void>;
  createBot(input: Partial<Bot> & { name: string }): Promise<Bot | undefined>;
  updateBot(id: string, patch: Partial<Bot>): Promise<void>;
  refreshBots(): Promise<void>;
  setPanel(tab: PanelTab | null): void;
  toast(kind: Toast["kind"], text: string): void;
  dismissToast(id: number): void;
  setTheme(theme: DesktopTheme): void;
  theme: DesktopTheme;
}

const Context = createContext<Store | null>(null);

export function useStore(): Store {
  const store = useContext(Context);
  if (!store) throw new Error("useStore must be used inside StoreProvider");
  return store;
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState<"connecting" | "online" | "offline">("connecting");
  const [error, setError] = useState<string | undefined>();
  const [bots, setBots] = useState<Bot[]>([]);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeBot, setActiveBot] = useState<Bot | undefined>();
  const [activeThread, setActiveThread] = useState<Thread | undefined>();
  const [session, setSession] = useState<Session | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [config, setConfig] = useState<ConfigPayload | undefined>();
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [credentials, setCredentials] = useState<{ provider: string; hasKey: boolean; account?: string }[]>([]);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [computer, setComputer] = useState<ComputerState | undefined>();
  const [mcp, setMcp] = useState<{ name: string; tools: number; error?: string }[]>([]);
  const [engines, setEngines] = useState({ claude: false, codex: false });
  const [git, setGit] = useState<{ branch?: string; status?: string; recent?: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [theme, setThemeState] = useState<DesktopTheme>(() => {
    const stored = localStorage.getItem("yourcode.theme");
    return isDesktopTheme(stored) ? stored : "midnight";
  });
  const activeBotRef = useRef<Bot | undefined>(undefined);
  const activeThreadRef = useRef<Thread | undefined>(undefined);
  const sessionRef = useRef<Session | undefined>(undefined);
  activeBotRef.current = activeBot;
  activeThreadRef.current = activeThread;
  sessionRef.current = session;

  const toast = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current, { id, kind, text }]);
    setTimeout(() => setToasts((current) => current.filter((entry) => entry.id !== id)), 5200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((entry) => entry.id !== id));
  }, []);

  const setTheme = useCallback((next: DesktopTheme) => {
    setThemeState(next);
    localStorage.setItem("yourcode.theme", next);
    document.documentElement.dataset.theme = next;
    window.yourcode?.setTheme(next === "daylight" ? "light" : "dark");
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const refreshBots = useCallback(async () => {
    const data = await api.bots();
    setBots(data.bots);
    if (activeBotRef.current) {
      const refreshed = data.bots.find((bot) => bot.id === activeBotRef.current?.id);
      if (refreshed) setActiveBot(refreshed);
    }
  }, []);

  const loadThread = useCallback(async (threadID: string) => {
    const data = await api.thread(threadID);
    setActiveThread(data.thread);
    setSession(data.session);
    setMessages(data.messages);
    setBusy(data.session.status === "busy");
  }, []);

  const selectThread = useCallback(
    async (threadID: string) => {
      try {
        await loadThread(threadID);
      } catch (loadError) {
        toast("error", loadError instanceof Error ? loadError.message : String(loadError));
      }
    },
    [loadThread, toast],
  );

  const selectBot = useCallback(
    async (botID: string) => {
      const bot = bots.find((entry) => entry.id === botID) ?? (await api.bots()).bots.find((entry) => entry.id === botID);
      if (!bot) return;
      setActiveBot(bot);
      localStorage.setItem("yourcode.bot", bot.id);
      setMessages([]);
      setSession(undefined);
      try {
        let list = (await api.threads(bot.id)).threads;
        if (!list.length) {
          await api.createThread(bot.id);
          list = (await api.threads(bot.id)).threads;
        }
        setThreads(list);
        if (list[0]) await loadThread(list[0].id);
      } catch (loadError) {
        toast("error", loadError instanceof Error ? loadError.message : String(loadError));
      }
    },
    [bots, loadThread, toast],
  );

  const newThread = useCallback(async () => {
    const bot = activeBotRef.current;
    if (!bot) return;
    try {
      const { thread } = await api.createThread(bot.id);
      const list = (await api.threads(bot.id)).threads;
      setThreads(list);
      await loadThread(thread.id);
    } catch (createError) {
      toast("error", createError instanceof Error ? createError.message : String(createError));
    }
  }, [loadThread, toast]);

  const deleteThread = useCallback(
    async (id: string) => {
      await api.deleteThread(id);
      const bot = activeBotRef.current;
      if (!bot) return;
      const list = (await api.threads(bot.id)).threads;
      setThreads(list);
      if (activeThreadRef.current?.id === id) {
        if (list[0]) await loadThread(list[0].id);
        else {
          setActiveThread(undefined);
          setMessages([]);
        }
      }
    },
    [loadThread],
  );

  const send = useCallback(
    async (text: string) => {
      const bot = activeBotRef.current;
      if (!bot || !text.trim()) return;
      const thread = activeThreadRef.current;
      setBusy(true);
      const optimistic: Message = {
        id: `local_${Date.now()}`,
        sessionID: sessionRef.current?.id ?? "",
        role: "user",
        parts: [{ type: "text", id: `local_${Date.now()}`, text }],
        createdAt: Date.now(),
        completedAt: Date.now(),
      };
      setMessages((current) => [...current, optimistic]);
      try {
        await api.prompt(bot.id, text, thread?.id);
      } catch (sendError) {
        setBusy(false);
        setMessages((current) => current.filter((message) => message.id !== optimistic.id));
        toast("error", sendError instanceof Error ? sendError.message : String(sendError));
      }
    },
    [toast],
  );

  const abort = useCallback(async () => {
    if (!sessionRef.current) return;
    await api.abort(sessionRef.current.id);
    setBusy(false);
  }, []);

  const approve = useCallback(
    async (id: string, reply: PermissionReply, answer?: string) => {
      setPermissions((current) => current.filter((entry) => entry.id !== id));
      try {
        await api.resolvePermission(id, reply, answer);
      } catch (approveError) {
        toast("error", approveError instanceof Error ? approveError.message : String(approveError));
      }
    },
    [toast],
  );

  const revert = useCallback(async () => {
    if (!sessionRef.current) return;
    try {
      const result = await api.revert(sessionRef.current.id);
      toast("success", `Reverted — ${result.restored} file${result.restored === 1 ? "" : "s"} restored`);
      const data = await api.session(sessionRef.current.id);
      setMessages(data.messages);
      setSession(data.session);
    } catch (revertError) {
      toast("error", revertError instanceof Error ? revertError.message : String(revertError));
    }
  }, [toast]);

  const computerAct = useCallback(
    async (action: ComputerAction) => {
      try {
        const result = await api.computerAction(action);
        setComputer(result.computer);
        if (!result.result.ok) toast("error", result.result.detail);
      } catch (computerError) {
        toast("error", computerError instanceof Error ? computerError.message : String(computerError));
      }
    },
    [toast],
  );

  const connect = useCallback(
    async (id: string, token: string) => {
      try {
        await api.connectConnector(id, token);
        setConnectors((await api.connectors()).connectors);
        toast("success", `${id} connected`);
      } catch (connectError) {
        toast("error", connectError instanceof Error ? connectError.message : String(connectError));
        throw connectError;
      }
    },
    [toast],
  );

  const disconnect = useCallback(async (id: string) => {
    await api.disconnectConnector(id);
    setConnectors((await api.connectors()).connectors);
  }, []);

  const saveKey = useCallback(
    async (provider: string, key: string) => {
      await api.saveKey(provider, key);
      const [creds, modelList] = await Promise.all([api.credentials(), api.models()]);
      setCredentials(creds.credentials);
      setModels(modelList.models);
      toast("success", `${provider} key saved`);
    },
    [toast],
  );

  const removeKey = useCallback(async (provider: string) => {
    await api.removeKey(provider);
    const creds = await api.credentials();
    setCredentials(creds.credentials);
  }, []);

  const saveConfig = useCallback(async (patch: Record<string, unknown>) => {
    const result = await api.updateConfig(patch);
    setConfig((current) => (current ? { ...current, config: result.config } : current));
    const models = await api.models();
    setModels(models.models);
  }, []);

  const createBot = useCallback(
    async (input: Partial<Bot> & { name: string }) => {
      try {
        const { bot } = await api.createBot(input);
        await refreshBots();
        await selectBot(bot.id);
        return bot;
      } catch (createError) {
        toast("error", createError instanceof Error ? createError.message : String(createError));
        return undefined;
      }
    },
    [refreshBots, selectBot, toast],
  );

  const updateBot = useCallback(
    async (id: string, patch: Partial<Bot>) => {
      const { bot } = await api.updateBot(id, patch);
      setBots((current) => current.map((entry) => (entry.id === id ? bot : entry)));
      if (activeBotRef.current?.id === id) setActiveBot(bot);
    },
    [],
  );

  // Bootstrap
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [botData, configData, modelData, connectorData, computerData, permissionData, credentialData, mcpData, engineData, gitData] =
          await Promise.all([
            api.bots(),
            api.config(),
            api.models(),
            api.connectors(),
            api.computer(),
            api.permissions(),
            api.credentials(),
            api.mcp(),
            api.engines(),
            api.git(),
          ]);
        if (cancelled) return;
        setBots(botData.bots);
        setConfig(configData);
        setModels(modelData.models);
        setConnectors(connectorData.connectors);
        setComputer(computerData.computer);
        setPermissions(permissionData.permissions);
        setCredentials(credentialData.credentials);
        setMcp(mcpData.servers);
        setEngines(engineData.engines);
        setGit(gitData.git);
        setReady(true);
        const stored = localStorage.getItem("yourcode.bot");
        const initial = botData.bots.find((bot) => bot.id === stored) ?? botData.bots[0];
        if (initial) {
          setActiveBot(initial);
          const list = (await api.threads(initial.id)).threads;
          let threads = list;
          if (!threads.length) {
            await api.createThread(initial.id);
            threads = (await api.threads(initial.id)).threads;
          }
          if (cancelled) return;
          setThreads(threads);
          if (threads[0]) {
            const data = await api.thread(threads[0].id);
            if (cancelled) return;
            setActiveThread(data.thread);
            setSession(data.session);
            setMessages(data.messages);
            setBusy(data.session.status === "busy");
          }
        }
      } catch (bootstrapError) {
        if (!cancelled) setError(bootstrapError instanceof Error ? bootstrapError.message : String(bootstrapError));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Event stream
  useEffect(() => {
    const unsubscribe = subscribe(
      (event) => {
        const currentSession = sessionRef.current;
        switch (event.type) {
          case "message.created": {
            if (event.sessionID !== currentSession?.id) return;
            setMessages((current) =>
              current.some((message) => message.id === event.message.id)
                ? current.map((message) => (message.id === event.message.id ? event.message : message))
                : [...current.filter((message) => !message.id.startsWith("local_")), event.message],
            );
            break;
          }
          case "message.part.updated": {
            if (event.sessionID !== currentSession?.id) return;
            setMessages((current) =>
              current.map((message) => {
                if (message.id !== event.messageID) return message;
                const parts = [...message.parts];
                parts[event.partIndex] = event.part;
                return { ...message, parts };
              }),
            );
            break;
          }
          case "message.completed": {
            if (event.sessionID !== currentSession?.id) return;
            setMessages((current) => current.map((message) => (message.id === event.message.id ? event.message : message)));
            break;
          }
          case "message.deleted": {
            if (event.sessionID !== currentSession?.id) return;
            void api.session(event.sessionID).then((data) => setMessages(data.messages));
            break;
          }
          case "session.updated": {
            if (event.session.id === currentSession?.id) {
              setSession(event.session);
              setBusy(event.session.status === "busy");
            }
            break;
          }
          case "session.idle": {
            if (event.sessionID === currentSession?.id) {
              setBusy(false);
              void api.session(event.sessionID).then((data) => {
                setSession(data.session);
                setMessages(data.messages);
              });
            }
            const bot = activeBotRef.current;
            if (bot) void api.threads(bot.id).then((data) => setThreads(data.threads));
            break;
          }
          case "session.error": {
            if (event.sessionID === currentSession?.id) {
              setBusy(false);
              toast("error", event.error);
            }
            break;
          }
          case "permission.requested":
            setPermissions((current) =>
              current.some((entry) => entry.id === event.request.id) ? current : [...current, event.request],
            );
            break;
          case "permission.resolved":
            setPermissions((current) => current.filter((entry) => entry.id !== event.requestID));
            break;
          case "bot.created":
          case "bot.updated": {
            setBots((current) => {
              const index = current.findIndex((bot) => bot.id === event.bot.id);
              if (index === -1) return [...current, event.bot];
              const next = [...current];
              next[index] = event.bot;
              return next;
            });
            if (activeBotRef.current?.id === event.bot.id) setActiveBot(event.bot);
            break;
          }
          case "bot.deleted":
            setBots((current) => current.filter((bot) => bot.id !== event.botID));
            break;
          case "thread.updated": {
            const bot = activeBotRef.current;
            if (bot && event.thread.botID === bot.id) {
              setThreads((current) => {
                const index = current.findIndex((thread) => thread.id === event.thread.id);
                if (index === -1) return [event.thread, ...current];
                const next = [...current];
                next[index] = event.thread;
                return next;
              });
            }
            break;
          }
          case "thread.deleted":
            setThreads((current) => current.filter((thread) => thread.id !== event.threadID));
            break;
          case "computer.updated":
            setComputer(event.computer);
            break;
          case "connector.updated":
            setConnectors((current) => current.map((entry) => (entry.id === event.connector.id ? event.connector : entry)));
            break;
          case "log":
            if (event.level === "error") toast("error", event.message);
            break;
        }
      },
      (connected) => setConnection(connected ? "online" : "offline"),
    );
    return unsubscribe;
  }, [toast]);

  const value = useMemo<Store>(
    () => ({
      ready,
      connection,
      error,
      bots,
      threads,
      activeBot,
      activeThread,
      session,
      messages,
      permissions,
      config,
      models,
      credentials,
      connectors,
      computer,
      mcp,
      engines,
      git,
      busy,
      panel,
      toasts,
      selectBot,
      selectThread,
      newThread,
      deleteThread,
      send,
      abort,
      approve,
      revert,
      computerAct,
      connect,
      disconnect,
      saveKey,
      removeKey,
      saveConfig,
      createBot,
      updateBot,
      refreshBots,
      setPanel,
      toast,
      dismissToast,
      setTheme,
      theme,
    }),
    [
      ready,
      connection,
      error,
      bots,
      threads,
      activeBot,
      activeThread,
      session,
      messages,
      permissions,
      config,
      models,
      credentials,
      connectors,
      computer,
      mcp,
      engines,
      git,
      busy,
      panel,
      toasts,
      selectBot,
      selectThread,
      newThread,
      deleteThread,
      send,
      abort,
      approve,
      revert,
      computerAct,
      connect,
      disconnect,
      saveKey,
      removeKey,
      saveConfig,
      createBot,
      updateBot,
      refreshBots,
      toast,
      dismissToast,
      setTheme,
      theme,
    ],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
