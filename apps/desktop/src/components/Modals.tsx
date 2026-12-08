import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Bot, ModelInfo } from "@yourcode/protocol";
import { useStore, DESKTOP_THEMES, type DesktopTheme } from "../lib/store";
import {
  COMMAND_LABELS,
  DEFAULT_KEYBINDINGS,
  formatChord,
  loadKeybindings,
  parseChord,
  saveKeybindings,
  type CommandId,
} from "../lib/keybindings";
import { api } from "../lib/api";
import { Avatar } from "./Avatar";
import { Check, Cpu, Grid, Monitor, Plus, Settings as SettingsIcon, Shield, Sparkle, Terminal, X } from "./Icons";
import { modelName, providerColor, providerName } from "../lib/format";

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  wide,
}: {
  title: string;
  subtitle?: string;
  onClose(): void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className={`modal ${wide ? "wide" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

type SettingsTab = "general" | "providers" | "agents" | "mcp" | "keys" | "about";

export function SettingsModal({ onClose, initial = "general" }: { onClose(): void; initial?: SettingsTab }) {
  const store = useStore();
  const [tab, setTab] = useState<SettingsTab>(initial);
  const [keyDraft, setKeyDraft] = useState<Record<string, string>>({});
  const [bindings, setBindings] = useState<Record<CommandId, string>>(() => loadKeybindings());
  const [capturing, setCapturing] = useState<CommandId | undefined>();
  const [busy, setBusy] = useState<string | undefined>();
  const [message, setMessage] = useState<string | undefined>();

  const providers = useMemo(() => {
    const map = new Map<string, ModelInfo[]>();
    for (const model of store.models) {
      const list = map.get(model.provider) ?? [];
      list.push(model);
      map.set(model.provider, list);
    }
    return [...map.entries()];
  }, [store.models]);

  const hasKey = (provider: string) => store.credentials.some((entry) => entry.provider === provider && entry.hasKey);

  const save = async (provider: string) => {
    const key = keyDraft[provider]?.trim();
    if (!key) return;
    setBusy(provider);
    try {
      await store.saveKey(provider, key);
      setKeyDraft((current) => ({ ...current, [provider]: "" }));
      setMessage(`${providerName(provider)} connected`);
      setTimeout(() => setMessage(undefined), 2500);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(undefined);
    }
  };

  useEffect(() => {
    if (!capturing) return;
    const handler = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturing(undefined);
        return;
      }
      const parts: string[] = [];
      if (event.metaKey || event.ctrlKey) parts.push("Mod");
      if (event.altKey) parts.push("Alt");
      if (event.shiftKey) parts.push("Shift");
      const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
      parts.push(key);
      const chord = parts.join("+");
      if (!parseChord(chord)) return;
      setBindings((current) => {
        const next = { ...current, [capturing]: chord };
        saveKeybindings(next);
        return next;
      });
      setCapturing(undefined);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [capturing]);

  const tabs: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { id: "general", label: "General", icon: <SettingsIcon size={14} /> },
    { id: "providers", label: "Providers", icon: <Sparkle size={14} /> },
    { id: "agents", label: "Agents", icon: <Cpu size={14} /> },
    { id: "mcp", label: "MCP", icon: <Grid size={14} /> },
    { id: "keys", label: "Keys", icon: <Terminal size={14} /> },
    { id: "about", label: "About", icon: <Shield size={14} /> },
  ];

  return (
    <Modal title="Settings" subtitle={store.config?.directory} onClose={onClose} wide>
      <div className="settings">
        <nav className="settings-nav">
          {tabs.map((entry) => (
            <button key={entry.id} className={tab === entry.id ? "active" : ""} onClick={() => setTab(entry.id)}>
              {entry.icon}
              {entry.label}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          {message && <div className="settings-toast">{message}</div>}

          {tab === "general" && (
            <>
              <section>
                <h3>Appearance</h3>
                <div className="row">
                  <div>
                    <div className="row-title">Theme</div>
                    <div className="row-sub">Pick a palette for the app.</div>
                  </div>
                  <div className="theme-grid">
                    {DESKTOP_THEMES.map((name) => (
                      <button
                        key={name}
                        data-swatch={name}
                        className={`theme-swatch${store.theme === name ? " active" : ""}`}
                        title={name}
                        aria-label={`Use ${name} theme`}
                        onClick={() => { store.setTheme(name as DesktopTheme); void store.saveConfig({ theme: name }); }}
                      >
                        <span className="theme-swatch-dot" />
                        <span>{name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              <section>
                <h3>Default model</h3>
                <select
                  className="select"
                  value={store.config?.config.model}
                  onChange={(event) => void store.saveConfig({ model: event.target.value })}
                >
                  {providers.map(([provider, models]) => (
                    <optgroup key={provider} label={providerName(provider)}>
                      {models.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <p className="hint">New sessions start here. Each bot can override it.</p>
              </section>

              <section>
                <h3>Local engines</h3>
                <div className="row">
                  <div>
                    <div className="row-title">Claude Code CLI</div>
                    <div className="row-sub">Run bots on your existing <code>claude</code> login.</div>
                  </div>
                  <span className={`tag ${store.engines.claude ? "success" : ""}`}>{store.engines.claude ? "installed" : "not found"}</span>
                </div>
                <div className="row">
                  <div>
                    <div className="row-title">Codex CLI</div>
                    <div className="row-sub">Run bots on your existing <code>codex</code> login.</div>
                  </div>
                  <span className={`tag ${store.engines.codex ? "success" : ""}`}>{store.engines.codex ? "installed" : "not found"}</span>
                </div>
              </section>

              <section>
                <h3>Project</h3>
                <div className="row">
                  <div>
                    <div className="row-title">Working directory</div>
                    <div className="row-sub mono">{store.config?.directory}</div>
                  </div>
                </div>
                <div className="row">
                  <div>
                    <div className="row-title">Config sources</div>
                    <div className="row-sub mono">{store.config?.sources.join(" · ") || "defaults"}</div>
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === "providers" && (
            <>
              <section>
                <h3>API keys</h3>
                <p className="hint">Keys are stored in <code>~/.yourcode/auth.json</code> with mode 600, never sent anywhere except the provider.</p>
                {providers
                  .filter(([provider]) => !["mock", "claude-cli", "codex-cli"].includes(provider))
                  .map(([provider, models]) => (
                    <div key={provider} className="provider-card">
                      <div className="provider-head">
                        <span className="provider-dot" style={{ background: providerColor(provider) }} />
                        <div className="provider-name">{providerName(provider)}</div>
                        <span className={`tag ${hasKey(provider) || provider === "ollama" || provider === "openai-compatible" ? "success" : ""}`}>
                          {hasKey(provider) ? "key saved" : provider === "ollama" || provider === "openai-compatible" ? "local" : "needs key"}
                        </span>
                      </div>
                      <div className="provider-models">{models.length} models · {models[0]?.name ?? ""}</div>
                      <div className="inline-form">
                        <input
                          type="password"
                          placeholder={hasKey(provider) ? "Replace key…" : "Paste API key"}
                          value={keyDraft[provider] ?? ""}
                          onChange={(event) => setKeyDraft((current) => ({ ...current, [provider]: event.target.value }))}
                          onKeyDown={(event) => event.key === "Enter" && void save(provider)}
                        />
                        <button className="btn small primary" disabled={!keyDraft[provider]?.trim() || busy === provider} onClick={() => void save(provider)}>
                          {busy === provider ? "Saving…" : "Save"}
                        </button>
                        {hasKey(provider) && (
                          <button className="btn small ghost" onClick={() => void store.removeKey(provider)}>
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </section>
              <section>
                <h3>Local models</h3>
                <p className="hint">
                  Ollama: <code>ollama serve</code> then <code>ollama pull qwen2.5-coder:7b</code>. LM Studio or vLLM: point the
                  OpenAI-compatible provider at <code>http://127.0.0.1:1234/v1</code>.
                </p>
              </section>
            </>
          )}

          {tab === "agents" && (
            <section>
              <h3>Agents</h3>
              <p className="hint">Agents live in <code>~/.yourcode/agent/*.md</code> or <code>.yourcode/agent/*.md</code>. Frontmatter sets the model, tools and mode.</p>
              {(store.config?.agents ?? []).map((agent) => (
                <div key={agent.name} className="agent-card">
                  <div className={`mode-glyph ${agent.name}`}>{agent.name === "plan" ? "◇" : agent.name === "review" ? "◈" : "◆"}</div>
                  <div>
                    <div className="row-title">{agent.name}</div>
                    <div className="row-sub">{agent.description}</div>
                  </div>
                  <span className="tag">{agent.mode ?? "primary"}</span>
                </div>
              ))}
              <div className="panel-note">
                Plan mode is read-only: it can read files and ask to run safe commands, but it cannot edit.
              </div>
            </section>
          )}

          {tab === "mcp" && (
            <section>
              <h3>MCP servers</h3>
              <p className="hint">
                Add servers under <code>mcp</code> in <code>yourcode.json</code>. Their tools appear to every agent as
                <code> mcp_&lt;server&gt;_&lt;tool&gt;</code>.
              </p>
              {store.mcp.length === 0 && <div className="empty-small">No servers configured yet.</div>}
              {store.mcp.map((server) => (
                <div key={server.name} className="row">
                  <div>
                    <div className="row-title mono">{server.name}</div>
                    <div className="row-sub">{server.error ?? `${server.tools} tools available`}</div>
                  </div>
                  <span className={`tag ${server.error ? "danger" : "success"}`}>{server.error ? "error" : "ready"}</span>
                </div>
              ))}
              <button
                className="btn small"
                onClick={async () => {
                  const result = await api.mcp();
                  store.toast("info", `${result.servers.length} MCP servers`);
                }}
              >
                Refresh status
              </button>
            </section>
          )}

          {tab === "keys" && (
            <section>
              <h3>Keyboard shortcuts</h3>
              <p className="muted-small">
                Click a shortcut, then press the keys you want. <code>Mod</code> is <code>Ctrl</code> on Windows/Linux and
                <code> ⌘ </code> on macOS. Press <code>Esc</code> to cancel.
              </p>
              <div className="keybindings-list">
                {(Object.keys(COMMAND_LABELS) as CommandId[]).map((id) => {
                  const chord = bindings[id] ?? DEFAULT_KEYBINDINGS[id];
                  const parsed = parseChord(chord);
                  return (
                    <div className="row" key={id}>
                      <div>
                        <div className="row-title">{COMMAND_LABELS[id]}</div>
                        <div className="row-sub">{id}</div>
                      </div>
                      <div className="keybinding-actions">
                        <button
                          className={`keycap${capturing === id ? " capturing" : ""}`}
                          onClick={() => setCapturing(id)}
                          title="Click to record a new shortcut"
                        >
                          {capturing === id ? "Press keys…" : parsed ? formatChord(parsed) : chord}
                        </button>
                        <button
                          className="button-ghost"
                          title="Reset to default"
                          onClick={() =>
                            setBindings((current) => {
                              const next = { ...current, [id]: DEFAULT_KEYBINDINGS[id] };
                              saveKeybindings(next);
                              return next;
                            })
                          }
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {tab === "about" && (
            <section>
              <div className="about-hero">
                <span className="brand-mark big">◆</span>
                <div>
                  <h2>YourCode</h2>
                  <p>Version {store.config?.version} · MIT licensed</p>
                </div>
              </div>
              <p className="hint">
                A terminal-first, model-agnostic coding agent with a desktop bot workspace. Your code, keys and
                transcripts stay on this machine.
              </p>
              <div className="row">
                <div className="row-title">Documentation</div>
                <button className="link-btn" onClick={() => window.yourcode?.openExternal("https://yourcode.dev/docs")}>
                  yourcode.dev/docs ↗
                </button>
              </div>
              <div className="row">
                <div className="row-title">Source</div>
                <button className="link-btn" onClick={() => window.yourcode?.openExternal("https://github.com/yourcode-dev/yourcode")}>
                  github.com/yourcode-dev/yourcode ↗
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </Modal>
  );
}

const EMOJIS = ["🛠️", "🔍", "🗺️", "🤖", "🧠", "⚡", "🧪", "📦", "🦉", "🐙", "🪄", "🛰️"];
const COLORS = 8;

export function BotEditorModal({ bot, onClose }: { bot?: Bot; onClose(): void }) {
  const store = useStore();
  const [name, setName] = useState(bot?.name ?? "");
  const [emoji, setEmoji] = useState(bot?.emoji ?? "🤖");
  const [tagline, setTagline] = useState(bot?.tagline ?? "");
  const [personality, setPersonality] = useState(
    bot?.personality ?? "You are a pragmatic senior engineer. You read before you write, keep changes small, and verify with tests.",
  );
  const [engine, setEngine] = useState<Bot["engine"]>(bot?.engine ?? "native");
  const [model, setModel] = useState(bot?.model ?? store.config?.config.model ?? "anthropic/claude-sonnet-4-5");
  const [agent, setAgent] = useState(bot?.agent ?? "build");
  const [autoApprove, setAutoApprove] = useState(bot?.autoApprove ?? false);
  const [color, setColor] = useState(bot?.color ?? 1);

  const submit = async () => {
    if (!name.trim()) return;
    if (bot) {
      await store.updateBot(bot.id, { name, emoji, tagline, personality, engine, model, agent, autoApprove, color });
    } else {
      await store.createBot({
        name: name.trim(),
        emoji,
        tagline,
        personality,
        engine,
        model,
        provider: model.split("/")[0],
        agent,
        autoApprove,
        color,
      });
    }
    onClose();
  };

  const models = store.models;

  return (
    <Modal
      title={bot ? `Edit ${bot.name}` : "New bot"}
      subtitle={bot ? "Personality, model and permissions for this bot." : "A bot is a personality with a model, a mode and its own memory."}
      onClose={onClose}
      wide
    >
      <div className="bot-editor">
        <div className="bot-editor-preview">
          <Avatar bot={{ ...(bot ?? ({} as Bot)), emoji, color, name: name || "New bot" }} size={64} />
          <div>
            <div className="row-title">{name || "New bot"}</div>
            <div className="row-sub">{tagline || "Your new coding companion"}</div>
          </div>
        </div>

        <div className="form-grid">
          <label>
            <span>Name</span>
            <input value={name} autoFocus onChange={(event) => setName(event.target.value)} placeholder="Ada" />
          </label>
          <label>
            <span>Tagline</span>
            <input value={tagline} onChange={(event) => setTagline(event.target.value)} placeholder="Ships the change." />
          </label>
        </div>

        <div className="field">
          <span>Avatar</span>
          <div className="emoji-row">
            {EMOJIS.map((entry) => (
              <button key={entry} className={`emoji ${emoji === entry ? "active" : ""}`} onClick={() => setEmoji(entry)}>
                {entry}
              </button>
            ))}
          </div>
          <div className="color-row">
            {Array.from({ length: COLORS }, (_, index) => index + 1).map((slot) => (
              <button
                key={slot}
                className={`color-swatch c${slot} ${color === slot ? "active" : ""}`}
                onClick={() => setColor(slot)}
                aria-label={`Colour ${slot}`}
              />
            ))}
          </div>
        </div>

        <label className="field">
          <span>Personality</span>
          <textarea
            rows={4}
            value={personality}
            onChange={(event) => setPersonality(event.target.value)}
            placeholder="How should this bot talk and work?"
          />
        </label>

        <div className="form-grid">
          <label>
            <span>Engine</span>
            <select value={engine} onChange={(event) => setEngine(event.target.value as Bot["engine"])}>
              <option value="native">YourCode (native, approvals)</option>
              <option value="claude-cli">Claude Code CLI</option>
              <option value="codex-cli">Codex CLI</option>
            </select>
          </label>
          <label>
            <span>Model</span>
            <select value={model} onChange={(event) => setModel(event.target.value)}>
              {models.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Mode</span>
            <select value={agent} onChange={(event) => setAgent(event.target.value)}>
              {(store.config?.agents ?? []).map((entry) => (
                <option key={entry.name} value={entry.name}>
                  {entry.name} — {entry.description}
                </option>
              ))}
            </select>
          </label>
          <label className="toggle-row">
            <span>Auto-approve tools</span>
            <input type="checkbox" checked={autoApprove} onChange={(event) => setAutoApprove(event.target.checked)} />
            <span className="hint">Off is safer: every command and edit asks first.</span>
          </label>
        </div>

        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={!name.trim()}>
            {bot ? "Save bot" : "Create bot"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function CommandPalette({ onClose, onSettings, onNewBot }: { onClose(): void; onSettings(): void; onNewBot(): void }) {
  const store = useStore();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const actions = useMemo(() => {
    const items: { id: string; label: string; hint?: string; icon: React.ReactNode; run(): void }[] = [
      { id: "new-thread", label: "New thread", hint: "⌘T", icon: <Plus size={14} />, run: () => void store.newThread() },
      { id: "new-bot", label: "New bot", hint: "⌘N", icon: <Plus size={14} />, run: onNewBot },
      { id: "settings", label: "Settings", hint: "⌘,", icon: <SettingsIcon size={14} />, run: onSettings },
      { id: "computer", label: "Open computer panel", icon: <Monitor size={14} />, run: () => store.setPanel("computer") },
      { id: "apps", label: "Open connected apps", icon: <Grid size={14} />, run: () => store.setPanel("apps") },
      { id: "files", label: "Open project files", icon: <FolderIcon />, run: () => store.setPanel("files") },
      { id: "revert", label: "Revert last turn", icon: <Terminal size={14} />, run: () => void store.revert() },
      {
        id: "theme",
        label: `Next theme (${store.theme})`,
        hint: `Cycle through ${DESKTOP_THEMES.length} palettes`,
        icon: <Sparkle size={14} />,
        run: () => {
          const current = DESKTOP_THEMES.indexOf(store.theme);
          const next = DESKTOP_THEMES[(current + 1) % DESKTOP_THEMES.length]!;
          store.setTheme(next);
          void store.saveConfig({ theme: next });
        },
      },
      ...store.bots.map((bot) => ({
        id: `bot-${bot.id}`,
        label: `Chat with ${bot.name}`,
        hint: bot.tagline,
        icon: <span className="palette-emoji">{bot.emoji}</span>,
        run: () => void store.selectBot(bot.id),
      })),
    ];
    const search = query.trim().toLowerCase();
    if (!search) return items;
    return items.filter((item) => (item.label + " " + (item.hint ?? "")).toLowerCase().includes(search));
  }, [query, store, onNewBot, onSettings]);

  useEffect(() => setIndex(0), [query]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setIndex((current) => Math.min(actions.length - 1, current + 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setIndex((current) => Math.max(0, current - 1));
      } else if (event.key === "Enter") {
        event.preventDefault();
        const action = actions[index];
        if (action) {
          action.run();
          onClose();
        }
      } else if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [actions, index, onClose]);

  useEffect(() => {
    const element = listRef.current?.querySelector(".palette-item.active");
    element?.scrollIntoView({ block: "nearest" });
  }, [index]);

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(event) => event.stopPropagation()}>
        <input
          autoFocus
          className="palette-input"
          placeholder="Search commands, bots…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="palette-list" ref={listRef}>
          {actions.map((action, actionIndex) => (
            <button
              key={action.id}
              className={`palette-item ${actionIndex === index ? "active" : ""}`}
              onMouseEnter={() => setIndex(actionIndex)}
              onClick={() => {
                action.run();
                onClose();
              }}
            >
              <span className="palette-icon">{action.icon}</span>
              <span className="palette-label">{action.label}</span>
              {action.hint && <span className="palette-hint">{action.hint}</span>}
              {actionIndex === index && <Check size={13} />}
            </button>
          ))}
          {!actions.length && <div className="popover-empty">Nothing found</div>}
        </div>
      </div>
    </div>
  );
}

function FolderIcon() {
  return <Grid size={14} />;
}
