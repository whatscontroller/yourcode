# YourCode

**The open-source, model-agnostic coding agent.** A polished terminal UI, a local API, and a desktop workspace where every agent is a contact in your roster.

YourCode reads your repository, writes code, runs commands, and asks before it does anything dangerous. It works with OpenAI, Anthropic, Google, Ollama, any OpenAI-compatible endpoint, or the Claude Code / Codex CLIs already on your machine. Everything stays local unless you configure a cloud model.

![The desktop workspace: a bot thread with tool cards and an inline approval request](docs/chat.png)

## Why another coding agent?

- **Terminal-first, not terminal-only.** The same engine powers the TUI (`yourcode`), a headless runner (`yourcode run`), a local HTTP/SSE server (`yourcode serve`), and an Electron desktop app.
- **Model-agnostic by design.** Providers are plugins behind one interface. Switch models per session, per agent, or per bot.
- **Approvals you can actually read.** Every risky action becomes a card with the exact command, the diff, and three choices: allow once, always allow this exact signature, or deny.
- **Modes that mean something.** `build` edits freely. `plan` is read-only at the tool level, not by prompt convention. `review` and subagents round it out.
- **More than a file editor.** Web search, URL fetching, a scriptable headless browser (click, type, JS, screenshots), persistent memory, parallel subagent fan-out, computer control, connectors and MCP tools.
- **Local-first storage.** Sessions, snapshots, credentials, and bot history live in `~/.yourcode` as plain JSON.

## Quick start

```bash
git clone https://github.com/yourcode-dev/yourcode.git
cd yourcode
npm install          # also builds — the root prepare script runs the build

# try it with the offline mock model — no API key needed
node packages/cli/bin/yourcode.js --print --mock "hello"

# or point it at a real provider
node packages/cli/bin/yourcode.js auth login anthropic
node packages/cli/bin/yourcode.js
```

If something looks off, `yourcode doctor` checks the things that actually break an install — Node version, the build output, whether any provider can answer, git, the state directory and skills — and prints the command that fixes each one:

```
yourcode doctor            # ✓/!/✗ per check, with a fix line
yourcode doctor --json     # same checks, machine readable
```

Requirements: Node.js 20.11+ (22 recommended, the test suite uses the native TypeScript transform).

The mock model understands three directives, which makes demos and tests deterministic:

```
PLAN: add a health endpoint          → returns a structured plan
TOOL:{"name":"write","input":{...}}  → emits real tool calls through the permission engine
anything else                        → explains the pipeline
```

## The terminal UI

```
yourcode                      start the TUI in the current project
yourcode "fix the failing test"   start with a prompt
yourcode run "…"              non-interactive, CI friendly (--json, --yes)
yourcode serve --port 4096    local API + desktop UI server
yourcode desktop              launch the desktop app against this project
```

Keys: `enter` send · `shift+enter` newline · `/` commands · `ctrl+p` command palette · `ctrl+o` expand tool output · `ctrl+r` show reasoning · `esc` stop · `ctrl+c` quit.

Slash commands: `/model`, `/agent` (or `/mode`), `/sessions`, `/bots`, `/new`, `/compact`, `/undo`, `/tools`, `/cost`, `/init`, `/help`.

Inspect the installation without starting a session:

```
yourcode models        # every model, with context window and price
yourcode providers     # which providers have credentials
yourcode agents        # agents, modes and per-agent tool switches
yourcode tools         # tool catalogue with JSON Schema
yourcode skills        # available skills and where their SKILL.md lives
yourcode doctor        # preflight checks with the fix for each problem
yourcode sessions      # recent sessions for this project
yourcode bots          # the bot roster
yourcode mcp           # MCP server status
```

## Agents and modes

| Agent | Mode | Can edit | Behaviour |
| --- | --- | --- | --- |
| `build` | primary | yes | Default. Reads, writes, runs commands, verifies with tests. |
| `plan` | primary | no | Read-only architect. Edits are denied by the engine, not by the prompt. |
| `review` | primary | no | Reviewer: correctness, races, missing tests, naming. |
| `debug` | primary | yes | Root-cause debugger: reproduce, hypothesise, isolate, fix, add regression test. |
| `docs` | primary | yes | Documentation writer that verifies every claim against the code. |
| `test` | primary | yes | Test engineer: deterministic tests, coverage gaps, edge cases. |
| `refactor` | primary | yes | Behaviour-preserving refactorer backed by tests. |
| `general` | subagent | yes | Multi-step research and edits, spawned by `task`. |
| `explore` | subagent | no | Fast read-only search; returns paths and line references. |

Custom agents are Markdown files with frontmatter, loaded from `.yourcode/agent/*.md` (project) and `~/.yourcode/agent/*.md` (global):

```markdown
---
description: Audits dependency upgrades
model: anthropic/claude-sonnet-4-5
steps: 20
tools:
  write: false
  bash: false
---
You audit dependency bumps. Report breaking changes and required code edits.
```

## Providers

| Provider | Id | Auth | Notes |
| --- | --- | --- | --- |
| Anthropic | `anthropic` | `ANTHROPIC_API_KEY` or `yourcode auth login anthropic` | Native Messages API, streaming tool calls, prompt caching. |
| OpenAI | `openai` | `OPENAI_API_KEY` | Responses/Chat Completions with tool streaming. |
| Google | `google` | `GEMINI_API_KEY` | Gemini generateContent streaming. |
| Ollama | `ollama` | none | Local models at `http://127.0.0.1:11434`, models enumerated at runtime. |
| OpenRouter | `openrouter` | `OPENROUTER_API_KEY` or `yourcode auth login openrouter` | One key for many models; free tier included, e.g. `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`. |
| OpenAI-compatible | `openai-compatible` | optional | vLLM, LM Studio, Groq, Together, llama.cpp server. |
| Claude Code CLI | `claude-cli` | existing `claude` login | Drives the local binary, no API key needed. |
| Codex CLI | `codex-cli` | existing `codex` login | Drives the local binary. |
| Mock | `mock` | none | Deterministic offline model for demos and tests. |

Model ids are always `provider/model`, for example `anthropic/claude-sonnet-4-5`, `openai/gpt-5.1`, `google/gemini-2.5-pro`, `ollama/qwen2.5-coder:14b`, `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`.

Credentials are stored in `~/.yourcode/auth.json` with `0600` permissions, or read from the environment. See [docs/providers.md](docs/providers.md) for base URLs, local models, and CLI engine details.

## Tools

YourCode exposes **26 built-in tools** to agents (`yourcode tools` lists them). Alongside file editing, search, shell, web and browser tools, there is a suite of fast, read-only analysis tools:

| Tool | Purpose |
| --- | --- |
| `git` | Read-only git inspection (status, log, diff, blame…); write subcommands are blocked. |
| `calc` | Safe arithmetic evaluator — no `eval`, supports functions and constants. |
| `json` | Parse JSON from text or files; read dotted paths, keys, types and lengths. |
| `datetime` | Parse, format, add/subtract and diff ISO dates. |
| `hash` | SHA/MD5 digests, UUIDs and base64 encode/decode. |
| `env` | Inspect environment variables with secret values masked automatically. |
| `diff` | Unified diff of two texts or files, with added/removed line counts. |
| `csv` | Parse CSV from text or files; count rows, select columns and filter. |
| `regex` | Test a regex with global matching, capture groups and named captures. |
| `code` | LSP-style code intelligence: go-to-definition, references and static diagnostics — no LSP server needed. |

All six are plan-safe, so they work in `plan` mode and for read-only subagents.

## Skills

A skill is a folder containing a `SKILL.md` file with YAML frontmatter — a `name`, a one-line `description`, and the body holding the actual instructions. Skills add procedural knowledge to the agent: the tools above say *what* can be done, a skill says *when* and *how*.

Only the name and description reach the prompt. The agent reads the body on demand, so a large library of skills costs nothing until a skill actually applies.

```bash
yourcode skills                   # list skills, their scope and their SKILL.md path
yourcode skills --json            # machine-readable output
```

Skills are discovered from three scopes, later ones winning on an id collision:

| Scope | Location |
| --- | --- |
| `bundled` | Ships with the package — currently `analysis-toolkit`. |
| `global` | `~/.yourcode/skills/<name>/SKILL.md` — yours, available everywhere. |
| `project` | `<project>/.yourcode/skills/<name>/SKILL.md` — scoped to one repository. |

To write one, create the folder, add a `SKILL.md`, and restart the session:

```markdown
---
name: release-checklist
description: Steps to verify a release before tagging. Use when the user asks to prepare or cut a release.
---

# Release checklist

1. Confirm the working tree is clean…
```

## Themes

The CLI ships **11 color themes**: `midnight`, `daylight`, `aurora`, `dracula`, `nord`, `gruvbox`, `cyberpunk`, `mono`, `forest`, `ocean`, `ember`.

```bash
yourcode themes                    # list themes with swatches
yourcode --theme dracula           # use one for this run
YOURCODE_THEME=nord yourcode       # or via environment
```

The desktop app offers the same palettes in **Settings → Appearance**, and the command palette's "Next theme" action cycles through them.

## Sessions: export and import

Sessions are portable. Export the full message history as a versioned JSON envelope, then import it on another machine or project:

```bash
yourcode session export ses_abc123 backup.json
yourcode session import backup.json          # assigns a fresh session id
yourcode session import backup.json --keep-id
```

Share a conversation as a self-contained, checksum-verified link:

```bash
yourcode session share ses_abc123     # prints a yourcode://share/... link + browser URL
yourcode session import-link "yourcode://share/..."   # import someone else's session
```

## Desktop app

![The computer panel: screen, input and browser actions for the local machine](docs/computer-panel.png)

```bash
npm run build:desktop     # build the renderer
npm run dev:desktop       # vite dev server
npm run package:desktop   # bundles server + renderer → dmg / nsis / AppImage / deb
                          # output: apps/desktop/release/<platform>/
```

The desktop app is a roster of bots, not a single chat window:

- **Each bot** has a name, handle, emoji, colour, personality prompt, model, agent mode, and its own thread history.
- **Threads** are sessions under the hood, so the CLI and the desktop see the same transcripts.
- **Approval cards** appear inline for commands, file edits (with a diff), questions, and connector writes. `⌘↵` allows once, `esc` denies, and "always allow" is scoped to that exact call signature.
- **Computer panel** drives this machine: screenshots, open URL, run a command, type text, paste, browser automation. macOS asks for Screen Recording and Accessibility once.
- **Connectors**: GitHub, Slack, Notion, Linear and Gmail, with read/write annotated per action so writes always need approval.
- **Local server** runs in the background on `127.0.0.1` with a per-launch bearer token injected into the renderer.

Details and packaging notes: [docs/desktop.md](docs/desktop.md).

## Configuration

YourCode merges four layers, later wins:

1. built-in defaults (`packages/core/src/config/defaults.ts`)
2. global config — `~/.yourcode/config.json`
3. project config — `yourcode.json`, `yourcode.jsonc`, or `.yourcode/config.json`
4. per-run flags (`--model`, `--agent`) and API patches

```jsonc
{
  "$schema": "https://yourcode.dev/schema/config.json",
  "model": "anthropic/claude-sonnet-4-5",
  "smallModel": "anthropic/claude-haiku-4-5",
  "agent": "build",
  "theme": "midnight",
  "permissions": {
    "default": "ask",
    "rules": [
      { "permission": "bash", "pattern": "npm test*", "action": "allow" },
      { "permission": "bash", "pattern": "git push*", "action": "ask" },
      { "permission": "write", "pattern": "docs/**", "action": "allow" }
    ],
    "protectedPaths": [".git/", ".env", ".env.*", "**/*.pem"],
    "deniedCommands": ["rm -rf /", "mkfs", "shutdown"]
  },
  "providers": {
    "ollama": { "enabled": true, "baseURL": "http://127.0.0.1:11434" },
    "openai-compatible": { "enabled": true, "baseURL": "http://127.0.0.1:1234/v1" }
  },
  "server": { "port": 4096, "hostname": "127.0.0.1" }
}
```

`AGENTS.md` (or `YOURCODE.md`, or `CLAUDE.md`) in the project root is injected into every system prompt — the same convention Claude Code and Codex use.

## How it fits together

```
packages/protocol   shared types, ids, events (no runtime deps)
packages/core       agent loop, providers, tools, permissions, storage, MCP, connectors
packages/server     HTTP + SSE API, static UI hosting, bearer-token auth
packages/cli        TUI, print mode, subcommands
apps/desktop        Electron shell + React renderer (bot roster workspace)
```

The agent loop is provider-agnostic: stream → collect text, reasoning and tool calls → gate each call through the permission engine → execute → feed results back → repeat until `finish` or `maxSteps`. Every part is persisted and broadcast over SSE as it changes.

Full walkthrough: [docs/architecture.md](docs/architecture.md). API surface: [docs/api.md](docs/api.md). Threat model: [docs/security.md](docs/security.md).

## Development

```bash
npm run build          # tsc project references
npm run typecheck      # packages + desktop renderer
npm test               # 62 unit/integration tests (builds first)
npm run test:e2e       # real CLI + server + desktop bundle smoke test
npm run verify         # typecheck + tests + e2e
```

Tests run against isolated temp projects and a temp `YOURCODE_HOME`, so they never touch your real sessions. The suite covers config merging, the permission engine, the agent loop (including approval, denial, abort and revert), storage, and every HTTP route.

Screenshots and manual demos:

```bash
node --experimental-transform-types scripts/demo.ts --port 4303
```

This seeds a throwaway project under `/tmp/yourcode-demo`, starts the server, runs a real tool-using turn, and leaves a command waiting for approval.

## Security

- Local server binds `127.0.0.1` and requires a bearer token (health is public for supervisors).
- Writes to `.git/`, `.env*`, keys and `~/.ssh` are denied regardless of rules.
- Catastrophic commands (`rm -rf /`, `mkfs`, fork bombs, shutdown) are denied before execution.
- Subagents can never ask for approval, so they cannot escalate on their own.
- Snapshots of touched files are captured before edits, so `/undo` and revert are real.
- No telemetry. Cloud calls only happen for the provider you configured.

Read [docs/security.md](docs/security.md) before granting `--yes` in CI.

## License

MIT — see [LICENSE](LICENSE).
