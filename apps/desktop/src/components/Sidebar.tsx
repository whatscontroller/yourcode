import React, { useMemo, useState } from "react";
import { useStore } from "../lib/store";
import { identityColor, Avatar } from "./Avatar";
import { Folder, GitBranch, Plus, Search, Settings } from "./Icons";
import { relativeTime } from "../lib/format";

export function Sidebar({ onNewBot, onSettings }: { onNewBot(): void; onSettings(): void }) {
  const store = useStore();
  const [filter, setFilter] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);

  const filtered = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return store.bots;
    return store.bots.filter((bot) =>
      [bot.name, bot.handle, bot.tagline, bot.model].some((value) => value.toLowerCase().includes(query)),
    );
  }, [filter, store.bots]);

  const project = store.config?.directory.split("/").filter(Boolean).pop() ?? "project";
  const branch = store.git?.branch;

  return (
    <aside className="sidebar">
      <div className="sidebar-drag" />
      <div className="sidebar-brand">
        <span className="brand-mark">◆</span>
        <span className="brand-word">yourcode</span>
        <span className="brand-version">v{store.config?.version ?? "0.1"}</span>
        <button className="icon-btn" onClick={() => setSearchOpen((open) => !open)} title="Search">
          <Search size={15} />
        </button>
      </div>

      {(searchOpen || filter) && (
        <div className="sidebar-search">
          <Search size={13} />
          <input
            autoFocus
            value={filter}
            placeholder="Search bots"
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setFilter("");
                setSearchOpen(false);
              }
            }}
          />
        </div>
      )}

      <div className="sidebar-section">
        <span>Bots</span>
        <button className="icon-btn tiny" onClick={onNewBot} title="New bot (⌘N)">
          <Plus size={14} />
        </button>
      </div>

      <div className="bot-list">
        {filtered.map((bot) => {
          const active = store.activeBot?.id === bot.id;
          const thread = active ? store.activeThread : store.threads.find((entry) => entry.botID === bot.id);
          const working = active && store.busy;
          const subtitle = working ? "working…" : thread?.title && thread.title !== "New thread" ? thread.title : bot.tagline;
          return (
            <button
              key={bot.id}
              className={`bot-row ${active ? "active" : ""}`}
              style={active ? ({ "--identity": identityColor(bot) } as React.CSSProperties) : undefined}
              onClick={() => void store.selectBot(bot.id)}
            >
              <Avatar bot={bot} size={38} status={working ? "working" : "idle"} />
              <span className="bot-row-text">
                <span className="bot-row-top">
                  <span className="bot-name">{bot.name}</span>
                  <span className="bot-time">{thread ? relativeTime(thread.updatedAt) : ""}</span>
                </span>
                <span className="bot-row-bottom">
                  <span className="bot-subtitle">{subtitle}</span>
                </span>
              </span>
            </button>
          );
        })}
        {!filtered.length && <div className="sidebar-empty">No bots match “{filter}”.</div>}
      </div>

      <div className="sidebar-footer">
        <button className="sidebar-action" onClick={onNewBot}>
          <span className="sidebar-action-icon">
            <Plus size={14} />
          </span>
          New bot
          <span className="kbd">⌘N</span>
        </button>
        <button className="sidebar-action" onClick={onSettings}>
          <span className="sidebar-action-icon">
            <Settings size={14} />
          </span>
          Settings
          <span className="kbd">⌘,</span>
        </button>
        <div className="sidebar-project">
          <Folder size={13} />
          <span className="sidebar-project-name">{project}</span>
          {branch && (
            <span className="sidebar-branch">
              <GitBranch size={11} />
              {branch}
            </span>
          )}
          <span className={`connection ${store.connection}`} title={store.connection} />
        </div>
      </div>
    </aside>
  );
}
