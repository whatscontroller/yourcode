const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, "");
}

export function truncate(input: string, max: number, suffix = "…"): string {
  if (max <= 0) return "";
  if (input.length <= max) return input;
  return input.slice(0, Math.max(0, max - suffix.length)) + suffix;
}

export function truncateMiddle(input: string, max: number): string {
  if (input.length <= max) return input;
  const head = Math.ceil((max - 1) / 2);
  const tail = Math.floor((max - 1) / 2);
  return input.slice(0, head) + "…" + input.slice(input.length - tail);
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count} ${count === 1 ? singular : pluralForm ?? `${singular}s`}`;
}

export function capitalize(input: string): string {
  return input.charAt(0).toUpperCase() + input.slice(1);
}

export function kebab(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function formatNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatCost(usd: number): string {
  if (usd <= 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatRelative(timestamp: number, now = Date.now()): string {
  const diff = Math.max(0, now - timestamp);
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Rough token estimate used before a provider reports usage. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.8);
}

export function indent(input: string, prefix: string): string {
  return input
    .split("\n")
    .map((line) => (line.length ? prefix + line : line))
    .join("\n");
}

export function firstLine(input: string, max = 80): string {
  const line = input.trim().split("\n")[0] ?? "";
  return truncate(line, max);
}

export function dedent(input: string): string {
  const lines = input.replace(/\t/g, "  ").split("\n");
  const widths = lines
    .filter((line) => line.trim().length)
    .map((line) => line.match(/^ */)![0].length);
  const min = widths.length ? Math.min(...widths) : 0;
  return lines.map((line) => line.slice(min)).join("\n");
}

/** Visible width with East-Asian wide char awareness (no ANSI handling). */
export function displayWidth(input: string): number {
  let width = 0;
  for (const char of input) {
    const code = char.codePointAt(0)!;
    if (code === 0x200d || (code >= 0xfe00 && code <= 0xfe0f)) continue;
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x1f900 && code <= 0x1f9ff) ||
      (code >= 0x1f680 && code <= 0x1f6ff) ||
      (code >= 0x2600 && code <= 0x27bf)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

export function padEndVisible(input: string, width: number): string {
  const delta = width - displayWidth(input);
  return delta > 0 ? input + " ".repeat(delta) : input;
}

export function padStartVisible(input: string, width: number): string {
  const delta = width - displayWidth(input);
  return delta > 0 ? " ".repeat(delta) + input : input;
}

export function wrapText(input: string, width: number): string[] {
  if (width <= 0) return [input];
  const out: string[] = [];
  for (const rawLine of input.split("\n")) {
    if (!rawLine.length) {
      out.push("");
      continue;
    }
    let line = "";
    let lineWidth = 0;
    for (const char of rawLine) {
      const w = displayWidth(char);
      if (lineWidth + w > width && line.length) {
        out.push(line);
        line = "";
        lineWidth = 0;
      }
      line += char;
      lineWidth += w;
    }
    out.push(line);
  }
  return out;
}
