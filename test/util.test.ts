import assert from "node:assert/strict";
import test from "node:test";
import {
  ID_PREFIX,
  applyUnifiedPatch,
  diffHunks,
  diffStats,
  displayWidth,
  estimateTokens,
  formatBytes,
  formatDuration,
  formatPatch,
  isInside,
  kebab,
  matchesGlob,
  newID,
  padEndVisible,
  renderDiff,
  slugifyProject,
  stripAnsi,
  truncate,
  truncateMiddle,
  wrapText,
} from "@yourcode/core";

test("newID produces prefixed, unique identifiers", () => {
  const ids = new Set(Array.from({ length: 500 }, () => newID(ID_PREFIX.session)));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.match(id, /^ses_[0-9a-z]{14}$/);
});

test("string helpers handle the awkward cases", () => {
  assert.equal(truncate("hello world", 8), "hello w…");
  assert.equal(truncate("short", 10), "short");
  assert.equal(truncateMiddle("abcdefghijklmnop", 9), "abcd…mnop");
  assert.equal(kebab("My Cool Thing"), "my-cool-thing");
  assert.equal(stripAnsi("\u001b[31mred\u001b[0m"), "red");
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatDuration(1500), "1.5s");
  assert.equal(formatDuration(65_000), "1m 5s");
  assert.ok(estimateTokens("one two three four") >= 4);
});

test("displayWidth counts wide glyphs and padEndVisible aligns them", () => {
  assert.equal(displayWidth("abc"), 3);
  assert.equal(displayWidth("日本語"), 6);
  assert.equal(displayWidth(stripAnsi("\u001b[32mgreen\u001b[0m")), 5);
  assert.equal(displayWidth(padEndVisible("日本", 6)), 6);
});

test("wrapText respects the requested width", () => {
  const lines = wrapText("the quick brown fox jumps over the lazy dog", 12);
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(displayWidth(line) <= 12, `"${line}" is too wide`);
  assert.equal(lines.join("").replace(/\s+/g, " "), "the quick brown fox jumps over the lazy dog");
});

test("matchesGlob understands **, *, ? and brace-free suffixes", () => {
  assert.equal(matchesGlob("src/index.ts", "src/*.ts"), true);
  assert.equal(matchesGlob("src/deep/index.ts", "src/*.ts"), false);
  assert.equal(matchesGlob("src/deep/index.ts", "src/**/*.ts"), true);
  assert.equal(matchesGlob("a/b/c/d.ts", "**/*.ts"), true);
  assert.equal(matchesGlob("README.md", "*.md"), true);
  assert.equal(matchesGlob("README.md", "*.ts"), false);
  assert.equal(matchesGlob(".env", ".env*"), true);
  assert.equal(matchesGlob("src/app.ts", "src/app.ts"), true);
});

test("diffStats counts additions and deletions", () => {
  const before = "a\nb\nc\n";
  const after = "a\nB\nc\nd\n";
  const stats = diffStats(before, after);
  assert.equal(stats.added, 2);
  assert.equal(stats.removed, 1);
  assert.ok(diffHunks(before, after).length >= 1);
  assert.match(renderDiff(before, after, "file.txt"), /\+B/);
});

test("formatPatch + applyUnifiedPatch round-trips an edit", () => {
  const before = "line one\nline two\nline three\n";
  const after = "line one\nline TWO changed\nline three\nline four\n";
  const patch = formatPatch("notes.txt", before, after);
  const applied = applyUnifiedPatch(before, patch);
  assert.equal(applied, after);
});

test("path helpers stay inside the project", () => {
  assert.equal(isInside("/work/project", "/work/project/src/a.ts"), true);
  assert.equal(isInside("/work/project", "/work/project"), true);
  assert.equal(isInside("/work/project", "/work/project-evil/a.ts"), false);
  assert.equal(isInside("/work/project", "/etc/passwd"), false);
});

test("slugifyProject is stable and filesystem safe", () => {
  const a = slugifyProject("/Users/Ada/My Project");
  const b = slugifyProject("/Users/Ada/My Project");
  assert.equal(a, b);
  assert.match(a, /^My-Project-[0-9a-f]{8}$/);
  assert.notEqual(a, slugifyProject("/Users/Ada/Other Project"));
});
