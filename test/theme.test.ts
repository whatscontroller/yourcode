import assert from "node:assert/strict";
import test from "node:test";
import { THEMES, THEME_NAMES, palette, midnight, daylight, hexToRgb, mix } from "../packages/cli/src/theme.ts";

const REQUIRED_KEYS = [
  "bg", "panel", "raised", "text", "muted", "faint", "accent", "accentSoft",
  "accent2", "success", "warn", "danger", "border", "user", "tool", "reasoning",
] as const;

test("theme registry exposes a rich set of styles", () => {
  assert.ok(THEME_NAMES.length >= 10, "at least ten themes available");
  for (const name of ["midnight", "daylight", "aurora", "dracula", "nord", "gruvbox", "cyberpunk", "mono", "forest", "ocean", "ember"]) {
    assert.ok(THEMES[name], `${name} is registered`);
  }
});

test("every palette defines all required color slots as valid hex", () => {
  for (const [name, p] of Object.entries(THEMES)) {
    for (const key of REQUIRED_KEYS) {
      const value = (p as unknown as Record<string, string>)[key]!;
      assert.match(value, /^#[0-9a-fA-F]{6}$/, `${name}.${key} is hex`);
    }
  }
});

test("palette() resolves names case-insensitively and falls back safely", () => {
  assert.equal(palette(), midnight);
  assert.equal(palette("system"), midnight);
  assert.equal(palette("DAYLIGHT"), daylight);
  assert.equal(palette("dracula"), THEMES.dracula);
  assert.equal(palette("does-not-exist"), midnight, "unknown themes fall back to midnight");
});

test("hex helpers parse short and long forms and mix colors", () => {
  assert.deepEqual(hexToRgb("#fff"), [255, 255, 255]);
  assert.deepEqual(hexToRgb("#0b0d12"), [11, 13, 18]);
  assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
});
