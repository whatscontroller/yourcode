import React, { useEffect, useMemo, useState } from "react";
import type { ConnectorInfo, ToolPart } from "@yourcode/protocol";
import { useStore, type PanelTab } from "../lib/store";
import { api } from "../lib/api";
import { Activity, Cpu, Folder, Grid, Monitor, Refresh, Terminal, X } from "./Icons";
import { duration, money, tokens } from "../lib/format";

const TABS: { id: PanelTab; label: string; icon: React.ReactNode }[] = [
  { id: "computer", label: "Computer", icon: <Monitor size={14} /> },
  { id: "apps", label: "Apps", icon: <Grid size={14} /> },
  { id: "files", label: "Files", icon: <Folder size={14} /> },
  { id: "activity", label: "Activity", icon: <Activity size={14} /> },
];

export function Panel() {
  const store = useStore();
  const tab = store.panel;
  if (!tab) return null;
  return (
    <aside className="panel">
      <div className="panel-tabs">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            className={`panel-tab ${tab === entry.id ? "active" : ""}`}
            onClick={() => store.setPanel(entry.id)}
            title={entry.label}
          >
            {entry.icon}
            <span>{entry.label}</span>
          </button>
        ))}
        <button className="icon-btn tiny panel-close" onClick={() => store.setPanel(null)} title="Close panel">
          <X size={13} />
        </button>
      </div>
      <div className="panel-body">
        {tab === "computer" && <ComputerPanel />}
        {tab === "apps" && <AppsPanel />}
        {tab === "files" && <FilesPanel />}
        {tab === "activity" && <ActivityPanel />}
      </div>
    </aside>
  );
}

function ComputerPanel() {
  const store = useStore();
  const computer = store.computer;
  const [url, setUrl] = useState("https://");
  const [command, setCommand] = useState("");
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"none" | "url" | "command" | "type">("none");

  return (
    <div className="computer-panel">
      <div className="panel-section-head">
        <div>
          <div className="panel-title">This Mac</div>
          <div className="panel-sub">{computer?.capabilities.platform ?? "local"} · {computer?.status ?? "offline"}</div>
        </div>
        <span className={`status-dot ${computer?.status === "ready" ? "ok" : "idle"}`} />
      </div>

      <div className="screen">
        {computer?.screenshot ? (
          <img src={computer.screenshot.dataURL} alt="Computer screenshot" />
        ) : (
          <div className="screen-empty">
            <Monitor size={26} />
            <span>No screenshot yet</span>
            <button className="btn small" onClick={() => void store.computerAct({ action: "screenshot" })}>
              Take a screenshot
            </button>
          </div>
        )}
      </div>

      <div className="panel-actions">
        <button className="btn small" onClick={() => void store.computerAct({ action: "screenshot" })}>
          Screenshot
        </button>
        <button className="btn small" onClick={() => setMode(mode === "url" ? "none" : "url")}>
          Open URL
        </button>
        <button className="btn small" onClick={() => setMode(mode === "command" ? "none" : "command")}>
          Run
        </button>
        <button className="btn small" onClick={() => setMode(mode === "type" ? "none" : "type")}>
          Type
        </button>
      </div>

      {mode === "url" && (
        <div className="inline-form">
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://" />
          <button
            className="btn small primary"
            onClick={() => {
              void store.computerAct({ action: "open", url });
              setMode("none");
            }}
          >
            Open
          </button>
        </div>
      )}
      {mode === "command" && (
        <div className="inline-form">
          <input value={command} onChange={(event) => setCommand(event.target.value)} placeholder="npm test" className="mono" />
          <button
            className="btn small primary"
            onClick={() => {
              if (!command.trim()) return;
              void store.computerAct({ action: "exec", command });
              setMode("none");
            }}
          >
            Run
          </button>
        </div>
      )}
      {mode === "type" && (
        <div className="inline-form">
          <input value={text} onChange={(event) => setText(event.target.value)} placeholder="Text to type" />
          <button
            className="btn small primary"
            onClick={() => {
              if (!text) return;
              void store.computerAct({ action: "type", text });
              setMode("none");
            }}
          >
            Type
          </button>
        </div>
      )}

      <div className="capabilities">
        {Object.entries(computer?.capabilities ?? {})
          .filter(([key]) => ["exec", "screenshot", "input", "clipboard", "browser"].includes(key))
          .map(([key, value]) => (
            <span key={key} className={`cap ${value ? "on" : "off"}`}>
              {key}
            </span>
          ))}
      </div>

      {computer?.lastAction && (
        <div className="panel-card">
          <div className="panel-card-head">
            <Terminal size={13} /> {computer.lastAction.action}
            <span className={`status-chip ${computer.lastAction.ok ? "completed" : "error"}`}>
              {computer.lastAction.ok ? "ok" : "failed"}
            </span>
          </div>
          <pre className="panel-pre">{computer.lastAction.detail}</pre>
        </div>
      )}

      <div className="panel-note">
        The computer panel drives this machine. macOS will ask for Screen Recording and Accessibility permission the
        first time a bot uses it.
      </div>
    </div>
  );
}

function AppsPanel() {
  const store = useStore();
  const [connecting, setConnecting] = useState<ConnectorInfo | undefined>();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [expanded, setExpanded] = useState<string | undefined>();

  const connect = async () => {
    if (!connecting || !token.trim()) return;
    try {
      await store.connect(connecting.id, token.trim());
      setConnecting(undefined);
      setToken("");
      setError(undefined);
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : String(connectError));
    }
  };

  return (
    <div className="apps-panel">
      <div className="panel-section-head">
        <div>
          <div className="panel-title">Connected apps</div>
          <div className="panel-sub">Bots can read and act in your tools. Writes ask first.</div>
        </div>
      </div>

      {store.connectors.map((connector) => (
        <div key={connector.id} className={`connector ${connector.connected ? "connected" : ""}`}>
          <div className="connector-row">
            <span className={`connector-logo ${connector.id}`}>{connector.name.slice(0, 1)}</span>
            <div className="connector-text">
              <div className="connector-name">
                {connector.name}
                {connector.connected && <span className="tag success">connected</span>}
              </div>
              <div className="connector-desc">{connector.account?.account ?? connector.description}</div>
            </div>
            {connector.connected ? (
              <button className="btn tiny" onClick={() => void store.disconnect(connector.id)}>
                Disconnect
              </button>
            ) : (
              <button className="btn tiny primary" onClick={() => { setConnecting(connector); setError(undefined); }}>
                Connect
              </button>
            )}
          </div>
          <button className="connector-actions-toggle" onClick={() => setExpanded(expanded === connector.id ? undefined : connector.id)}>
            {connector.actions.length} actions
          </button>
          {expanded === connector.id && (
            <div className="connector-actions">
              {connector.actions.map((action) => (
                <div key={action.name} className="connector-action">
                  <span className="mono">{action.name}</span>
                  {action.write && <span className="tag warn">write</span>}
                  <span className="connector-action-desc">{action.description}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      {connecting && (
        <div className="panel-card connect-card">
          <div className="panel-card-head">Connect {connecting.name}</div>
          <p className="panel-sub">
            Paste a {connecting.auth === "oauth" ? "OAuth access token" : "personal access token"}. It is stored in
            <code>~/.yourcode/auth.json</code> with mode 600.
          </p>
          <input
            className="mono"
            autoFocus
            value={token}
            placeholder={connecting.id === "github" ? "ghp_…" : "token"}
            onChange={(event) => setToken(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void connect()}
          />
          {error && <div className="inline-error">{error}</div>}
          <div className="inline-form">
            <button className="btn small primary" onClick={() => void connect()} disabled={!token.trim()}>
              Connect
            </button>
            <button className="btn small ghost" onClick={() => setConnecting(undefined)}>
              Cancel
            </button>
            {connecting.docs && (
              <button className="link-btn" onClick={() => window.yourcode?.openExternal(connecting.docs!)}>
                Get a token ↗
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function FilesPanel() {
  const [path, setPath] = useState(".");
  const [files, setFiles] = useState<{ name: string; path: string; type: "dir" | "file" }[]>([]);
  const [preview, setPreview] = useState<{ path: string; content: string } | undefined>();
  const [loading, setLoading] = useState(false);

  const load = async (target: string) => {
    setLoading(true);
    try {
      const data = await api.files(target);
      setFiles(data.files);
      setPath(target);
      setPreview(undefined);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(".");
  }, []);

  const open = async (file: string) => {
    const data = await api.file(file);
    setPreview(data);
  };

  return (
    <div className="files-panel">
      <div className="panel-section-head">
        <div>
          <div className="panel-title">Project files</div>
          <div className="panel-sub mono">{path}</div>
        </div>
        <button className="icon-btn tiny" onClick={() => void load(path)} title="Refresh">
          <Refresh size={13} />
        </button>
      </div>

      <div className="file-list">
        {path !== "." && (
          <button className="file-row dir" onClick={() => void load(path.split("/").slice(0, -1).join("/") || ".")}>
            <span className="file-icon">↩</span> ..
          </button>
        )}
        {files.map((file) => (
          <button
            key={file.path}
            className={`file-row ${file.type}`}
            onClick={() => (file.type === "dir" ? void load(file.path) : void open(file.path))}
          >
            <span className="file-icon">{file.type === "dir" ? "▸" : "·"}</span>
            {file.name}
          </button>
        ))}
        {loading && <div className="panel-sub">Loading…</div>}
      </div>

      {preview && (
        <div className="file-preview">
          <div className="panel-card-head">
            <span className="mono">{preview.path}</span>
            <button className="icon-btn tiny" onClick={() => setPreview(undefined)}>
              <X size={12} />
            </button>
          </div>
          <pre className="panel-pre">{preview.content.slice(0, 20_000)}</pre>
        </div>
      )}
    </div>
  );
}

function ActivityPanel() {
  const store = useStore();
  const toolParts = useMemo(() => {
    const parts: ToolPart[] = [];
    for (const message of store.messages) {
      for (const part of message.parts) {
        if (part.type === "tool") parts.push(part);
      }
    }
    return parts.slice(-40).reverse();
  }, [store.messages]);

  const usage = store.session?.tokens;
  const total = (usage?.input ?? 0) + (usage?.output ?? 0);

  return (
    <div className="activity-panel">
      <div className="panel-section-head">
        <div>
          <div className="panel-title">Session</div>
          <div className="panel-sub">{store.session?.title ?? "—"}</div>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat">
          <span className="stat-label">Tokens</span>
          <span className="stat-value">{tokens(total)}</span>
          <span className="stat-sub">
            {tokens(usage?.input ?? 0)} in · {tokens(usage?.output ?? 0)} out
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Cost</span>
          <span className="stat-value">{money(store.session?.cost ?? 0)}</span>
          <span className="stat-sub">this session</span>
        </div>
        <div className="stat">
          <span className="stat-label">Tools</span>
          <span className="stat-value">{toolParts.length}</span>
          <span className="stat-sub">calls</span>
        </div>
        <div className="stat">
          <span className="stat-label">Mode</span>
          <span className="stat-value">{store.activeBot?.agent}</span>
          <span className="stat-sub">{store.activeBot?.model.split("/")[1]}</span>
        </div>
      </div>

      <div className="panel-card">
        <div className="panel-card-head">
          <Cpu size={13} /> Local engines
        </div>
        <div className="engine-row">
          <span>Claude Code</span>
          <span className={`tag ${store.engines.claude ? "success" : ""}`}>{store.engines.claude ? "installed" : "not found"}</span>
        </div>
        <div className="engine-row">
          <span>Codex CLI</span>
          <span className={`tag ${store.engines.codex ? "success" : ""}`}>{store.engines.codex ? "installed" : "not found"}</span>
        </div>
      </div>

      <div className="panel-card">
        <div className="panel-card-head">
          <Grid size={13} /> MCP servers
        </div>
        {store.mcp.length === 0 && <div className="panel-sub">No MCP servers configured.</div>}
        {store.mcp.map((server) => (
          <div key={server.name} className="engine-row">
            <span className="mono">{server.name}</span>
            <span className={`tag ${server.error ? "danger" : "success"}`}>{server.error ? "error" : `${server.tools} tools`}</span>
          </div>
        ))}
      </div>

      <div className="timeline">
        <div className="panel-sub">Recent activity</div>
        {toolParts.length === 0 && <div className="panel-sub">Nothing yet.</div>}
        {toolParts.map((part) => (
          <div key={part.id} className={`timeline-row ${part.state.status}`}>
            <span className="timeline-dot" />
            <span className="timeline-name">{part.name}</span>
            <span className="timeline-title">{part.title || String(part.input.command ?? part.input.path ?? "")}</span>
            <span className="timeline-meta">
              {part.state.status === "completed" ? duration(part.state.ended - part.state.started) : part.state.status}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
