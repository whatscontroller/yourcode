import type { ModelInfo } from "@yourcode/protocol";

export function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  if (diff < 45_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)}d`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function clock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function money(value: number): string {
  if (!value) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function modelName(id: string): string {
  const model = id.split("/").slice(1).join("/") || id;
  return model
    .replace(/^claude-/, "")
    .replace(/-\d{8}$/, "")
    .replace(/-latest$/, "");
}

export function providerName(id: string): string {
  const map: Record<string, string> = {
    anthropic: "Anthropic",
    openai: "OpenAI",
    google: "Google",
    ollama: "Ollama",
    "openai-compatible": "Local",
    mock: "Mock",
    "claude-cli": "Claude Code",
    "codex-cli": "Codex",
  };
  return map[id] ?? id;
}

export function providerColor(id: string): string {
  const map: Record<string, string> = {
    anthropic: "#d97757",
    openai: "#10a37f",
    google: "#4285f4",
    ollama: "#cbd5e1",
    "openai-compatible": "#8b7cf6",
    mock: "#8b7cf6",
    "claude-cli": "#d97757",
    "codex-cli": "#10a37f",
  };
  return map[id] ?? "#8b7cf6";
}

export function modelPrice(model: ModelInfo | undefined): string {
  if (!model) return "";
  if (!model.cost.input) return "local";
  return `$${model.cost.input}/M in · $${model.cost.output}/M out`;
}

export function firstLine(text: string, max = 80): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

export function toolTitle(name: string, input: Record<string, unknown>): string {
  const value = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  switch (name) {
    case "bash":
      return value("command").split("\n")[0];
    case "read":
    case "write":
    case "edit":
    case "patch":
      return value("path");
    case "grep":
      return value("pattern");
    case "glob":
      return value("pattern");
    case "webfetch":
      return value("url");
    case "connector":
      return `${value("connector")}.${value("action")}`;
    case "task":
      return value("description");
    case "computer":
      return value("action");
    default:
      return value("description") || name;
  }
}

export function toolKind(name: string): "read" | "edit" | "command" | "network" | "app" | "computer" | "task" | "other" {
  if (["read", "grep", "glob", "ls"].includes(name)) return "read";
  if (["write", "edit", "patch"].includes(name)) return "edit";
  if (name === "bash") return "command";
  if (name === "webfetch") return "network";
  if (name === "connector") return "app";
  if (name === "computer") return "computer";
  if (name === "task") return "task";
  return "other";
}
