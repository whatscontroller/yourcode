export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface DiffStats {
  added: number;
  removed: number;
  hunks: number;
}

type Op = { kind: "=" | "-" | "+"; line: string };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Classic LCS over the changed region only; large rewrites fall back to block replace. */
function opsFor(a: string[], b: string[]): Op[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const head: Op[] = a.slice(0, prefix).map((line) => ({ kind: "=", line }) as Op);
  const tail: Op[] = a.slice(a.length - suffix).map((line) => ({ kind: "=", line }) as Op);

  if (!midA.length) return [...head, ...midB.map((line) => ({ kind: "+", line }) as Op), ...tail];
  if (!midB.length) return [...head, ...midA.map((line) => ({ kind: "-", line }) as Op), ...tail];

  const LIMIT = 1500;
  if (midA.length > LIMIT || midB.length > LIMIT) {
    return [
      ...head,
      ...midA.map((line) => ({ kind: "-", line }) as Op),
      ...midB.map((line) => ({ kind: "+", line }) as Op),
      ...tail,
    ];
  }

  const n = midA.length;
  const m = midB.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        midA[i] === midB[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const mid: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      mid.push({ kind: "=", line: midA[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      mid.push({ kind: "-", line: midA[i] });
      i++;
    } else {
      mid.push({ kind: "+", line: midB[j] });
      j++;
    }
  }
  while (i < n) mid.push({ kind: "-", line: midA[i++] });
  while (j < m) mid.push({ kind: "+", line: midB[j++] });
  return [...head, ...mid, ...tail];
}

export function diffHunks(before: string, after: string, context = 3): DiffHunk[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = opsFor(a, b);
  const hunks: DiffHunk[] = [];
  let oldLine = 1;
  let newLine = 1;
  let index = 0;

  while (index < ops.length) {
    if (ops[index].kind === "=") {
      oldLine++;
      newLine++;
      index++;
      continue;
    }
    let start = index;
    let lead = 0;
    while (start > 0 && ops[start - 1].kind === "=" && lead < context) {
      start--;
      lead++;
    }
    let end = index;
    let trail = 0;
    while (end < ops.length) {
      if (ops[end].kind === "=") {
        trail++;
        if (trail > context * 2) break;
      } else {
        trail = 0;
      }
      end++;
    }
    let cut = end;
    if (trail > context) cut = end - (trail - context);
    const slice = ops.slice(start, cut);
    const oldStart = oldLine - lead;
    const newStart = newLine - lead;
    const oldCount = slice.filter((op) => op.kind !== "+").length;
    const newCount = slice.filter((op) => op.kind !== "-").length;
    hunks.push({
      oldStart: oldCount === 0 ? oldStart - 1 : oldStart,
      oldLines: oldCount,
      newStart: newCount === 0 ? newStart - 1 : newStart,
      newLines: newCount,
      lines: slice.map((op) => (op.kind === "=" ? ` ${op.line}` : `${op.kind}${op.line}`)),
    });
    for (const op of slice) {
      if (op.kind !== "+") oldLine++;
      if (op.kind !== "-") newLine++;
    }
    index = cut;
  }
  return hunks;
}

export function diffStats(before: string, after: string): DiffStats {
  const hunks = diffHunks(before, after, 3);
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  }
  return { added, removed, hunks: hunks.length };
}

export function formatPatch(filename: string, before: string, after: string, context = 3): string {
  const hunks = diffHunks(before, after, context);
  if (!hunks.length) return "";
  const out = [`--- a/${filename}`, `+++ b/${filename}`];
  for (const hunk of hunks) {
    out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    out.push(...hunk.lines);
  }
  return out.join("\n") + "\n";
}

/** Renders a compact, colourless diff for tool output. */
export function renderDiff(before: string, after: string, filename = "file"): string {
  const patch = formatPatch(filename, before, after);
  if (!patch) return "No changes";
  const stats = diffStats(before, after);
  return `${patch}\n${stats.added} added, ${stats.removed} removed`;
}

/** Applies a unified diff with tolerant offsets. Throws when a hunk cannot be placed. */
export function applyUnifiedPatch(source: string, patch: string): string {
  const lines = source.split("\n");
  const patchLines = patch.split("\n");
  const hunks: { oldStart: number; oldLines: number; newStart: number; lines: string[] }[] = [];
  for (let i = 0; i < patchLines.length; i++) {
    const header = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(patchLines[i]);
    if (!header) continue;
    const body: string[] = [];
    let j = i + 1;
    while (j < patchLines.length && !patchLines[j].startsWith("@@")) {
      const line = patchLines[j];
      if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff ")) {
        j++;
        continue;
      }
      if (line === "" && j === patchLines.length - 1) break;
      body.push(line);
      j++;
    }
    hunks.push({
      oldStart: Number(header[1]),
      oldLines: Number(header[2] ?? 1),
      newStart: Number(header[3]),
      lines: body,
    });
    i = j - 1;
  }
  if (!hunks.length) throw new Error("No valid hunks found in patch");

  const output: string[] = [];
  let cursor = 0; // 0-based index into lines
  for (const hunk of hunks) {
    const expected = Math.max(0, hunk.oldStart - 1);
    const context = hunk.lines.filter((l) => l.startsWith(" ")).map((l) => l.slice(1));
    let target = -1;
    for (let delta = 0; delta <= lines.length; delta++) {
      for (const candidate of delta === 0 ? [expected] : [expected - delta, expected + delta]) {
        if (candidate < cursor || candidate > lines.length) continue;
        let ok = true;
        for (let k = 0; k < context.length; k++) {
          if (lines[candidate + k] !== context[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          target = candidate;
          break;
        }
      }
      if (target >= 0) break;
    }
    if (target < 0) target = expected;
    if (target < cursor) throw new Error(`Patch hunks overlap at line ${hunk.oldStart}`);
    while (cursor < target) output.push(lines[cursor++]);
    for (const line of hunk.lines) {
      const marker = line[0];
      const text = line.slice(1);
      if (marker === "+") output.push(text);
      else if (marker === "-") cursor++;
      else if (marker === " ") {
        output.push(lines[cursor] ?? text);
        cursor++;
      } else if (marker === "\\") {
        // "\ No newline at end of file" — ignore
      } else {
        // tolerate missing leading marker
        output.push(line);
        cursor++;
      }
    }
  }
  while (cursor < lines.length) output.push(lines[cursor++]);
  return output.join("\n");
}
