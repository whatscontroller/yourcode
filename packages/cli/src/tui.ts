import readline from "node:readline";
import type { Message, ModelInfo, Part, PermissionRequest, Session, ToolPart } from "@yourcode/protocol";
import { App, formatBytes, formatCost, formatDuration, formatNumber } from "@yourcode/core";
import { palette as makePalette, type Palette } from "./theme.ts";
import {
  ansiWidth,
  box,
  clipAnsi,
  diffView,
  dim,
  fg,
  fitLines,
  mark,
  markdown,
  paint,
  padTo,
  rule,
  segmentsToLines,
  parseInline,
  style,
  wordmark,
} from "./render.ts";
import { displayWidth, wrapText } from "@yourcode/core";

type OverlayKind = "model" | "sessions" | "bots" | "help" | "agents";

interface OverlayItem {
  label: string;
  hint?: string;
  value: string;
}

interface Overlay {
  kind: OverlayKind;
  title: string;
  items: OverlayItem[];
  index: number;
  filter: string;
}

export interface TuiOptions {
  app: App;
  sessionID: string;
  model: string;
  agent: string;
  theme?: string;
  onExit: (sessionID: string) => void;
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export class Tui {
  private app: App;
  private sessionID: string;
  private model: string;
  private agent: string;
  private palette: Palette;
  private messages: Message[] = [];
  private session: Session | undefined;
  private input = "";
  private cursor = 0;
  private scroll = 0;
  private busy = false;
  private statusText = "";
  private startedAt = 0;
  private spinnerIndex = 0;
  private spinnerTimer?: NodeJS.Timeout;
  private overlay?: Overlay;
  private permissions: PermissionRequest[] = [];
  private history: string[] = [];
  private historyIndex = 0;
  private reasoningOpen = false;
  private expanded = new Set<string>();
  private showHelp = true;
  private renderQueued = false;
  private lastRender = 0;
  private disposed = false;
  private onExit: (sessionID: string) => void;
  private keyHandler: (input: string, key: readline.Key) => void;
  private resizeHandler: () => void;
  private unsubscribe: () => void;

  constructor(options: TuiOptions) {
    this.app = options.app;
    this.sessionID = options.sessionID;
    this.model = options.model;
    this.agent = options.agent;
    this.palette = makePalette(options.theme);
    this.onExit = options.onExit;
    this.keyHandler = (input, key) => this.handleKey(input, key);
    this.resizeHandler = () => this.render(true);
    this.unsubscribe = this.app.subscribe((event) => {
      if (event.type === "permission.requested") {
        if (event.request.sessionID === this.sessionID) this.permissions.push(event.request);
        this.queueRender();
        return;
      }
      if (event.type === "permission.resolved") {
        this.permissions = this.permissions.filter((entry) => entry.id !== event.requestID);
        this.queueRender();
        return;
      }
      if ("sessionID" in event && event.sessionID !== this.sessionID) return;
      if (event.type === "session.idle") {
        this.busy = false;
        this.statusText = "";
        this.stopSpinner();
      }
      if (event.type === "session.error") {
        this.busy = false;
        this.statusText = event.error;
        this.stopSpinner();
      }
      if (
        event.type === "message.created" ||
        event.type === "message.part.updated" ||
        event.type === "message.completed" ||
        event.type === "message.deleted" ||
        event.type === "session.updated"
      ) {
        void this.refresh();
      }
    });
  }

  async start(): Promise<void> {
    await this.load();
    process.stdout.write("\u001b[?1049h\u001b[?2004h\u001b[?25l");
    process.stdout.write("\u001b[2J\u001b[H");
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.on("keypress", this.keyHandler);
    process.stdout.on("resize", this.resizeHandler);
    this.render(true);
  }

  private async load(): Promise<void> {
    const session = await this.app.getSession(this.sessionID);
    if (session) {
      this.session = session;
      this.model = session.model || this.model;
      this.agent = session.agent || this.agent;
    }
    this.messages = await this.app.messages(this.sessionID);
  }

  private async refresh(): Promise<void> {
    this.messages = await this.app.messages(this.sessionID);
    const session = await this.app.getSession(this.sessionID);
    if (session) this.session = session;
    this.queueRender();
  }

  private queueRender(): void {
    if (this.disposed) return;
    if (this.renderQueued) return;
    this.renderQueued = true;
    const delay = Math.max(0, 33 - (Date.now() - this.lastRender));
    setTimeout(() => {
      this.renderQueued = false;
      this.render();
    }, delay);
  }

  private startSpinner(): void {
    if (this.spinnerTimer) return;
    this.spinnerTimer = setInterval(() => {
      this.spinnerIndex = (this.spinnerIndex + 1) % SPINNER.length;
      this.render();
    }, 90);
  }

  private stopSpinner(): void {
    if (!this.spinnerTimer) return;
    clearInterval(this.spinnerTimer);
    this.spinnerTimer = undefined;
  }

  /* ---------------------------------------------------------------- */
  /* Rendering                                                        */
  /* ---------------------------------------------------------------- */

  private width(): number {
    return Math.max(40, process.stdout.columns || 100);
  }

  private height(): number {
    return Math.max(16, process.stdout.rows || 30);
  }

  render(force = false): void {
    if (this.disposed) return;
    if (!force && Date.now() - this.lastRender < 16) return;
    this.lastRender = Date.now();
    const width = this.width();
    const height = this.height();
    const lines = this.compose(width, height);
    const out: string[] = ["\u001b[H"];
    for (let index = 0; index < height; index++) {
      out.push("\u001b[2K");
      out.push(lines[index] ?? "");
      if (index < height - 1) out.push("\r\n");
    }
    process.stdout.write(out.join(""));
  }

  private compose(width: number, height: number): string[] {
    const header = this.header(width);
    const footer = this.footer(width);
    const bodyHeight = Math.max(3, height - header.length - footer.length);
    const body = this.body(width, bodyHeight);
    const lines = [...header, ...body, ...footer];
    return fitLines(lines.slice(0, height), width);
  }

  private header(width: number): string[] {
    const project = this.app.directory.split("/").pop() ?? this.app.directory;
    const left = `${mark(this.palette)} ${paint("yourcode", this.palette.text, style.bold)} ${dim(paint(project, this.palette.muted))}`;
    const modelLabel = this.model.split("/").slice(1).join("/") || this.model;
    const agentColor = this.agent === "plan" ? this.palette.warn : this.palette.accent;
    const right =
      paint(modelLabel, this.palette.muted) +
      paint("  ·  ", this.palette.faint) +
      paint(this.agent, agentColor, style.bold);
    const gap = Math.max(1, width - ansiWidth(left) - ansiWidth(right) - 2);
    const top = " " + left + " ".repeat(gap) + right + " ";
    const second = " " + rule(width - 2, this.palette) + " ";
    return [top, second];
  }

  private footer(width: number): string[] {
    const lines: string[] = [];
    if (this.permissions.length) {
      lines.push(...this.approvalCard(width, this.permissions[0]));
    } else if (this.overlay) {
      lines.push(...this.overlayCard(width, this.overlay));
    } else if (this.input.startsWith("/") && !this.input.includes(" ")) {
      lines.push(...this.slashMenu(width));
    }

    const status = this.statusLine(width);
    if (status) lines.push(status);

    lines.push(...this.inputBox(width));
    const hint = this.busy
      ? `${dim("esc")} stop   ${dim("ctrl+o")} expand tools   ${dim("ctrl+c")} quit`
      : `${dim("enter")} send   ${dim("shift+enter")} newline   ${dim("/")} commands   ${dim("ctrl+p")} palette   ${dim("ctrl+c")} quit`;
    lines.push(" " + hint);
    return lines;
  }

  private statusLine(width: number): string {
    if (!this.busy) {
      if (this.statusText) return " " + paint(this.statusText, this.palette.danger);
      return "";
    }
    const elapsed = this.startedAt ? Date.now() - this.startedAt : 0;
    const tokens = (this.session?.tokens.input ?? 0) + (this.session?.tokens.output ?? 0);
    const parts = [
      paint(SPINNER[this.spinnerIndex], this.palette.accent, style.bold),
      paint(this.statusText || "working", this.palette.text),
      dim(formatDuration(elapsed)),
    ];
    if (tokens) parts.push(dim(`${formatNumber(tokens)} tokens`));
    if (this.session?.cost) parts.push(dim(formatCost(this.session.cost)));
    return " " + parts.join(dim("  ·  "));
  }

  private body(width: number, height: number): string[] {
    const lines = this.transcript(width);
    if (!lines.length) return this.emptyState(width, height);
    const total = lines.length;
    const maxScroll = Math.max(0, total - height);
    this.scroll = Math.min(this.scroll, maxScroll);
    const end = total - this.scroll;
    const start = Math.max(0, end - height);
    const slice = lines.slice(start, end);
    while (slice.length < height) slice.unshift("");
    if (this.scroll > 0) {
      slice[slice.length - 1] = " " + dim(`↑ ${this.scroll} lines · page down to return`);
    }
    return slice;
  }

  private emptyState(width: number, height: number): string[] {
    const lines: string[] = [];
    const art = wordmark(this.palette, width);
    const top = Math.max(0, Math.floor((height - art.length - 8) / 2));
    for (let index = 0; index < top; index++) lines.push("");
    for (const line of art) lines.push(" ".repeat(Math.max(0, Math.floor((width - ansiWidth(line)) / 2))) + line);
    lines.push("");
    const tagline = paint("the open-source, model-agnostic coding agent", this.palette.muted);
    lines.push(" ".repeat(Math.max(0, Math.floor((width - ansiWidth(tagline)) / 2))) + tagline);
    lines.push("");
    const hints = [
      ["/model", "choose a model"],
      ["/agent", "switch between build and plan"],
      ["/help", "keyboard + commands"],
    ];
    const blockWidth = Math.max(...hints.map(([command, description]) => command.length + 2 + description.length));
    for (const [command, description] of hints) {
      const entry = paint(command.padEnd(10), this.palette.accent) + "  " + dim(description);
      const pad = Math.max(0, Math.floor((width - blockWidth) / 2));
      lines.push(" ".repeat(pad) + entry);
    }
    return lines;
  }

  private transcript(width: number): string[] {
    const lines: string[] = [];
    for (const message of this.messages) {
      if (message.role === "user") {
        const text = message.parts
          .filter((part) => part.type === "text")
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("\n")
          .trim();
        if (!text) continue;
        lines.push("");
        const wrapped = segmentsToLines(parseInline(text, this.palette, { color: this.palette.user, bold: true }), width - 6, this.palette);
        wrapped.forEach((line, index) => {
          const gutter = index === 0 ? paint(" ▎ ", this.palette.accent) : paint(" ▎ ", this.palette.border);
          lines.push(gutter + line);
        });
        const attachments = message.parts.filter((part) => part.type === "file");
        for (const attachment of attachments) {
          if (attachment.type === "file") lines.push(paint(" ▎ ", this.palette.border) + dim(`[${attachment.mime}] ${attachment.path}`));
        }
        continue;
      }

      if (message.role === "tool") continue;

      for (const part of message.parts) {
        const rendered = this.renderPart(part, width);
        if (rendered.length) lines.push(...rendered);
      }
      if (message.error && !message.parts.some((part) => part.type === "error")) {
        lines.push("  " + paint("✖ " + message.error, this.palette.danger));
      }
    }
    return lines;
  }

  private renderPart(part: Part, width: number): string[] {
    switch (part.type) {
      case "step":
        if (part.index === 0) return [];
        return [""];
      case "reasoning": {
        const label = `thinking · ${part.text.length} chars`;
        if (!this.reasoningOpen) {
          return ["", "  " + paint("◇ ", this.palette.reasoning) + dim(label) + dim("  ctrl+r to read")];
        }
        const body = segmentsToLines(parseInline(part.text, this.palette, { color: this.palette.reasoning, italic: true }), width - 8, this.palette);
        return ["", "  " + paint("◇ ", this.palette.reasoning) + dim(label), ...body.map((line) => paint("    │ ", this.palette.border) + line)];
      }
      case "text":
        return ["", ...markdown(part.text, width - 2, this.palette)];
      case "error":
        return ["", "  " + paint("✖ ", this.palette.danger) + paint(part.message, this.palette.danger)];
      case "file":
        return ["", "  " + dim(`[${part.mime}] ${part.path}`)];
      case "tool":
        return this.renderTool(part, width);
      default:
        return [];
    }
  }

  private renderTool(part: ToolPart, width: number): string[] {
    const state = part.state;
    const icon =
      state.status === "completed"
        ? paint("●", this.palette.success)
        : state.status === "running"
          ? paint("◐", this.palette.accent)
          : state.status === "error"
            ? paint("✖", this.palette.danger)
            : state.status === "denied"
              ? paint("⊘", this.palette.faint)
              : state.status === "awaiting-approval"
                ? paint("◇", this.palette.warn)
                : paint("○", this.palette.faint);
    const name = paint(part.name, this.palette.tool, style.bold);
    const title = part.title ?? this.toolTitle(part);
    const header = `  ${icon} ${name} ${paint(clipAnsi(title, Math.max(10, width - 34)), this.palette.text)}`;
    const meta: string[] = [];
    if (state.status === "completed") {
      const duration = state.ended - state.started;
      if (duration > 50) meta.push(dim(formatDuration(duration)));
      if (state.metadata?.added !== undefined) {
        meta.push(paint(`+${state.metadata.added}`, this.palette.success) + paint(` -${state.metadata.removed ?? 0}`, this.palette.danger));
      }
    }
    if (state.status === "denied") meta.push(paint("denied", this.palette.faint));
    if (state.status === "awaiting-approval") meta.push(paint("needs approval", this.palette.warn));
    const metaText = meta.length ? "  " + meta.join(dim(" · ")) : "";
    const lines = ["", header + metaText];

    const expanded = this.expanded.has(part.id);
    const innerWidth = width - 8;

    if (state.status === "completed" || state.status === "error") {
      const output = state.status === "completed" ? state.output : state.error;
      const diff = state.status === "completed" ? (state.metadata?.diff as string | undefined) : undefined;
      if (diff) {
        lines.push(...diffView(diff, width, this.palette, expanded ? 200 : 12).map((line) => paint("    │ ", this.palette.border) + line));
      }
      const outputLines = output.split("\n");
      const limit = expanded ? outputLines.length : Math.min(4, outputLines.length);
      for (const line of outputLines.slice(0, limit)) {
        lines.push(paint("    │ ", this.palette.border) + dim(clipAnsi(line, innerWidth)));
      }
      if (!expanded && outputLines.length > limit) {
        lines.push(paint("    │ ", this.palette.border) + dim(`… ${outputLines.length - limit} more lines · ctrl+o`));
      }
    } else if (state.status === "running") {
      lines.push(paint("    │ ", this.palette.border) + dim("running…"));
    }
    return lines;
  }

  private toolTitle(part: ToolPart): string {
    const input = part.input as Record<string, unknown>;
    if (typeof input.command === "string") return input.command.slice(0, 80);
    if (typeof input.path === "string") return input.path;
    if (typeof input.pattern === "string") return input.pattern;
    if (typeof input.url === "string") return input.url;
    return "";
  }

  private inputBox(width: number): string[] {
    const inner = width - 6;
    const promptColor = this.agent === "plan" ? this.palette.warn : this.palette.accent;
    const prompt = this.busy ? paint("  ⋯ ", this.palette.faint) : paint("  › ", promptColor, style.bold);
    const value = this.input;
    const wrapped = wrapInput(value, inner);
    const lines: string[] = [];
    const cursorPos = this.cursor;
    let consumed = 0;
    for (let index = 0; index < wrapped.length; index++) {
      const entry = wrapped[index];
      let content = entry;
      if (cursorPos >= consumed && cursorPos <= consumed + entry.length) {
        const offset = cursorPos - consumed;
        const before = content.slice(0, offset);
        const at = content.slice(offset, offset + 1) || " ";
        const after = content.slice(offset + 1);
        content = before + `\u001b[7m${at}\u001b[27m` + after;
      }
      consumed += entry.length + (entry.endsWith("\\n") ? 0 : 0);
      const prefix = index === 0 ? prompt : "    ";
      lines.push(prefix + content);
    }
    if (!wrapped.length) lines.push(prompt);
    return lines;
  }

  private slashMenu(width: number): string[] {
    const matches = COMMANDS.filter((command) => command.name.startsWith(this.input.toLowerCase())).slice(0, 6);
    if (!matches.length) return [];
    const lines: string[] = [];
    for (const command of matches) {
      lines.push(
        "  " +
          paint(command.name.padEnd(12), this.palette.accent) +
          dim(command.description) +
          (command.args ? dim(`  ${command.args}`) : ""),
      );
    }
    return lines;
  }

  private approvalCard(width: number, request: PermissionRequest): string[] {
    const content: string[] = [];
    content.push(paint(request.kind.toUpperCase(), this.palette.faint) + "  " + paint(request.title, this.palette.text, style.bold));
    if (request.description) content.push(dim(request.description));
    if (request.kind === "command" && request.patterns[0]) {
      content.push("");
      content.push(paint("$ ", this.palette.accent) + clipAnsi(request.patterns[0], width - 10));
    }
    if (request.diff) {
      content.push("");
      content.push(...diffView(request.diff, width - 6, this.palette, 12));
    }
    content.push("");
    content.push(
      paint("[y]", this.palette.success) +
        " allow once   " +
        paint("[a]", this.palette.accent) +
        " always   " +
        paint("[n]", this.palette.danger) +
        " deny" +
        dim("   (or type a reply and press enter)"),
    );
    return box("approval needed", content, width - 2, this.palette, this.palette.warn).map((line) => " " + line);
  }

  private overlayCard(width: number, overlay: Overlay): string[] {
    const items = overlay.items.filter((item) =>
      overlay.filter ? (item.label + " " + (item.hint ?? "")).toLowerCase().includes(overlay.filter.toLowerCase()) : true,
    );
    const visible = 10;
    const start = Math.max(0, Math.min(overlay.index - Math.floor(visible / 2), Math.max(0, items.length - visible)));
    const content: string[] = [];
    for (let index = start; index < Math.min(items.length, start + visible); index++) {
      const item = items[index];
      const selected = index === overlay.index;
      const prefix = selected ? paint("❯ ", this.palette.accent, style.bold) : "  ";
      const label = selected ? paint(item.label, this.palette.text, style.bold) : paint(item.label, this.palette.muted);
      const hint = item.hint ? dim("  " + item.hint) : "";
      content.push(prefix + label + hint);
    }
    if (!items.length) content.push(dim("  nothing found"));
    content.push("");
    content.push(dim("  ↑↓ move   enter select   esc close"));
    return box(overlay.title, content, width - 2, this.palette).map((line) => " " + line);
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                            */
  /* ---------------------------------------------------------------- */

  private handleKey(input: string, key: readline.Key): void {
    if (this.disposed) return;
    if (key.ctrl && key.name === "c") {
      if (this.busy) {
        this.app.abort(this.sessionID);
        this.busy = false;
        this.statusText = "aborted";
        this.stopSpinner();
        this.render();
      } else {
        this.dispose();
      }
      return;
    }

    if (this.permissions.length) {
      this.handleApprovalKey(input, key);
      return;
    }

    if (this.overlay) {
      this.handleOverlayKey(input, key);
      return;
    }

    if (key.name === "escape") {
      if (this.busy) {
        this.app.abort(this.sessionID);
        this.busy = false;
        this.statusText = "aborted";
        this.stopSpinner();
      } else if (this.input) {
        this.input = "";
        this.cursor = 0;
      }
      this.render();
      return;
    }

    if (key.ctrl && key.name === "p") {
      void this.openOverlay("help");
      return;
    }
    if (key.ctrl && key.name === "o") {
      const lastTool = [...this.messages].reverse().flatMap((message) => message.parts).find((part) => part.type === "tool");
      if (lastTool && lastTool.type === "tool") {
        if (this.expanded.has(lastTool.id)) this.expanded.delete(lastTool.id);
        else this.expanded.add(lastTool.id);
      }
      return this.render();
    }
    if (key.ctrl && key.name === "r") {
      this.reasoningOpen = !this.reasoningOpen;
      return this.render();
    }
    if (key.name === "pageup") {
      this.scroll += Math.max(4, Math.floor(this.height() / 2));
      return this.render();
    }
    if (key.name === "pagedown") {
      this.scroll = Math.max(0, this.scroll - Math.max(4, Math.floor(this.height() / 2)));
      return this.render();
    }
    if (key.name === "up" && !this.input.includes("\n")) {
      if (this.history.length) {
        this.historyIndex = Math.max(0, this.historyIndex - 1);
        this.input = this.history[this.historyIndex] ?? "";
        this.cursor = this.input.length;
        return this.render();
      }
    }
    if (key.name === "down" && !this.input.includes("\n")) {
      if (this.history.length) {
        this.historyIndex = Math.min(this.history.length, this.historyIndex + 1);
        this.input = this.history[this.historyIndex] ?? "";
        this.cursor = this.input.length;
        return this.render();
      }
    }
    if (key.ctrl && key.name === "j") {
      this.insert("\n");
      return this.render();
    }
    if (key.name === "return" || key.name === "enter") {
      if (key.shift) {
        this.insert("\n");
        return this.render();
      }
      void this.submit();
      return;
    }
    if (key.name === "backspace") {
      if (this.cursor > 0) {
        this.input = this.input.slice(0, this.cursor - 1) + this.input.slice(this.cursor);
        this.cursor--;
      }
      return this.render();
    }
    if (key.name === "delete") {
      this.input = this.input.slice(0, this.cursor) + this.input.slice(this.cursor + 1);
      return this.render();
    }
    if (key.name === "left") {
      this.cursor = Math.max(0, this.cursor - 1);
      return this.render();
    }
    if (key.name === "right") {
      this.cursor = Math.min(this.input.length, this.cursor + 1);
      return this.render();
    }
    if (key.ctrl && key.name === "a") {
      this.cursor = 0;
      return this.render();
    }
    if (key.ctrl && key.name === "e") {
      this.cursor = this.input.length;
      return this.render();
    }
    if (key.ctrl && key.name === "u") {
      this.input = this.input.slice(this.cursor);
      this.cursor = 0;
      return this.render();
    }
    if (key.ctrl && key.name === "k") {
      this.input = this.input.slice(0, this.cursor);
      return this.render();
    }
    if (key.ctrl && key.name === "w") {
      const before = this.input.slice(0, this.cursor);
      const trimmed = before.replace(/\s*\S*$/, "");
      this.input = trimmed + this.input.slice(this.cursor);
      this.cursor = trimmed.length;
      return this.render();
    }
    if (key.name === "tab") {
      const match = COMMANDS.find((command) => command.name.startsWith(this.input.toLowerCase()));
      if (match && this.input.startsWith("/")) {
        this.input = match.name + " ";
        this.cursor = this.input.length;
      }
      return this.render();
    }
    if (input && !key.ctrl && !key.meta) {
      const cleaned = input.replace(/\u001b\[200~/g, "").replace(/\u001b\[201~/g, "").replace(/\r/g, "\n");
      this.insert(cleaned);
      return this.render();
    }
    this.render();
  }

  private insert(text: string): void {
    this.input = this.input.slice(0, this.cursor) + text + this.input.slice(this.cursor);
    this.cursor += text.length;
  }

  private handleApprovalKey(input: string, key: readline.Key): void {
    const request = this.permissions[0];
    if (!request) return;
    if (key.name === "escape") {
      this.app.resolvePermission(request.id, "reject", "The user dismissed the approval");
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      const answer = this.input.trim();
      if (answer) {
        this.app.resolvePermission(request.id, "once", answer);
        this.input = "";
        this.cursor = 0;
      }
      return this.render();
    }
    if (input === "y" || input === "Y") {
      this.app.resolvePermission(request.id, "once");
      return;
    }
    if (input === "a" || input === "A") {
      this.app.resolvePermission(request.id, "always");
      return;
    }
    if (input === "n" || input === "N") {
      this.app.resolvePermission(request.id, "reject");
      return;
    }
    if (key.name === "backspace") {
      if (this.cursor > 0) {
        this.input = this.input.slice(0, this.cursor - 1) + this.input.slice(this.cursor);
        this.cursor--;
      }
      return this.render();
    }
    if (input && !key.ctrl) {
      this.insert(input);
      return this.render();
    }
    this.render();
  }

  private handleOverlayKey(input: string, key: readline.Key): void {
    const overlay = this.overlay!;
    const items = overlay.items.filter((item) =>
      overlay.filter ? (item.label + " " + (item.hint ?? "")).toLowerCase().includes(overlay.filter.toLowerCase()) : true,
    );
    if (key.name === "escape") {
      this.overlay = undefined;
      return this.render();
    }
    if (key.name === "up") {
      overlay.index = Math.max(0, overlay.index - 1);
      return this.render();
    }
    if (key.name === "down") {
      overlay.index = Math.min(Math.max(0, items.length - 1), overlay.index + 1);
      return this.render();
    }
    if (key.name === "return" || key.name === "enter") {
      const item = items[overlay.index];
      this.overlay = undefined;
      if (item) void this.choose(overlay.kind, item.value);
      return;
    }
    if (key.name === "backspace") {
      overlay.filter = overlay.filter.slice(0, -1);
      overlay.index = 0;
      return this.render();
    }
    if (input && !key.ctrl) {
      overlay.filter += input;
      overlay.index = 0;
      return this.render();
    }
    this.render();
  }

  private async choose(kind: OverlayKind, value: string): Promise<void> {
    if (kind === "model") {
      this.model = value;
      await this.app.updateSession(this.sessionID, { model: value });
      this.render();
    } else if (kind === "agents") {
      this.agent = value;
      await this.app.updateSession(this.sessionID, { agent: value });
      this.render();
    } else if (kind === "sessions") {
      this.sessionID = value;
      this.scroll = 0;
      await this.load();
      this.render(true);
    } else if (kind === "bots") {
      const bot = await this.app.bot(value);
      if (bot) {
        const thread = await this.app.ensureThread(bot.id);
        this.sessionID = thread.session.id;
        this.model = bot.model;
        this.agent = bot.agent;
        this.scroll = 0;
        await this.load();
        this.render(true);
      }
    } else if (kind === "help") {
      this.showHelp = false;
    }
  }

  private async openOverlay(kind: OverlayKind): Promise<void> {
    if (kind === "model") {
      const models = await this.app.models();
      this.overlay = {
        kind,
        title: "model",
        index: 0,
        filter: "",
        items: models.map((model) => ({
          label: model.name,
          hint: `${model.provider} · ${formatNumber(model.context)} ctx${model.cost.input ? ` · $${model.cost.input}/M in` : ""}`,
          value: model.id,
        })),
      };
    } else if (kind === "agents") {
      this.overlay = {
        kind,
        title: "agent",
        index: 0,
        filter: "",
        items: this.app.agentList().map((agent) => ({ label: agent.name, hint: agent.description, value: agent.name })),
      };
    } else if (kind === "sessions") {
      const sessions = await this.app.listSessions();
      this.overlay = {
        kind,
        title: "sessions",
        index: 0,
        filter: "",
        items: sessions.map((session) => ({
          label: session.title,
          hint: `${new Date(session.updatedAt).toLocaleString()} · ${session.messageCount} messages`,
          value: session.id,
        })),
      };
    } else if (kind === "bots") {
      const bots = await this.app.bots();
      this.overlay = {
        kind,
        title: "bots",
        index: 0,
        filter: "",
        items: bots.map((bot) => ({ label: `${bot.emoji} ${bot.name}`, hint: `${bot.model} · ${bot.tagline}`, value: bot.id })),
      };
    } else {
      this.overlay = {
        kind: "help",
        title: "commands",
        index: 0,
        filter: "",
        items: COMMANDS.map((command) => ({ label: command.name, hint: command.description, value: command.name })),
      };
    }
    this.render();
  }

  private async submit(): Promise<void> {
    const text = this.input.trim();
    if (!text) return;
    if (this.busy) return;
    this.input = "";
    this.cursor = 0;
    this.history.push(text);
    this.historyIndex = this.history.length;
    this.scroll = 0;

    if (text.startsWith("/")) {
      await this.runCommand(text);
      return;
    }

    this.busy = true;
    this.startedAt = Date.now();
    this.statusText = "thinking";
    this.startSpinner();
    this.render();
    try {
      await this.app.prompt(this.sessionID, { text, agent: this.agent, model: this.model });
    } catch (error) {
      this.statusText = error instanceof Error ? error.message : String(error);
    } finally {
      this.busy = false;
      this.stopSpinner();
      await this.refresh();
      this.render(true);
    }
  }

  private async runCommand(text: string): Promise<void> {
    const [command, ...rest] = text.slice(1).split(/\s+/);
    const argument = rest.join(" ").trim();
    switch (command) {
      case "help":
        return this.openOverlay("help");
      case "model":
        if (argument) {
          await this.choose("model", argument);
          return;
        }
        return this.openOverlay("model");
      case "agent":
      case "mode":
        if (argument) {
          await this.choose("agents", argument);
          return;
        }
        return this.openOverlay("agents");
      case "sessions":
        return this.openOverlay("sessions");
      case "bots":
        return this.openOverlay("bots");
      case "new": {
        const session = await this.app.createSession({ agent: this.agent, model: this.model, title: argument || "New session" });
        this.sessionID = session.id;
        this.scroll = 0;
        await this.load();
        return this.render(true);
      }
      case "compact": {
        this.busy = true;
        this.statusText = "compacting";
        this.startSpinner();
        this.render();
        try {
          const removed = await this.app.compact(this.sessionID);
          this.statusText = `compacted ${removed} messages`;
        } catch (error) {
          this.statusText = String(error);
        } finally {
          this.busy = false;
          this.stopSpinner();
          await this.refresh();
        }
        return;
      }
      case "undo":
      case "revert": {
        const result = await this.app.revert(this.sessionID);
        this.statusText = `reverted · ${result.restored} files restored`;
        await this.refresh();
        return;
      }
      case "tools": {
        const tools = await this.app.toolsInfo();
        this.overlay = {
          kind: "help",
          title: "tools",
          index: 0,
          filter: "",
          items: tools.map((tool) => ({ label: tool.name, hint: tool.description, value: tool.name })),
        };
        return this.render();
      }
      case "cost": {
        const session = this.session;
        this.statusText = session
          ? `${formatNumber(session.tokens.input)} in · ${formatNumber(session.tokens.output)} out · ${formatCost(session.cost)}`
          : "";
        return this.render();
      }
      case "clear":
        this.messages = [];
        return this.render(true);
      case "init": {
        this.busy = true;
        this.statusText = "writing AGENTS.md";
        this.startSpinner();
        try {
          const { initProject } = await import("./init.ts");
          await initProject(this.app);
          this.statusText = "created AGENTS.md";
        } catch (error) {
          this.statusText = String(error);
        } finally {
          this.busy = false;
          this.stopSpinner();
          this.render();
        }
        return;
      }
      case "exit":
      case "quit":
        return this.dispose();
      default:
        this.statusText = `unknown command: /${command}`;
        return this.render();
    }
  }

  /** Renders one frame without touching the terminal (used by tests and screenshots). */
  snapshot(width = 100, height = 32): string[] {
    return this.compose(width, height);
  }

  async submitText(text: string): Promise<void> {
    this.input = text;
    this.cursor = text.length;
    await this.submit();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.stopSpinner();
    process.stdin.removeListener("keypress", this.keyHandler);
    process.stdout.removeListener("resize", this.resizeHandler);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write("\u001b[?25h\u001b[?2004l\u001b[?1049l");
    this.onExit(this.sessionID);
  }
}

function wrapInput(value: string, width: number): string[] {
  if (!value) return [];
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    if (!paragraph) {
      lines.push("");
      continue;
    }
    let current = "";
    let used = 0;
    for (const char of paragraph) {
      const charWidth = displayWidth(char);
      if (used + charWidth > width) {
        lines.push(current);
        current = "";
        used = 0;
      }
      current += char;
      used += charWidth;
    }
    lines.push(current);
  }
  return lines;
}

interface Command {
  name: string;
  description: string;
  args?: string;
}

const COMMANDS: Command[] = [
  { name: "/help", description: "commands and keyboard shortcuts" },
  { name: "/model", description: "pick a model", args: "[provider/model]" },
  { name: "/agent", description: "switch agent (build, plan, review)" },
  { name: "/new", description: "start a new session" },
  { name: "/sessions", description: "resume a previous session" },
  { name: "/bots", description: "open a bot thread" },
  { name: "/compact", description: "summarise the conversation to free context" },
  { name: "/undo", description: "restore files and remove the last turn" },
  { name: "/tools", description: "list available tools" },
  { name: "/cost", description: "show token usage and cost" },
  { name: "/init", description: "write an AGENTS.md for this project" },
  { name: "/clear", description: "clear the screen" },
  { name: "/exit", description: "quit" },
];
