---
name: analysis-toolkit
description: Deterministic read-only analysis of JSON, CSV, regular expressions, diffs, arithmetic, hashes, timestamps, and symbol definitions, using the built-in calc/json/csv/regex/diff/hash/datetime/code tools. Use when a task needs an exact parsed or computed answer instead of an eyeballed one, when verifying a claim about data or a diff, or before committing a regex, a formula, or a change to a data file.
metadata:
  origin: ECC
  surface: native-tools
---

# Analysis Toolkit

YourCode already ships every command in this toolkit as a native tool. This
skill is the playbook for *when* to reach for them and *how* to call them
correctly.

Use these tools instead of hand-rolling `grep`, `awk`, or one-off `node -e`
snippets when the task is really "read this file precisely" or "compare these
two things exactly". A scripted answer is checkable; an eyeballed one is a
guess.

All of these tools are read-only and `plan`-safe: they never write files, run
project code, or reach the network.

## When to Activate

- The user asks to "count", "sum", "compare", "validate", or "confirm" data in a
  JSON, CSV, or log file, and the exact answer matters.
- A regex needs testing before being committed to a script or a config file.
- Two files need a diff, and a verbal summary would lose the detail.
- A calculation is needed where mental arithmetic is unreliable.
- You need to find where a symbol is defined or referenced without a language
  server configured.
- A timestamp needs parsing or comparison against another timestamp.
- Content needs a digest to prove it is unchanged between two points in time.

Do not activate for full language-aware refactoring, type-checking, or build
diagnostics. Those need a real toolchain, not heuristics.

## The Tools

### `calc` — the calculator never evaluates

`calc` parses the expression itself. There is no `eval` and no `Function`
constructor: an unknown identifier is an error, not a lookup.

```json
{ "tool": "calc", "input": { "expression": "sqrt(16) + abs(-3)" } }
```

Supported operators are `+ - * / % ^` with parentheses and unary minus.
Supported constants are `pi`, `e`, and `tau`. Supported functions are `abs`,
`acos`, `asin`, `atan`, `cbrt`, `ceil`, `cos`, `exp`, `floor`, `hypot`, `log`,
`log2`, `log10`, `max`, `min`, `pow`, `round`, `sign`, `sin`, `sqrt`, `tan`,
and `trunc`. Division by zero is an error rather than `Infinity`.

### `json` — dotted paths, not guesses

`json` reads a document and a dotted path. Numeric segments index arrays.

```json
{ "tool": "json", "input": { "path": "package.json", "action": "get", "query": "packages.0.name" } }
{ "tool": "json", "input": { "path": "package.json", "action": "keys" } }
{ "tool": "json", "input": { "path": "package.json", "action": "type", "query": "scripts" } }
```

Actions are `pretty` (default), `get`, `keys`, `type`, and `length`. Pass
`json` instead of `path` for inline text. A path that does not resolve is an
error that names the missing segment, so a typo is visible immediately instead
of silently yielding `undefined`.

### `csv` — parsing that handles real files

`csv` parses quoted fields, doubled quotes, embedded newlines, and CRLF
endings. It does not break on a comma inside a quoted field.

```json
{ "tool": "csv", "input": { "path": "data.csv", "action": "headers" } }
{ "tool": "csv", "input": { "path": "data.csv", "action": "count" } }
{ "tool": "csv", "input": { "path": "data.csv", "action": "column", "column": "email" } }
{ "tool": "csv", "input": { "path": "data.csv", "action": "filter", "column": "role", "contains": "admin" } }
```

Actions are `headers`, `rows`, `count`, `column`, and `filter`. Filtering
without `column` searches every field. Use `delimiter` for `;` or tab-separated
layouts, and `limit` to bound the rows returned.

### `regex` — tested before it is shipped

`regex` reports every match with its index, capture groups, and named groups.
Add `flags: "g"` for all matches instead of the first.

```json
{ "tool": "regex", "input": { "pattern": "(?<user>\\w+)@(?<host>\\w+)", "text": "a@b and c@d", "flags": "g" } }
```

An invalid pattern is reported as an error, not as a silent zero-match.

### `diff` — detail preserved

`diff` produces a real unified diff with line-level context and reports the
added, removed, and hunk counts. Identical input reports `(identical)`.

```json
{ "tool": "diff", "input": { "leftFile": "before.txt", "rightFile": "after.txt" } }
```

Use `leftText`/`rightText` for inline content and `label` to name the file in
the diff header.

### `hash` and `datetime` — checkable facts

`hash` computes `sha256`, `sha384`, `sha512`, `sha1`, or `md5` of a literal,
generates UUIDs, and does base64 encode/decode. Pass `path` to digest a file
instead of `text` to digest a literal. `datetime` parses an ISO timestamp,
formats it in a timezone, adds a duration, or diffs two timestamps.

```json
{ "tool": "hash", "input": { "action": "sha256", "path": "package.json" } }
{ "tool": "datetime", "input": { "action": "diff", "date": "2024-01-01T00:00:00Z", "other": "2024-01-02T00:00:00Z" } }
```

### `code` — symbol lookup without a language server

`code` finds declarations and references across common C-family and scripting
languages, and runs lightweight diagnostics.

```json
{ "tool": "code", "input": { "action": "definition", "symbol": "resolveConfig" } }
{ "tool": "code", "input": { "action": "references", "symbol": "resolveConfig" } }
{ "tool": "code", "input": { "action": "diagnostics", "path": "src/index.ts" } }
```

Diagnostics reports unbalanced delimiters, lines over 200 characters, and
`TODO`/`FIXME`/`HACK` markers. It is string-aware, so a brace inside a string
or a comment does not produce a false positive.

## Anti-Patterns

**Evaluating arithmetic with `node -e` or a shell expansion.** That reaches
the runtime and gives different answers for the same input. Use `calc`.

```
# Anti-pattern: unreviewed evaluation
node -e "console.log(require('child_process').execSync('id'))"

# Correct: closed expression grammar
{ "tool": "calc", "input": { "expression": "2 ^ 3" } }
```

**Counting rows with `wc -l`.** A quoted field containing a newline inflates
the count and a missing trailing newline deflates it. Use `csv` with
`action: "count"`.

**Proving a regex works by running it once against production data.** One
match proves nothing. Test it with `flags: "g"` and inspect the groups.

**Grepping for a definition.** A grep hits the call site, the import, and the
comment. Use `code` with `action: "definition"` to get the declaration line.

**Treating `code --action diagnostics` output as proof a file compiles.** It
checks delimiters and markers only. It does not type-check, resolve imports,
or run the code.

**Reading secret values to "check" them.** Use the `env` tool, which masks
values. Never print tokens or keys.

**Running these tools on a path the user did not scope.** They are read-only,
but they still read whatever path you point them at. Confirm the path before
reading files outside the working tree.

## Best Practices

- Use the tool's `metadata` in the result when the output feeds another step.
  It carries the parsed values, not just the rendered text.
- Run `code` with `action: "diagnostics"` on a file before editing it, so an
  unbalanced brace that was already there is not mistaken for a change you
  introduced.
- Hash a file at the start and end of a task to prove you did not change it.
- Quote expressions and patterns so the shell does not expand `$`, `*`, or
  backticks before the tool sees them.
