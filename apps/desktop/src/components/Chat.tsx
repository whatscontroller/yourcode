import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentConfig, Message, ModelInfo, PermissionRequest, ToolPart } from "@yourcode/protocol";
import { useStore, type PanelTab } from "../lib/store";
import { Avatar, identityColor } from "./Avatar";
import { ApprovalCard } from "./ApprovalCard";
import { ToolCard } from "./ToolCard";
import { Markdown } from "./Markdown";
import {
  Activity,
  ChevronDown,
  Folder,
  Grid,
  Monitor,
  Plus,
  Send,
  Stop,
  Terminal,
  Undo,
  Wrench,
  X,
} from "./Icons";
import { clock, modelName, money, providerColor, providerName, tokens } from "../lib/format";

export function Chat({ onEditBot, onSettings }: { onEditBot(): void; onSettings(): void }) {
  const store = useStore();
  const [draft, setDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);

  const bot = store.activeBot;
  const session = store.session;
  const pending = store.permissions.filter((request) => request.sessionID === session?.id);
  const agents = store.config?.agents ?? [];

  useLayoutEffect(() => {
    if (atBottom) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [store.messages, pending.length, atBottom]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    setAtBottom(distance < 80);
  };

  const send = () => {
    const text = draft.trim();
    if (!text || store.busy) return;
    setDraft("");
    setAtBottom(true);
    void store.send(text);
  };

  const openPanel = (tab: PanelTab) => store.setPanel(store.panel === tab ? null : tab);

  if (!bot) {
    return (
      <main className="chat">
        <div className="chat-loading">
          <span className="spinner" />
          Loading your bots…
        </div>
      </main>
    );
  }

  return (
    <main className="chat" style={{ "--identity": identityColor(bot) } as React.CSSProperties}>
      <header className="chat-header">
        <div className="chat-header-left">
          <Avatar bot={bot} size={40} status={store.busy ? "working" : "online"} />
          <div className="chat-identity">
            <div className="chat-name-row">
              <h1>{bot.name}</h1>
              <span className="chat-handle">@{bot.handle}</span>
              {session?.status === "error" && <span className="tag danger">error</span>}
            </div>
            <div className="chat-sub">{bot.tagline}</div>
          </div>
        </div>

        <div className="chat-header-right">
          <button className="pill model-pill" onClick={() => setModelOpen((open) => !open)}>
            <span className="provider-dot" style={{ background: providerColor(bot.provider) }} />
            {modelName(bot.model)}
            <ChevronDown size={12} />
          </button>
          <button className={`pill mode-pill ${bot.agent}`} onClick={() => setModeOpen((open) => !open)}>
            {bot.agent === "plan" ? "◇ plan" : bot.agent === "review" ? "◈ review" : "◆ build"}
            <ChevronDown size={12} />
          </button>
          <div className="header-divider" />
          <button className={`icon-btn panel-btn ${store.panel === "computer" ? "active" : ""}`} onClick={() => openPanel("computer")} title="Computer">
            <Monitor size={16} />
          </button>
          <button className={`icon-btn panel-btn ${store.panel === "apps" ? "active" : ""}`} onClick={() => openPanel("apps")} title="Apps">
            <Grid size={16} />
          </button>
          <button className={`icon-btn panel-btn ${store.panel === "files" ? "active" : ""}`} onClick={() => openPanel("files")} title="Files">
            <Folder size={16} />
          </button>
          <button className={`icon-btn panel-btn ${store.panel === "activity" ? "active" : ""}`} onClick={() => openPanel("activity")} title="Activity">
            <Activity size={16} />
          </button>
          <div className="menu-anchor">
            <button className="icon-btn" onClick={() => setMenuOpen((open) => !open)} title="More">
              <span className="dots">···</span>
            </button>
            {menuOpen && (
              <div className="menu" onMouseLeave={() => setMenuOpen(false)}>
                <button onClick={() => { setMenuOpen(false); onEditBot(); }}>Edit bot…</button>
                <button onClick={() => { setMenuOpen(false); onSettings(); }}>Bot settings…</button>
                <div className="menu-sep" />
                <button onClick={() => { setMenuOpen(false); void store.revert(); }}>
                  <Undo size={13} /> Revert last turn
                </button>
                <button onClick={() => { setMenuOpen(false); void store.newThread(); }}>New thread</button>
                {store.activeThread && (
                  <button className="danger-text" onClick={() => { setMenuOpen(false); void store.deleteThread(store.activeThread!.id); }}>
                    Delete thread
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <ThreadTabs />

      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-inner">
          {store.messages.length === 0 ? (
            <EmptyThread botName={bot.name} personality={bot.personality} onPick={(text) => setDraft(text)} />
          ) : (
            <MessageList messages={store.messages} permissions={pending} onResolve={store.approve} />
          )}
          {store.busy && <Typing botName={bot.name} />}
          <div ref={bottomRef} />
        </div>
      </div>

      {!atBottom && (
        <button className="jump-latest" onClick={() => { setAtBottom(true); bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }}>
          Jump to latest <ChevronDown size={13} />
        </button>
      )}

      <Composer
        draft={draft}
        setDraft={setDraft}
        onSend={send}
        onStop={() => void store.abort()}
        busy={store.busy}
        botName={bot.name}
        model={bot.model}
        mode={bot.agent}
        onOpenModel={() => setModelOpen(true)}
        onOpenMode={() => setModeOpen(true)}
        tokens={(session?.tokens.input ?? 0) + (session?.tokens.output ?? 0)}
        cost={session?.cost ?? 0}
      />

      {modelOpen && (
        <ModelMenu
          models={store.models}
          current={bot.model}
          onPick={(model) => {
            setModelOpen(false);
            void store.updateBot(bot.id, { model: model.id, provider: model.provider });
          }}
          onClose={() => setModelOpen(false)}
        />
      )}
      {modeOpen && (
        <ModeMenu
          agents={agents}
          current={bot.agent}
          onPick={(agent) => {
            setModeOpen(false);
            void store.updateBot(bot.id, { agent: agent.name });
          }}
          onClose={() => setModeOpen(false)}
        />
      )}
    </main>
  );
}

function ThreadTabs() {
  const store = useStore();
  const threads = store.threads.slice(0, 8);
  if (threads.length <= 1) {
    return (
      <div className="thread-tabs">
        <span className="thread-tab active">{store.activeThread?.title ?? "New thread"}</span>
        <button className="thread-add" onClick={() => void store.newThread()} title="New thread (⌘T)">
          <Plus size={13} />
        </button>
      </div>
    );
  }
  return (
    <div className="thread-tabs">
      {threads.map((thread) => (
        <button
          key={thread.id}
          className={`thread-tab ${store.activeThread?.id === thread.id ? "active" : ""}`}
          onClick={() => void store.selectThread(thread.id)}
        >
          {thread.title || "New thread"}
        </button>
      ))}
      <button className="thread-add" onClick={() => void store.newThread()} title="New thread (⌘T)">
        <Plus size={13} />
      </button>
    </div>
  );
}

function MessageList({
  messages,
  permissions,
  onResolve,
}: {
  messages: Message[];
  permissions: PermissionRequest[];
  onResolve: (id: string, reply: "once" | "always" | "reject", answer?: string) => void;
}) {
  return (
    <>
      {messages.map((message) => (
        <MessageView key={message.id} message={message} permissions={permissions} onResolve={onResolve} />
      ))}
    </>
  );
}

function MessageView({
  message,
  permissions,
  onResolve,
}: {
  message: Message;
  permissions: PermissionRequest[];
  onResolve: (id: string, reply: "once" | "always" | "reject", answer?: string) => void;
}) {
  const store = useStore();
  const [reasoningOpen, setReasoningOpen] = useState(false);

  if (message.role === "tool") {
    return null;
  }

  if (message.role === "user") {
    const text = message.parts
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n");
    return (
      <div className="msg user">
        <div className="bubble">{text}</div>
        <span className="msg-time">{clock(message.createdAt)}</span>
      </div>
    );
  }

  const toolParts = message.parts.filter((part): part is ToolPart => part.type === "tool");

  return (
    <div className="msg assistant">
      <div className="assistant-gutter">
        <Avatar bot={store.activeBot} size={26} />
      </div>
      <div className="assistant-body">
        {message.parts.map((part, index) => {
          if (part.type === "text") {
            return <Markdown key={part.id} text={part.text} />;
          }
          if (part.type === "reasoning") {
            return (
              <div key={part.id} className={`reasoning ${reasoningOpen ? "open" : ""}`}>
                <button className="reasoning-toggle" onClick={() => setReasoningOpen((open) => !open)}>
                  <span className="reasoning-dot" />
                  Thought for {Math.max(1, Math.round(part.text.length / 240))}s
                  <ChevronDown size={12} />
                </button>
                {reasoningOpen && <div className="reasoning-body">{part.text}</div>}
              </div>
            );
          }
          if (part.type === "tool") {
            const permission = permissions.find((request) => request.callID === part.callID);
            return (
              <React.Fragment key={part.id}>
                <ToolCard part={part} />
                {permission && <ApprovalCard request={permission} onResolve={(reply, answer) => onResolve(permission.id, reply, answer)} />}
              </React.Fragment>
            );
          }
          if (part.type === "error") {
            return (
              <div key={part.id} className="error-card">
                <X size={14} />
                <span>{part.message}</span>
              </div>
            );
          }
          if (part.type === "file") {
            return (
              <div key={part.id} className="attachment">
                <Folder size={13} />
                {part.path}
              </div>
            );
          }
          if (part.type === "step" && index > 0) {
            return <div key={part.id} className="step-sep" />;
          }
          return null;
        })}
        {toolParts.length > 0 && message.role === "assistant" && !message.parts.some((part) => part.type === "text") && (
          <div className="msg-time inline">{clock(message.createdAt)}</div>
        )}
      </div>
    </div>
  );
}

function Typing({ botName }: { botName: string }) {
  return (
    <div className="typing">
      <span className="typing-dots">
        <i />
        <i />
        <i />
      </span>
      {botName} is working
    </div>
  );
}

function EmptyThread({ botName, personality, onPick }: { botName: string; personality: string; onPick(text: string): void }) {
  const suggestions = [
    "Explain this codebase to me",
    "Find and fix the failing tests",
    "Review my uncommitted changes",
    "Add a README for this project",
  ];
  return (
    <div className="empty-thread">
      <div className="empty-title">Chat with {botName}</div>
      <p className="empty-personality">{personality.split("\n")[0]}</p>
      <div className="suggestions">
        {suggestions.map((suggestion) => (
          <button key={suggestion} className="suggestion" onClick={() => onPick(suggestion)}>
            {suggestion}
          </button>
        ))}
      </div>
      <div className="empty-note">
        Runs locally · tools ask before they touch anything · your keys stay on this machine
      </div>
    </div>
  );
}

function Composer({
  draft,
  setDraft,
  onSend,
  onStop,
  busy,
  botName,
  model,
  mode,
  onOpenModel,
  onOpenMode,
  tokens: tokenCount,
  cost,
}: {
  draft: string;
  setDraft(value: string): void;
  onSend(): void;
  onStop(): void;
  busy: boolean;
  botName: string;
  model: string;
  mode: string;
  onOpenModel(): void;
  onOpenMode(): void;
  tokens: number;
  cost: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(220, element.scrollHeight)}px`;
  }, [draft]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && document.activeElement === ref.current) ref.current?.blur();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  return (
    <div className="composer-wrap">
      <div className={`composer ${busy ? "busy" : ""}`}>
        <textarea
          ref={ref}
          value={draft}
          rows={1}
          placeholder={`Message ${botName}…`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              onSend();
            }
          }}
        />
        <div className="composer-bar">
          <div className="composer-left">
            <button className="pill soft" onClick={onOpenModel} title="Model">
              <span className="provider-dot" style={{ background: providerColor(model.split("/")[0] ?? "") }} />
              {modelName(model)}
            </button>
            <button className={`pill soft mode ${mode}`} onClick={onOpenMode} title="Mode">
              {mode}
            </button>
          </div>
          <div className="composer-right">
            {tokenCount > 0 && (
              <span className="composer-meter" title={`${tokenCount} tokens · ${money(cost)}`}>
                {tokens(tokenCount)} tok · {money(cost)}
              </span>
            )}
            {busy ? (
              <button className="send-btn stop" onClick={onStop} title="Stop (esc)">
                <Stop size={16} />
              </button>
            ) : (
              <button className="send-btn" onClick={onSend} disabled={!draft.trim()} title="Send (↩)">
                <Send size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span>
          <kbd>↩</kbd> send · <kbd>⇧↩</kbd> newline
        </span>
        <span className="composer-tools">
          <Terminal size={11} /> tools run locally
        </span>
      </div>
    </div>
  );
}

function ModelMenu({
  models,
  current,
  onPick,
  onClose,
}: {
  models: ModelInfo[];
  current: string;
  onPick(model: ModelInfo): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const search = query.toLowerCase();
    return models.filter((model) => (model.id + " " + model.name).toLowerCase().includes(search));
  }, [models, query]);
  const grouped = useMemo(() => {
    const map = new Map<string, ModelInfo[]>();
    for (const model of filtered) {
      const list = map.get(model.provider) ?? [];
      list.push(model);
      map.set(model.provider, list);
    }
    return [...map.entries()];
  }, [filtered]);

  return (
    <div className="popover-backdrop" onClick={onClose}>
      <div className="popover" onClick={(event) => event.stopPropagation()}>
        <div className="popover-head">
          <span>Choose a model</span>
          <button className="icon-btn tiny" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        <input
          className="popover-search"
          autoFocus
          placeholder="Search models"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="popover-list">
          {grouped.map(([provider, entries]) => (
            <div key={provider}>
              <div className="popover-group">{providerName(provider)}</div>
              {entries.map((model) => (
                <button
                  key={model.id}
                  className={`popover-item ${current === model.id ? "active" : ""}`}
                  onClick={() => onPick(model)}
                >
                  <span className="provider-dot" style={{ background: providerColor(model.provider) }} />
                  <span className="popover-item-main">
                    <span className="popover-item-title">{model.name}</span>
                    <span className="popover-item-sub">
                      {model.cost.input ? `$${model.cost.input}/M in · $${model.cost.output}/M out` : "free / local"}
                    </span>
                  </span>
                  {current === model.id && <span className="check">✓</span>}
                </button>
              ))}
            </div>
          ))}
          {!grouped.length && <div className="popover-empty">No models — add an API key in Settings.</div>}
        </div>
      </div>
    </div>
  );
}

function ModeMenu({
  agents,
  current,
  onPick,
  onClose,
}: {
  agents: AgentConfig[];
  current: string;
  onPick(agent: AgentConfig): void;
  onClose(): void;
}) {
  return (
    <div className="popover-backdrop" onClick={onClose}>
      <div className="popover narrow" onClick={(event) => event.stopPropagation()}>
        <div className="popover-head">
          <span>Agent mode</span>
          <button className="icon-btn tiny" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        <div className="popover-list">
          {agents.map((agent) => (
            <button key={agent.name} className={`popover-item ${current === agent.name ? "active" : ""}`} onClick={() => onPick(agent)}>
              <span className={`mode-glyph ${agent.name}`}>{agent.name === "plan" ? "◇" : agent.name === "review" ? "◈" : "◆"}</span>
              <span className="popover-item-main">
                <span className="popover-item-title">{agent.name}</span>
                <span className="popover-item-sub">{agent.description}</span>
              </span>
              {current === agent.name && <span className="check">✓</span>}
            </button>
          ))}
        </div>
        <div className="popover-foot">
          <Wrench size={12} /> Plan mode is read-only and asks before running commands.
        </div>
      </div>
    </div>
  );
}
