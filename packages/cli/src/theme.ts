export interface Palette {
  bg: string;
  panel: string;
  raised: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  accentSoft: string;
  accent2: string;
  success: string;
  warn: string;
  danger: string;
  border: string;
  user: string;
  tool: string;
  reasoning: string;
}

export const midnight: Palette = {
  bg: "#0b0d12",
  panel: "#11141b",
  raised: "#171b24",
  text: "#e7e9f0",
  muted: "#8d93a5",
  faint: "#5c6274",
  accent: "#8b7cf6",
  accentSoft: "#3a3556",
  accent2: "#4fd1c5",
  success: "#3ddc97",
  warn: "#f5b759",
  danger: "#ff6b6b",
  border: "#242938",
  user: "#b3a9ff",
  tool: "#4fd1c5",
  reasoning: "#6f7689",
};

export const daylight: Palette = {
  bg: "#fbfaf7",
  panel: "#f3f1ea",
  raised: "#ffffff",
  text: "#191b21",
  muted: "#5f6472",
  faint: "#8c90a0",
  accent: "#5b4bd6",
  accentSoft: "#e6e2ff",
  accent2: "#0f766e",
  success: "#0f7b52",
  warn: "#9a5b00",
  danger: "#c02626",
  border: "#ddd9cd",
  user: "#4b3fc4",
  tool: "#0f766e",
  reasoning: "#7c8194",
};

/** A curated palette: deep purple night sky with neon cyan. */
export const aurora: Palette = {
  bg: "#080b16",
  panel: "#0f1426",
  raised: "#161d33",
  text: "#e8ecff",
  muted: "#8f9bc4",
  faint: "#5a6487",
  accent: "#7c5cff",
  accentSoft: "#312a5c",
  accent2: "#22d3ee",
  success: "#34d399",
  warn: "#fbbf24",
  danger: "#fb7185",
  border: "#202944",
  user: "#a89bff",
  tool: "#22d3ee",
  reasoning: "#6b7599",
};

/** High-contrast dark palette inspired by Dracula. */
export const dracula: Palette = {
  bg: "#282a36",
  panel: "#21222c",
  raised: "#343746",
  text: "#f8f8f2",
  muted: "#a6a1a7",
  faint: "#6272a4",
  accent: "#bd93f9",
  accentSoft: "#44475a",
  accent2: "#50fa7b",
  success: "#50fa7b",
  warn: "#ffb86c",
  danger: "#ff5555",
  border: "#44475a",
  user: "#ff79c6",
  tool: "#8be9fd",
  reasoning: "#7f849c",
};

/** Cool blue-grey palette inspired by Nord. */
export const nord: Palette = {
  bg: "#2e3440",
  panel: "#3b4252",
  raised: "#434c5e",
  text: "#eceff4",
  muted: "#a8b3c4",
  faint: "#7b88a1",
  accent: "#88c0d0",
  accentSoft: "#434c5e",
  accent2: "#8fbcbb",
  success: "#a3be8c",
  warn: "#ebcb8b",
  danger: "#bf616a",
  border: "#4c566a",
  user: "#b48ead",
  tool: "#81a1c1",
  reasoning: "#7f8ba1",
};

/** Warm earthy palette inspired by Gruvbox. */
export const gruvbox: Palette = {
  bg: "#282828",
  panel: "#32302f",
  raised: "#3c3836",
  text: "#ebdbb2",
  muted: "#a89984",
  faint: "#7c6f64",
  accent: "#fe8019",
  accentSoft: "#504945",
  accent2: "#b8bb26",
  success: "#b8bb26",
  warn: "#fabd2f",
  danger: "#fb4934",
  border: "#504945",
  user: "#d3869b",
  tool: "#83a598",
  reasoning: "#928374",
};

/** Neon cyberpunk palette with magenta and lime. */
export const cyberpunk: Palette = {
  bg: "#0a0a12",
  panel: "#12121f",
  raised: "#1a1a2e",
  text: "#eafcff",
  muted: "#9aa5c4",
  faint: "#626b8c",
  accent: "#ff2e88",
  accentSoft: "#4a1436",
  accent2: "#39ff14",
  success: "#39ff14",
  warn: "#fcee0a",
  danger: "#ff003c",
  border: "#2a2a44",
  user: "#00f0ff",
  tool: "#39ff14",
  reasoning: "#7a82a8",
};

/** Minimal monochrome palette for focus. */
export const mono: Palette = {
  bg: "#0a0a0a",
  panel: "#141414",
  raised: "#1e1e1e",
  text: "#f5f5f5",
  muted: "#9e9e9e",
  faint: "#6b6b6b",
  accent: "#e0e0e0",
  accentSoft: "#333333",
  accent2: "#bdbdbd",
  success: "#d0d0d0",
  warn: "#e0e0e0",
  danger: "#9a9a9a",
  border: "#2a2a2a",
  user: "#ffffff",
  tool: "#bdbdbd",
  reasoning: "#7a7a7a",
};

/** Forest palette with calm greens. */
export const forest: Palette = {
  bg: "#0d1512",
  panel: "#132019",
  raised: "#1a2b22",
  text: "#e6f2ea",
  muted: "#8fae9c",
  faint: "#5c7a68",
  accent: "#4ade80",
  accentSoft: "#203b2c",
  accent2: "#2dd4bf",
  success: "#4ade80",
  warn: "#fbbf24",
  danger: "#f87171",
  border: "#243b2e",
  user: "#86efac",
  tool: "#2dd4bf",
  reasoning: "#6f8f7c",
};

/** Ocean palette with deep blues. */
export const ocean: Palette = {
  bg: "#08131f",
  panel: "#0e2033",
  raised: "#153048",
  text: "#e6f4ff",
  muted: "#8fb3cc",
  faint: "#5c8099",
  accent: "#38bdf8",
  accentSoft: "#1c3d57",
  accent2: "#22d3ee",
  success: "#34d399",
  warn: "#fbbf24",
  danger: "#f87171",
  border: "#1e3a52",
  user: "#7dd3fc",
  tool: "#22d3ee",
  reasoning: "#6d8aa3",
};

/** Ember palette with warm oranges and reds. */
export const ember: Palette = {
  bg: "#150d0a",
  panel: "#20140f",
  raised: "#2c1b14",
  text: "#fdf0e6",
  muted: "#c2a08e",
  faint: "#8c6a58",
  accent: "#fb923c",
  accentSoft: "#4a2a1a",
  accent2: "#facc15",
  success: "#a3e635",
  warn: "#fbbf24",
  danger: "#ef4444",
  border: "#3d2618",
  user: "#fdba74",
  tool: "#facc15",
  reasoning: "#9a7966",
};

/** All built-in CLI palettes keyed by theme name. */
export const THEMES: Record<string, Palette> = {
  midnight,
  daylight,
  aurora,
  dracula,
  nord,
  gruvbox,
  cyberpunk,
  mono,
  forest,
  ocean,
  ember,
};

export const THEME_NAMES = Object.keys(THEMES);

export function palette(theme?: string): Palette {
  if (!theme) return midnight;
  if (theme === "system") return midnight;
  return THEMES[theme.toLowerCase()] ?? midnight;
}

export const noColor = Boolean(process.env.NO_COLOR) || process.env.TERM === "dumb";

export function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((char) => char + char).join("") : value;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

export function mix(a: string, b: string, amount: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const channel = (x: number, y: number) => Math.round(x + (y - x) * amount).toString(16).padStart(2, "0");
  return `#${channel(r1, r2)}${channel(g1, g2)}${channel(b1, b2)}`;
}
