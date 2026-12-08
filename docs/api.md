# HTTP API

`yourcode serve` (or `createServer()` from `@yourcode/server`) exposes a JSON API on `127.0.0.1:4096` by default. The desktop app is just another client.

## Authentication

Every route except `GET /api/health` requires the per-launch bearer token:

```
Authorization: Bearer <token>
```

The token is printed at startup, can be forced with `YOURCODE_TOKEN`, and is accepted as `?token=` for SSE (EventSource cannot set headers). Tokens are regenerated on each launch unless you set one.

CORS is enabled for the desktop renderer: `Authorization`, `Content-Type`, `GET/POST/PATCH/DELETE/OPTIONS`.

Errors are always `{ "error": { "message": string, "code"?: string } }` with a matching HTTP status.

## Health and metadata

| Method | Path | Returns |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok, version, directory, uptime }` — public |
| `GET` | `/api/config` | `{ config, sources, agents, subagents, tools, directory, version }` |
| `PATCH` | `/api/config` | Merges a patch into the global config, returns the sanitised result |
| `GET` | `/api/providers` | Providers with `configured` and per-provider model lists |
| `GET` | `/api/models` | Flat model catalogue |
| `GET` | `/api/engines` | Claude Code / Codex CLI detection |
| `GET` | `/api/tools` | Tool catalogue with JSON Schema |
| `GET` | `/api/git` | Branch, dirty state, recent commits |

Secrets are never returned: API keys and connector tokens are replaced with `••••`.

## Credentials

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/auth` | — returns `{ credentials: [{ provider, account?, hasKey, updatedAt }] }` |
| `POST` | `/api/auth` | `{ provider, apiKey }` |
| `DELETE` | `/api/auth/:provider` | — |

## Sessions

| Method | Path | Body / notes |
| --- | --- | --- |
| `GET` | `/api/sessions` | Sessions for the server's project directory |
| `POST` | `/api/sessions` | `{ title?, agent?, model? }` → `201 { session }` |
| `GET` | `/api/sessions/:id` | `{ session, messages }` |
| `PATCH` | `/api/sessions/:id` | Partial session patch |
| `DELETE` | `/api/sessions/:id` | `{ ok: true }` |
| `POST` | `/api/sessions/:id/prompt` | `{ text, agent?, model?, attachments? }` → `202` |
| `POST` | `/api/sessions/:id/abort` | `{ aborted: boolean }` |
| `POST` | `/api/sessions/:id/revert` | `{ messageID? }` → `{ restored, removed }` |
| `POST` | `/api/sessions/:id/compact` | `{ removed }` |
| `GET` | `/api/sessions/:id/todos` | `{ todos }` |

`prompt` is asynchronous: it returns `202` immediately and streams progress over SSE. A second prompt while the session is busy returns `409`.

## Permissions

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/permissions` | Pending requests across sessions |
| `POST` | `/api/permissions/:id` | `{ reply: "once" \| "always" \| "reject", answer? }` |

Resolving an unknown or already-resolved request returns `404`.

## Bots and threads

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/bots` | `{ bots, threads }` |
| `POST` | `/api/bots` | `{ name, handle?, personality?, model?, provider?, agent?, emoji?, color?, connectors? }` |
| `PATCH` | `/api/bots/:id` | Partial bot patch |
| `DELETE` | `/api/bots/:id` | `{ ok }` |
| `GET` | `/api/bots/:id/threads` | `{ threads }` |
| `POST` | `/api/bots/:id/threads` | `{ title? }` |
| `POST` | `/api/bots/:id/prompt` | `{ text, threadID? }` → `202` |
| `GET` | `/api/threads/:id` | `{ thread, session, messages }` |
| `DELETE` | `/api/threads/:id` | Deletes the thread and its session |

## Connectors and computer

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/connectors` | Status for GitHub, Slack, Notion, Linear, Gmail |
| `POST` | `/api/connectors/:id/connect` | `{ token }` |
| `POST` | `/api/connectors/:id/disconnect` | — |
| `POST` | `/api/connectors/:id/call` | `{ action, input }` — bypasses approval, intended for UI-initiated reads |
| `GET` | `/api/computer` | Screen, platform, capabilities |
| `POST` | `/api/computer` | `{ action: "screenshot" \| "exec" \| "type" \| "key" \| "click" \| "move" \| "open" \| "clipboard.read" \| "clipboard.write", … }` |

## Files and MCP

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/files?path=.` | `{ files: [{ name, path, type }] }`, max 400 entries, `403` outside the project |
| `GET` | `/api/file?path=src/a.ts` | `{ path, content, size }`, `413` above 1.5 MB |
| `GET` | `/api/mcp` | Configured servers and connection state |
| `POST` | `/api/mcp/connect` | Connects every configured server |

## Event stream

`GET /api/event` returns `text/event-stream`. Each frame is `data: <json>` where `<json>` is one event from the protocol union:

```
data: {"type":"server.connected","version":"0.1.0","directory":"/work/project"}

data: {"type":"message.part.updated","sessionID":"ses_…","messageID":"msg_…","partIndex":2,"part":{"type":"text","text":"I'll add…"}}

data: {"type":"permission.requested","request":{"id":"per_…","tool":"bash","title":"npm test",…}}
```

Heartbeat every 20 s. On connect the server replays `server.connected` and any still-pending permission requests, so a UI that reconnects does not lose approval cards.

## Client sketch

```ts
const base = "http://127.0.0.1:4096";
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

const { session } = await (await fetch(`${base}/api/sessions`, { method: "POST", headers, body: "{}" })).json();

const events = new EventSource(`${base}/api/event?token=${token}`);
events.onmessage = (event) => {
  const payload = JSON.parse(event.data);
  if (payload.type === "permission.requested") {
    // render an approval card, then:
    fetch(`${base}/api/permissions/${payload.request.id}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ reply: "once" }),
    });
  }
};

await fetch(`${base}/api/sessions/${session.id}/prompt`, {
  method: "POST",
  headers,
  body: JSON.stringify({ text: "add a health endpoint" }),
});
```
