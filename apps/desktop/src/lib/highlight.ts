export interface Token {
  text: string;
  kind: "plain" | "keyword" | "string" | "number" | "comment" | "type" | "function" | "punct";
}

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "class", "extends", "implements",
  "interface", "type", "enum", "import", "from", "export", "default", "async", "await", "new", "throw", "try",
  "catch", "finally", "switch", "case", "break", "continue", "typeof", "instanceof", "in", "of", "as",
  "satisfies", "readonly", "public", "private", "protected", "static", "void", "null", "undefined", "true",
  "false", "this", "super", "def", "elif", "with", "except", "raise", "lambda", "yield", "None", "True",
  "False", "self", "package", "func", "struct", "go", "defer", "chan", "select", "map", "nil", "fn", "mut",
  "pub", "impl", "trait", "use", "mod", "match", "Some", "Ok", "Err", "echo", "then", "fi", "done",
]);

const TOKEN_RE = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b|[{}()[\].,;:+\-*/%=<>!&|?]+)/g;

export function tokenize(line: string, lang: string): Token[] {
  if (!line) return [];
  const tokens: Token[] = [];
  let last = 0;
  const isHashComment = ["py", "python", "sh", "bash", "zsh", "yml", "yaml", "toml", "rb"].includes(lang.toLowerCase());
  for (const match of line.matchAll(TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ text: line.slice(last, index), kind: "plain" });
    const token = match[0];
    if (token.startsWith("//") || token.startsWith("/*") || (token.startsWith("#") && isHashComment)) {
      tokens.push({ text: token, kind: "comment" });
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) {
      tokens.push({ text: token, kind: "string" });
    } else if (/^\d/.test(token)) {
      tokens.push({ text: token, kind: "number" });
    } else if (KEYWORDS.has(token)) {
      tokens.push({ text: token, kind: "keyword" });
    } else if (/^[A-Z]/.test(token)) {
      tokens.push({ text: token, kind: "type" });
    } else if (/^[{}()[\].,;:+\-*/%=<>!&|?]+$/.test(token)) {
      tokens.push({ text: token, kind: "punct" });
    } else {
      tokens.push({ text: token, kind: "plain" });
    }
    last = index + token.length;
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: "plain" });
  return tokens;
}

export function diffLines(patch: string): { text: string; kind: "add" | "del" | "context" | "hunk" }[] {
  return patch
    .split("\n")
    .filter((line) => line && !line.startsWith("---") && !line.startsWith("+++"))
    .map((line) => {
      if (line.startsWith("@@")) return { text: line, kind: "hunk" as const };
      if (line.startsWith("+")) return { text: line, kind: "add" as const };
      if (line.startsWith("-")) return { text: line, kind: "del" as const };
      return { text: line, kind: "context" as const };
    });
}
