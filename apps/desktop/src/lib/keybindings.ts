/** Keybinding system: parse human-readable chords, match keyboard events. */

export type CommandId =
  | "palette"
  | "new-bot"
  | "new-thread"
  | "settings"
  | "toggle-panel"
  | "next-theme";

export const DEFAULT_KEYBINDINGS: Record<CommandId, string> = {
  palette: "Mod+K",
  "new-bot": "Mod+N",
  "new-thread": "Mod+T",
  settings: "Mod+,",
  "toggle-panel": "Mod+B",
  "next-theme": "Mod+Shift+T",
};

export const COMMAND_LABELS: Record<CommandId, string> = {
  palette: "Open command palette",
  "new-bot": "Create a new bot",
  "new-thread": "New thread",
  settings: "Open settings",
  "toggle-panel": "Toggle activity panel",
  "next-theme": "Cycle theme",
};

export interface Chord {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

/** Parse a chord such as "Mod+Shift+K", "Ctrl+Alt+Delete", "F1". */
export function parseChord(input: string): Chord | undefined {
  const parts = input.split("+").map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  const key = parts[parts.length - 1]!;
  let mod = false;
  let alt = false;
  let shift = false;
  for (const part of parts.slice(0, -1)) {
    const lower = part.toLowerCase();
    if (lower === "mod" || lower === "cmd" || lower === "ctrl" || lower === "meta" || lower === "super") mod = true;
    else if (lower === "alt" || lower === "option") alt = true;
    else if (lower === "shift") shift = true;
    else return undefined;
  }
  if (!key) return undefined;
  return { mod, alt, shift, key: key.length === 1 ? key.toLowerCase() : key };
}

export function formatChord(chord: Chord): string {
  const parts: string[] = [];
  if (chord.mod) parts.push("Mod");
  if (chord.alt) parts.push("Alt");
  if (chord.shift) parts.push("Shift");
  parts.push(chord.key.length === 1 ? chord.key.toUpperCase() : chord.key);
  return parts.join("+");
}

export function matchesEvent(chord: Chord, event: KeyboardEvent): boolean {
  const meta = event.metaKey || event.ctrlKey;
  if (chord.mod !== meta) return false;
  if (chord.alt !== event.altKey) return false;
  if (chord.shift !== event.shiftKey) return false;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return chord.key === key;
}

/** Load keybindings from localStorage, merging over defaults. */
export function loadKeybindings(): Record<CommandId, string> {
  const result = { ...DEFAULT_KEYBINDINGS };
  try {
    const raw = localStorage.getItem("yourcode.keybindings");
    if (!raw) return result;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const id of Object.keys(DEFAULT_KEYBINDINGS) as CommandId[]) {
      const value = parsed[id];
      if (typeof value === "string" && parseChord(value)) result[id] = value;
    }
  } catch {
    // ignore malformed storage
  }
  return result;
}

export function saveKeybindings(bindings: Record<CommandId, string>): void {
  try {
    localStorage.setItem("yourcode.keybindings", JSON.stringify(bindings));
  } catch {
    // ignore storage failures
  }
}

/** Resolve which command a keyboard event maps to, if any. */
export function commandForEvent(event: KeyboardEvent, bindings: Record<CommandId, string>): CommandId | undefined {
  for (const id of Object.keys(bindings) as CommandId[]) {
    const chord = parseChord(bindings[id]!);
    if (chord && matchesEvent(chord, event)) return id;
  }
  return undefined;
}
