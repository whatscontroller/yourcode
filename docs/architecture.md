# Architecture

YourCode is a small set of packages with one direction of dependency:

```
protocol  ←  core  ←  server  ←  cli
                  ↖  desktop (renderer talks HTTP/SSE to server)
```

`protocol` has no runtime dependencies. `core` never imports `server` or `cli`. The desktop renderer never imports `core` — it speaks the HTTP API, which keeps the Electron sandbox intact and lets you point the UI at a remote `yourcode serve`.

## Packages

| Package | Responsibility | Entry point |
| --- | --- | --- |
| `@yourcode/protocol` | Domain types, id generation, event union, version | `packages/protocol/src/types.ts` |
| `@yourcode/core` | Agent loop, providers, tools, permissions, storage, snapshots, MCP, connectors, computer control | `packages/core/src/app.ts` |
| `@yourcode/server` | HTTP router, SSE stream, token auth, static UI hosting | `packages/server/src/index.ts` |
| `@yourcode/cli` | TUI, print mode, subcommands | `packages/cli/src/index.ts` |
| `@yourcode/desktop` | Electron main/preload + React renderer | `apps/desktop/electron/main.ts` |

## The App object

`App` is the composition root and the only thing the CLI, server and desktop need:

```ts
const app = await App.create({ directory: "/path/to/project" });
const session = await app.createSession({ agent: "build" });
const { text } = await app.prompt(session.id, { text: "add a health endpoint" });
```

It owns the config, provider registry, tool registry, session store, permission manager, snapshot store, connector manager, MCP manager, and an event bus. `App` implements `AgentHost`, the narrow interface the loop needs, which is what makes the loop testable without a server or a TUI.

## Agent loop

`runPrompt` in `packages/core/src/agent.ts`:

1. **Resolve the model.** Session model → agent model → config model. The registry lazily builds a provider instance from config + credentials.
2. **Build the system prompt.** Agent prompt, `AGENTS.md`, git summary, directory, tool list, permission summary.
3. **Persist the user message** and emit `message.created`.
4. **Stream.** The provider yields text deltas, reasoning deltas, tool calls, usage and a finish reason. Parts are updated in place and emitted as `message.part.updated` (throttled).
5. **Gate tool calls.** For each call the loop computes permission patterns and a kind (`command`, `edit`, `read`, `network`, `app`, `computer`, `task`), evaluates rules, then either executes, denies, or asks.
6. **Execute.** Tools receive a runtime with the project directory, an abort signal, `ask()` for mid-tool questions, `progress()`, and `runSubagent()`.
7. **Feed results back.** Tool results become a `tool` role message, the loop continues until the model stops calling tools or `maxSteps` is hit.
8. **Persist and emit.** Every message and part is written to the session file; `message.completed`, `session.updated` and `session.idle` close the turn.

Subagents get a fresh session with `parentID` set, a restricted tool set, and a hard rule: they cannot ask for approval. If a call would need approval, it is denied.

## Tools

Registered in `packages/core/src/tools/`:

| Tool | Kind | Plan-safe | Notes |
| --- | --- | --- | --- |
| `read` | read | yes | Line-numbered reads, offset/limit, binary guard. |
| `write` | write | no | Creates or replaces a file, captures a snapshot first. |
| `edit` | edit | no | Exact string replacement with a unified diff preview. |
| `patch` | edit | no | Applies a unified diff with tolerant offsets. |
| `ls` | read | yes | Directory listing, respects ignore rules. |
| `grep` | read | yes | Ripgrep-style search with glob filters. |
| `glob` | read | yes | Pattern matching over the working tree. |
| `bash` | command | yes | Shell execution with timeout, abort, output cap. |
| `webfetch` | network | yes | Fetch a URL and convert to text. |
| `websearch` | network | yes | DuckDuckGo search with browser and Wikipedia fallbacks for blocked networks. |
| `browser` | computer | no | Reusable headless Chromium over CDP: navigate, read text/links, click, fill, run JS, screenshot. |
| `memory` | read | no | Durable facts in `<home>/memory/facts.json`, recalled automatically each turn. |
| `todo` | read | yes | Per-session task list, surfaced in the UI. |
| `task` | task | yes | Spawn a subagent, or fan out up to 8 in parallel with the `tasks` array. |
| `connector` | app | no | GitHub / Slack / Notion / Linear / Gmail actions. |
| `computer` | computer | no | Screenshot, click, type, open URL, browser actions. |

MCP servers add tools at runtime with the same `ToolDefinition` shape, so permissions, UI cards and the loop treat them identically.

## Permissions

`evaluate(config, tool, kind, patterns)` walks rules in order and takes the **last** match. Then two hard overrides apply:

- protected paths deny `edit`/`write`/`patch` regardless of rules;
- denied commands deny `bash` regardless of rules.

`ask` mode creates a `PermissionRequest`, emits it, and waits for `allow once`, `always` (same session + tool + patterns) or `reject` with an optional answer. Timeouts reject. Aborting a session rejects everything pending for it.

## Storage

Everything is plain JSON under `~/.yourcode` (override with `YOURCODE_HOME`):

```
~/.yourcode/
├── config.json                 global config
├── auth.json                   provider credentials, chmod 0600
├── agent/*.md                  global custom agents
├── storage/
│   ├── sessions/<project>-<hash>/<sessionID>.json
│   ├── snapshots/<sessionID>.json
│   └── bots.json               roster + threads
├── todos/<sessionID>.json
└── logs/
```

Session files contain the session record plus the full message array. Writes go through a per-session queue with atomic rename, so a crash mid-write cannot truncate a transcript. Snapshots store base64 file contents keyed by `messageID:path`, which is what makes revert exact rather than best-effort.

Project-scoped: session directories are keyed by `slugifyProject(directory)` (basename + SHA-1 prefix), and the in-memory cache refuses to serve a session to a different project.

## Events

The bus carries one discriminated union (`packages/protocol/src/types.ts`): `session.created/updated/deleted/idle/error`, `message.created/completed/deleted`, `message.part.updated`, `permission.requested/resolved`, `bot.*`, `thread.*`, `computer.updated`, `connector.updated`, `log`, plus server-level `server.connected` and `server.heartbeat`.

The server serialises these to `GET /api/event` as SSE frames. The desktop store applies them incrementally, which is why streaming feels instant without polling.

## Server

`createServer()` builds a plain `node:http` server — no framework. Routes are registered with a tiny pattern matcher (`/api/sessions/:id`), bodies are JSON with an 8 MB cap, and every route except `/api/health` requires the bearer token. Static files from `apps/desktop/dist` are served when present, with the token injected into `index.html`.

See [api.md](api.md) for the route table.

## Desktop

The Electron main process:

1. starts (or connects to) a local server,
2. creates a `BrowserWindow` with `contextIsolation: true`, `nodeIntegration: false`,
3. exposes a narrow preload bridge (window controls, open external, pick folder),
4. injects the server URL + token into the renderer.

The renderer is React with a hand-written store: a normalised cache of bots, threads, messages, permissions and connection state, reduced from SSE events. No state library, no data fetching library — the event stream is the source of truth.

## Design constraints

- **No hidden network calls.** Providers only run when a prompt runs; connectors only when a tool calls them.
- **No prompt-only safety.** Plan mode is enforced by the tool loop, not by asking the model nicely.
- **No framework in the hot path.** The TUI renders ANSI directly; the server is `node:http`; the loop has no dependencies.
- **Everything is inspectable.** Config, sessions, snapshots and credentials are readable JSON on disk.
