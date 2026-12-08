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

export function palette(theme?: string): Palette {
  return theme === "daylight" ? daylight : midnight;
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
