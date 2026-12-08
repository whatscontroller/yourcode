import React, { useEffect, useState } from "react";
import { useStore } from "./lib/store";
import { commandForEvent, loadKeybindings } from "./lib/keybindings";
import { Sidebar } from "./components/Sidebar";
import { Chat } from "./components/Chat";
import { Panel } from "./components/Panel";
import { BotEditorModal, CommandPalette, SettingsModal } from "./components/Modals";
import { X } from "./components/Icons";

export function App() {
  const store = useStore();
  const [settings, setSettings] = useState<"general" | "providers" | "agents" | "mcp" | "about" | null>(null);
  const [botEditor, setBotEditor] = useState(false);
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    const bindings = loadKeybindings();
    const handler = (event: KeyboardEvent) => {
      const command = commandForEvent(event, bindings);
      if (!command) return;
      event.preventDefault();
      switch (command) {
        case "palette":
          setPalette(true);
          break;
        case "new-bot":
          setBotEditor(true);
          break;
        case "new-thread":
          void store.newThread();
          break;
        case "settings":
          setSettings("general");
          break;
        case "toggle-panel":
          store.setPanel(store.panel ? null : "activity");
          break;
        case "next-theme": {
          const current = store.theme;
          const next = current === "midnight" ? "daylight" : "midnight";
          store.setTheme(next);
          void store.saveConfig({ theme: next });
          break;
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [store]);

  useEffect(() => {
    if (!window.yourcode) return;
    return window.yourcode.onMenu((action) => {
      if (action === "settings") setSettings("general");
      if (action === "new-bot") setBotEditor(true);
      if (action === "new-thread") void store.newThread();
      if (action === "palette") setPalette(true);
      if (action === "toggle-panel") store.setPanel(store.panel ? null : "activity");
    });
  }, [store]);

  if (store.error) {
    return (
      <div className="boot">
        <div className="boot-card">
          <div className="boot-mark">◆</div>
          <h1>YourCode could not connect</h1>
          <p>{store.error}</p>
          <p className="boot-hint">
            Start the local server with <code>yourcode serve</code>, then reload. If you launched the desktop app, check
            that <code>packages/server/dist/bin.js</code> exists (<code>npm run build</code>).
          </p>
        </div>
      </div>
    );
  }

  if (!store.ready) {
    return (
      <div className="boot">
        <div className="boot-mark">◆</div>
        <div className="boot-word">yourcode</div>
        <div className="boot-sub">starting your local agent server…</div>
      </div>
    );
  }

  return (
    <div className={`app ${store.panel ? "panel-open" : ""}`}>
      <Sidebar onNewBot={() => setBotEditor(true)} onSettings={() => setSettings("general")} />
      <Chat onEditBot={() => setBotEditor(true)} onSettings={() => setSettings("providers")} />
      <Panel />

      {settings && <SettingsModal initial={settings} onClose={() => setSettings(null)} />}
      {botEditor && <BotEditorModal bot={store.activeBot} onClose={() => setBotEditor(false)} />}
      {palette && (
        <CommandPalette
          onClose={() => setPalette(false)}
          onSettings={() => setSettings("general")}
          onNewBot={() => setBotEditor(true)}
        />
      )}

      <div className="toasts">
        {store.toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.kind}`}>
            <span className="toast-dot" />
            <span className="toast-text">{toast.text}</span>
            <button className="icon-btn tiny" onClick={() => store.dismissToast(toast.id)}>
              <X size={12} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
