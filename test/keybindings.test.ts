import assert from "node:assert/strict";
import test from "node:test";
import {
  COMMAND_LABELS,
  DEFAULT_KEYBINDINGS,
  formatChord,
  matchesEvent,
  parseChord,
} from "../apps/desktop/src/lib/keybindings.ts";

/** Minimal stand-in for KeyboardEvent — only the fields matchesEvent reads. */
function keyEvent(key: string, opts: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}): KeyboardEvent {
  return {
    key,
    metaKey: Boolean(opts.meta),
    ctrlKey: Boolean(opts.ctrl),
    altKey: Boolean(opts.alt),
    shiftKey: Boolean(opts.shift),
  } as KeyboardEvent;
}

test("parseChord understands modifiers, aliases and function keys", () => {
  assert.deepEqual(parseChord("Mod+K"), { mod: true, alt: false, shift: false, key: "k" });
  assert.deepEqual(parseChord("Ctrl+Alt+Shift+Delete"), { mod: true, alt: true, shift: true, key: "Delete" });
  assert.deepEqual(parseChord("Cmd+,"), { mod: true, alt: false, shift: false, key: "," });
  assert.deepEqual(parseChord("F1"), { mod: false, alt: false, shift: false, key: "F1" });
  assert.equal(parseChord(""), undefined);
  assert.equal(parseChord("Bogus+K"), undefined);
});

test("formatChord round-trips a parsed chord", () => {
  assert.equal(formatChord(parseChord("Mod+Shift+K")!), "Mod+Shift+K");
  assert.equal(formatChord(parseChord("Alt+F1")!), "Alt+F1");
});

test("matchesEvent respects modifiers and case", () => {
  const chord = parseChord("Mod+K")!;
  assert.equal(matchesEvent(chord, keyEvent("k", { ctrl: true })), true);
  assert.equal(matchesEvent(chord, keyEvent("K", { meta: true })), true);
  assert.equal(matchesEvent(chord, keyEvent("k")), false);
  assert.equal(matchesEvent(chord, keyEvent("j", { ctrl: true })), false);
  assert.equal(matchesEvent(chord, keyEvent("k", { ctrl: true, shift: true })), false);

  const plain = parseChord("F1")!;
  assert.equal(matchesEvent(plain, keyEvent("F1")), true);
  assert.equal(matchesEvent(plain, keyEvent("F1", { ctrl: true })), false);
});

test("every default binding is valid and has a label", () => {
  for (const [id, chord] of Object.entries(DEFAULT_KEYBINDINGS)) {
    assert.ok(parseChord(chord), `${id}: "${chord}" parses`);
    assert.ok(COMMAND_LABELS[id as keyof typeof COMMAND_LABELS], `${id} has a label`);
  }
});
