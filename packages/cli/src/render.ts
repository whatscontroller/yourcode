import { mix, noColor, type Palette } from "./theme.ts";
import { displayWidth, wrapText } from "@yourcode/core";

const ESC = "\u001b[";

export function fg(hex: string): string {
  if (noColor) return "";
  const value = hex.replace("#", "");
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `${ESC}38;2;${r};${g};${b}m`;
}

export function bg(hex: string): string {
  if (noColor) return "";
  const value = hex.replace("#", "");
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `${ESC}48;2;${r};${g};${b}m`;
}

export const style = {
  bold: noColor ? "" : `${ESC}1m`,
  dim: noColor ? "" : `${ESC}2m`,
  italic: noColor ? "" : `${ESC}3m`,
  underline: noColor ? "" : `${ESC}4m`,
  strike: noColor ? "" : `${ESC}9m`,
  reset: noColor ? "" : `${ESC}0m`,
};

export function paint(text: string, color: string, extra = ""): string {
  if (noColor) return text;
  return `${fg(color)}${extra}${text}${style.reset}`;
}

export function bold(text: string): string {
  return `${style.bold}${text}${style.reset}`;
}

export function dim(text: string): string {
  return `${style.dim}${text}${style.reset}`;
}

const ANSI_PATTERN = new RegExp(`${ESC}[0-9;]*m`, "g");

export function stripAnsi(input: string): string {
  return input.replace(ANSI_PATTERN, "");
}

export function ansiWidth(input: string): number {
  return displayWidth(stripAnsi(input));
}

/** Truncates styled text without cutting escape sequences. */
export function clipAnsi(input: string, width: number): string {
  if (width <= 0) return "";
  if (ansiWidth(input) <= width) return input;
  let out = "";
  let used = 0;
  let index = 0;
  while (index < input.length) {
    if (input[index] === "\u001b") {
      const match = new RegExp(`^${ESC}[0-9;]*m`).exec(input.slice(index));
      if (match) {
        out += match[0];
        index += match[0].length;
        continue;
      }
    }
    const char = String.fromCodePoint(input.codePointAt(index)!);
    const charWidth = displayWidth(char);
    if (used + charWidth > width - 1) {
      out += "…";
      break;
    }
    out += char;
    used += charWidth;
    index += char.length;
  }
  return out + style.reset;
}

/* ------------------------------------------------------------------ */
/* Inline markdown                                                     */
/* ------------------------------------------------------------------ */

export interface Segment {
  text: string;
  color?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  bg?: string;
}

const INLINE_RE = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|~~[^~]+~~|\[[^\]]+\]\([^)]+\))/g;

export function parseInline(text: string, palette: Palette, base: Partial<Segment> = {}): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ ...base, text: text.slice(last, index) });
    const token = match[0];
    if (token.startsWith("`")) {
      segments.push({ ...base, text: token.slice(1, -1), color: palette.accent2, bg: palette.raised });
    } else if (token.startsWith("**") || token.startsWith("__")) {
      segments.push({ ...base, text: token.slice(2, -2), bold: true });
    } else if (token.startsWith("~~")) {
      segments.push({ ...base, text: token.slice(2, -2), strike: true, dim: true });
    } else if (token.startsWith("[")) {
      const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(token);
      if (link) {
        segments.push({ ...base, text: `${link[1]} (${link[2]})`, color: palette.accent, underline: true });
      }
    } else {
      segments.push({ ...base, text: token.slice(1, -1), italic: true });
    }
    last = index + token.length;
  }
  if (last < text.length) segments.push({ ...base, text: text.slice(last) });
  return segments.filter((segment) => segment.text.length);
}

function renderSegment(segment: Segment, palette: Palette): string {
  if (noColor) return segment.text;
  let out = "";
  if (segment.color) out += fg(segment.color);
  if (segment.bg) out += bg(segment.bg);
  if (segment.bold) out += style.bold;
  if (segment.dim) out += style.dim;
  if (segment.italic) out += style.italic;
  if (segment.underline) out += style.underline;
  if (segment.strike) out += style.strike;
  out += segment.text;
  if (out.length === segment.text.length) return out;
  return out + style.reset;
}

export function segmentsToLines(segments: Segment[], width: number, palette: Palette): string[] {
  const lines: string[] = [];
  let current = "";
  let used = 0;

  const push = () => {
    lines.push(current);
    current = "";
    used = 0;
  };

  for (const segment of segments) {
    for (const char of segment.text) {
      if (char === "\n") {
        push();
        continue;
      }
      const charWidth = displayWidth(char);
      if (used + charWidth > width) {
        push();
      }
      current += renderSegment({ ...segment, text: char }, palette);
      used += charWidth;
    }
  }
  if (current || !lines.length) lines.push(current);
  return lines;
}

/* ------------------------------------------------------------------ */
/* Code highlighting                                                   */
/* ------------------------------------------------------------------ */

const KEYWORDS: Record<string, string[]> = {
  ts: ["const", "let", "var", "function", "return", "if", "else", "for", "while", "class", "extends", "implements", "interface", "type", "enum", "import", "from", "export", "default", "async", "await", "new", "throw", "try", "catch", "finally", "switch", "case", "break", "continue", "typeof", "instanceof", "in", "of", "as", "satisfies", "readonly", "public", "private", "protected", "static", "void", "null", "undefined", "true", "false", "this", "super"],
  js: ["const", "let", "var", "function", "return", "if", "else", "for", "while", "class", "extends", "import", "from", "export", "default", "async", "await", "new", "throw", "try", "catch", "finally", "switch", "case", "break", "continue", "typeof", "instanceof", "in", "of", "null", "undefined", "true", "false", "this"],
  py: ["def", "class", "return", "if", "elif", "else", "for", "while", "import", "from", "as", "with", "try", "except", "finally", "raise", "lambda", "yield", "async", "await", "None", "True", "False", "self", "not", "and", "or", "in", "is", "pass", "break", "continue"],
  go: ["package", "import", "func", "return", "if", "else", "for", "range", "struct", "interface", "type", "var", "const", "go", "defer", "chan", "select", "case", "switch", "map", "nil", "true", "false", "error"],
  rust: ["fn", "let", "mut", "pub", "struct", "enum", "impl", "trait", "use", "mod", "match", "if", "else", "for", "while", "loop", "return", "self", "Self", "Some", "None", "Ok", "Err", "async", "await", "const", "static", "true", "false"],
  sh: ["if", "then", "else", "fi", "for", "do", "done", "while", "case", "esac", "function", "export", "local", "return", "echo", "cd", "set", "unset"],
  json: ["true", "false", "null"],
  sql: ["SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "JOIN", "GROUP", "ORDER", "LIMIT", "CREATE", "TABLE", "ALTER", "DROP", "AND", "OR", "NULL"],
};

function langKey(lang: string): string {
  const key = lang.toLowerCase();
  if (["ts", "tsx", "typescript"].includes(key)) return "ts";
  if (["js", "jsx", "javascript", "mjs", "cjs"].includes(key)) return "js";
  if (["py", "python"].includes(key)) return "py";
  if (["rs", "rust"].includes(key)) return "rust";
  if (["bash", "shell", "zsh", "console"].includes(key)) return "sh";
  if (["yml", "yaml", "toml", "ini"].includes(key)) return "sh";
  return key;
}

const TOKEN_RE = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

export function highlightCodeLine(line: string, lang: string, palette: Palette): string {
  if (noColor) return line;
  const key = langKey(lang);
  const keywords = new Set(KEYWORDS[key] ?? []);
  let out = "";
  let last = 0;
  for (const match of line.matchAll(TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > last) out += paint(line.slice(last, index), palette.text);
    const token = match[0];
    if (token.startsWith("//") || token.startsWith("#") || token.startsWith("/*")) {
      out += paint(token, palette.faint, style.italic);
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) {
      out += paint(token, palette.success);
    } else if (/^\d/.test(token)) {
      out += paint(token, palette.warn);
    } else if (keywords.has(token)) {
      out += paint(token, palette.accent, style.bold);
    } else if (/^[A-Z]/.test(token)) {
      out += paint(token, palette.accent2);
    } else {
      out += paint(token, palette.text);
    }
    last = index + token.length;
  }
  if (last < line.length) out += paint(line.slice(last), palette.text);
  return out;
}

/* ------------------------------------------------------------------ */
/* Blocks                                                              */
/* ------------------------------------------------------------------ */

export interface MarkdownOptions {
  codeGutter?: boolean;
}

export function markdown(text: string, width: number, palette: Palette, options: MarkdownOptions = {}): string[] {
  const lines: string[] = [];
  const source = text.replace(/\r\n/g, "\n").split("\n");
  let index = 0;

  while (index < source.length) {
    const line = source[index];

    if (line.trimStart().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const code: string[] = [];
      index++;
      while (index < source.length && !source[index].trimStart().startsWith("```")) {
        code.push(source[index]);
        index++;
      }
      index++;
      const inner = width - 4;
      if (options.codeGutter !== false) {
        lines.push(paint(`  ╭─ ${lang || "code"} ${"─".repeat(Math.max(0, inner - (lang.length || 4) - 5))}`, palette.border));
      }
      for (const codeLine of code) {
        const highlighted = highlightCodeLine(codeLine, lang, palette);
        const clipped = clipAnsi(highlighted, Math.max(1, inner - 2));
        lines.push(paint("  │ ", palette.border) + clipped);
      }
      if (options.codeGutter !== false) lines.push(paint(`  ╰${"─".repeat(Math.max(0, inner))}`, palette.border));
      continue;
    }

    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      lines.push(paint("  " + "─".repeat(Math.max(0, width - 4)), palette.border));
      index++;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = heading[2].trim();
      const color = level <= 2 ? palette.text : palette.muted;
      const prefix = level <= 2 ? "" : "  ";
      const rendered = segmentsToLines(parseInline(content, palette, { bold: true, color }), width - 2, palette);
      lines.push("");
      for (const entry of rendered) lines.push(prefix + entry);
      if (level === 1) lines.push(paint("  " + "─".repeat(Math.max(0, width - 6)), palette.border));
      index++;
      continue;
    }

    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      const rendered = segmentsToLines(parseInline(quote[1], palette, { color: palette.muted, italic: true }), width - 6, palette);
      for (const entry of rendered) lines.push(paint("  │ ", palette.accent) + entry);
      index++;
      continue;
    }

    const list = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (list) {
      const indent = Math.min(6, Math.floor(list[1].length / 2) * 2);
      const bullet = /^\d/.test(list[2]) ? list[2] : "•";
      const prefix = " ".repeat(indent) + paint(bullet + " ", palette.accent);
      const rendered = segmentsToLines(parseInline(list[3], palette), width - indent - 4, palette);
      rendered.forEach((entry, entryIndex) => {
        lines.push(entryIndex === 0 ? "  " + prefix + entry : "  " + " ".repeat(indent + bullet.length + 1) + entry);
      });
      index++;
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[-: |]+\|\s*$/.test(source[index + 1] ?? "")) {
      const header = line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
      index += 2;
      const rows: string[][] = [];
      while (index < source.length && /^\s*\|.*\|\s*$/.test(source[index])) {
        rows.push(source[index].trim().slice(1, -1).split("|").map((cell) => cell.trim()));
        index++;
      }
      const columns = header.length;
      const cellWidth = Math.max(6, Math.floor((width - 4 - columns) / columns));
      const renderRow = (cells: string[], isHeader: boolean) =>
        "  " +
        cells
          .map((cell) => {
            const clipped = clipAnsi(segmentsToLines(parseInline(cell, palette, isHeader ? { bold: true } : {}), cellWidth - 1, palette)[0] ?? "", cellWidth - 1);
            return clipped + " ".repeat(Math.max(0, cellWidth - 1 - ansiWidth(clipped)));
          })
          .join(paint("│", palette.border));
      lines.push(renderRow(header, true));
      lines.push(paint("  " + "─".repeat(Math.min(width - 4, cellWidth * columns)), palette.border));
      for (const row of rows) lines.push(renderRow(row, false));
      continue;
    }

    if (!line.trim()) {
      if (lines.length && lines[lines.length - 1] !== "") lines.push("");
      index++;
      continue;
    }

    const paragraph: string[] = [line];
    index++;
    while (index < source.length) {
      const next = source[index];
      if (!next.trim() || next.trimStart().startsWith("```") || /^(#{1,6})\s/.test(next) || /^\s*([-*+]|\d+[.)])\s+/.test(next) || /^\s*>/.test(next)) break;
      paragraph.push(next);
      index++;
    }
    const joined = paragraph.join(" ");
    const rendered = segmentsToLines(parseInline(joined, palette), width - 2, palette);
    for (const entry of rendered) lines.push("  " + entry);
  }

  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/* ------------------------------------------------------------------ */
/* Diff                                                                */
/* ------------------------------------------------------------------ */

export function diffView(patch: string, width: number, palette: Palette, maxLines = 24): string[] {
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let shown = 0;
  let hidden = 0;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("---") || line.startsWith("+++")) continue;
    if (shown >= maxLines) {
      hidden++;
      continue;
    }
    if (line.startsWith("@@")) {
      out.push(paint(clipAnsi(line, width - 4), palette.accent, style.dim));
    } else if (line.startsWith("+")) {
      out.push(paint(clipAnsi(line, width - 4), palette.success));
    } else if (line.startsWith("-")) {
      out.push(paint(clipAnsi(line, width - 4), palette.danger));
    } else {
      out.push(paint(clipAnsi(line, width - 4), palette.muted));
    }
    shown++;
  }
  if (hidden) out.push(paint(`  … ${hidden} more diff lines`, palette.faint));
  return out;
}

/* ------------------------------------------------------------------ */
/* Boxes + logo                                                        */
/* ------------------------------------------------------------------ */

export function box(title: string, content: string[], width: number, palette: Palette, accent = palette.accent): string[] {
  const inner = Math.max(10, width - 4);
  const titleText = ` ${title} `;
  const topFill = Math.max(0, inner - ansiWidth(titleText) - 1);
  const lines: string[] = [];
  lines.push(paint("╭─", accent) + paint(titleText, accent, style.bold) + paint("─".repeat(topFill) + "╮", accent));
  for (const entry of content) {
    const clipped = clipAnsi(entry, inner);
    const pad = " ".repeat(Math.max(0, inner - ansiWidth(clipped)));
    lines.push(paint("│ ", accent) + clipped + pad + paint(" │", accent));
  }
  lines.push(paint("╰" + "─".repeat(inner) + "╯", accent));
  return lines;
}

const WORDMARK = [
  " ██╗   ██╗ ██████╗ ██╗   ██╗██████╗  ██████╗ ██████╗ ██████╗ ███████╗",
  " ╚██╗ ██╔╝██╔═══██╗██║   ██║██╔══██╗██╔════╝██╔═══██╗██╔══██╗██╔════╝",
  "  ╚████╔╝ ██║   ██║██║   ██║██████╔╝██║     ██║   ██║██║  ██║█████╗  ",
  "   ╚██╔╝  ██║   ██║██║   ██║██╔══██╗██║     ██║   ██║██║  ██║██╔══╝  ",
  "    ██║   ╚██████╔╝╚██████╔╝██║  ██║╚██████╗╚██████╔╝██████╔╝███████╗",
  "    ╚═╝    ╚═════╝  ╚═════╝ ╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝",
];

export function wordmark(palette: Palette, width: number): string[] {
  if (width < 78 || noColor) {
    return [paint("your", palette.text, style.bold) + paint("code", palette.accent, style.bold)];
  }
  return WORDMARK.map((line) => {
    let out = "";
    for (let index = 0; index < line.length; index++) {
      const amount = index / Math.max(1, line.length - 1);
      out += paint(line[index], mix(palette.accent, palette.accent2, amount));
    }
    return out;
  });
}

export function mark(palette: Palette): string {
  return paint("◆", palette.accent) + paint("▎", palette.accent2);
}

export function rule(width: number, palette: Palette): string {
  return paint("─".repeat(Math.max(0, width)), palette.border);
}

export function padTo(text: string, width: number): string {
  const delta = width - ansiWidth(text);
  return delta > 0 ? text + " ".repeat(delta) : text;
}

export function fitLines(lines: string[], width: number): string[] {
  return lines.map((line) => {
    const clipped = clipAnsi(line, width);
    return padTo(clipped, width);
  });
}

export { wrapText };
