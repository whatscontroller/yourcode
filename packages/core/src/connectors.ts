import type { ConnectorAction, ConnectorInfo } from "@yourcode/protocol";
import { Auth } from "./auth.ts";
import { truncateOutput } from "./tools/shared.ts";
import { createLogger } from "./util/log.ts";

const log = createLogger("connector");

interface RunContext {
  token: string;
  signal: AbortSignal;
  account?: string;
}

interface ConnectorDef {
  info: Omit<ConnectorInfo, "connected" | "account" | "actions"> & { actions: ConnectorAction[] };
  test(token: string, signal: AbortSignal): Promise<{ account?: string }>;
  run(action: string, input: Record<string, unknown>, ctx: RunContext): Promise<string>;
}

async function json(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function call(response: Response, label: string): Promise<string> {
  const body = await json(response);
  if (!response.ok) {
    const detail = typeof body === "string" ? body : JSON.stringify(body);
    throw new Error(`${label} failed: HTTP ${response.status} ${detail.slice(0, 600)}`);
  }
  return truncateOutput(typeof body === "string" ? body : JSON.stringify(body, null, 2), 20_000);
}

const str = (input: Record<string, unknown>, key: string): string => {
  const value = input[key];
  if (value === undefined || value === null || value === "") throw new Error(`"${key}" is required`);
  return String(value);
};

const opt = (input: Record<string, unknown>, key: string): string | undefined =>
  input[key] === undefined || input[key] === null || input[key] === "" ? undefined : String(input[key]);

/* ------------------------------------------------------------------ */

const github: ConnectorDef = {
  info: {
    id: "github",
    name: "GitHub",
    category: "Code",
    description: "Issues, pull requests, code search and reviews.",
    auth: "token",
    docs: "https://github.com/settings/tokens",
    actions: [
      { name: "repo_info", description: "Repository metadata", input: { repo: "owner/name" } },
      { name: "list_issues", description: "List open issues", input: { repo: "owner/name", state: "open|closed|all" } },
      { name: "get_issue", description: "Read one issue", input: { repo: "owner/name", number: "issue number" } },
      { name: "create_issue", description: "Open an issue", input: { repo: "owner/name", title: "...", body: "..." }, write: true },
      { name: "list_prs", description: "List pull requests", input: { repo: "owner/name", state: "open|closed|all" } },
      { name: "get_pr", description: "Read a pull request", input: { repo: "owner/name", number: "PR number" } },
      { name: "comment_pr", description: "Comment on an issue or PR", input: { repo: "owner/name", number: "number", body: "..." }, write: true },
      { name: "search_code", description: "Search code on GitHub", input: { query: "search terms" } },
    ],
  },
  async test(token, signal) {
    const response = await fetch("https://api.github.com/user", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      signal,
    });
    if (!response.ok) throw new Error(`GitHub rejected the token (HTTP ${response.status})`);
    const user = (await response.json()) as { login?: string };
    return { account: user.login };
  },
  async run(action, input, ctx) {
    const headers = {
      Authorization: `Bearer ${ctx.token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "yourcode",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    const base = "https://api.github.com";
    switch (action) {
      case "repo_info":
        return call(await fetch(`${base}/repos/${str(input, "repo")}`, { headers, signal: ctx.signal }), "repo_info");
      case "list_issues": {
        const state = opt(input, "state") ?? "open";
        return call(
          await fetch(`${base}/repos/${str(input, "repo")}/issues?state=${state}&per_page=30`, { headers, signal: ctx.signal }),
          "list_issues",
        );
      }
      case "get_issue":
        return call(
          await fetch(`${base}/repos/${str(input, "repo")}/issues/${str(input, "number")}`, { headers, signal: ctx.signal }),
          "get_issue",
        );
      case "create_issue":
        return call(
          await fetch(`${base}/repos/${str(input, "repo")}/issues`, {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ title: str(input, "title"), body: opt(input, "body") ?? "" }),
            signal: ctx.signal,
          }),
          "create_issue",
        );
      case "list_prs": {
        const state = opt(input, "state") ?? "open";
        return call(
          await fetch(`${base}/repos/${str(input, "repo")}/pulls?state=${state}&per_page=30`, { headers, signal: ctx.signal }),
          "list_prs",
        );
      }
      case "get_pr":
        return call(
          await fetch(`${base}/repos/${str(input, "repo")}/pulls/${str(input, "number")}`, { headers, signal: ctx.signal }),
          "get_pr",
        );
      case "comment_pr":
        return call(
          await fetch(`${base}/repos/${str(input, "repo")}/issues/${str(input, "number")}/comments`, {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ body: str(input, "body") }),
            signal: ctx.signal,
          }),
          "comment_pr",
        );
      case "search_code":
        return call(
          await fetch(`${base}/search/code?q=${encodeURIComponent(str(input, "query"))}`, { headers, signal: ctx.signal }),
          "search_code",
        );
      default:
        throw new Error(`Unknown GitHub action: ${action}`);
    }
  },
};

const slack: ConnectorDef = {
  info: {
    id: "slack",
    name: "Slack",
    category: "Chat",
    description: "Read channels, search messages, post updates.",
    auth: "token",
    docs: "https://api.slack.com/apps",
    actions: [
      { name: "list_channels", description: "List channels", input: {} },
      { name: "list_users", description: "List workspace members", input: {} },
      { name: "search", description: "Search messages (user token)", input: { query: "search terms" } },
      { name: "post_message", description: "Post to a channel", input: { channel: "C123", text: "..." }, write: true },
    ],
  },
  async test(token, signal) {
    const response = await fetch("https://slack.com/api/auth.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    const body = (await response.json()) as { ok?: boolean; team?: string; user?: string; error?: string };
    if (!body.ok) throw new Error(`Slack rejected the token: ${body.error ?? "unknown error"}`);
    return { account: `${body.team ?? "workspace"} · ${body.user ?? "bot"}` };
  },
  async run(action, input, ctx) {
    const headers = { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json; charset=utf-8" };
    const post = (method: string, body: unknown) =>
      fetch(`https://slack.com/api/${method}`, { method: "POST", headers, body: JSON.stringify(body), signal: ctx.signal });
    switch (action) {
      case "list_channels":
        return call(await post("conversations.list", { limit: 100, exclude_archived: true }), "list_channels");
      case "list_users":
        return call(await post("users.list", { limit: 100 }), "list_users");
      case "search":
        return call(await post("search.messages", { query: str(input, "query"), count: 20 }), "search");
      case "post_message":
        return call(await post("chat.postMessage", { channel: str(input, "channel"), text: str(input, "text") }), "post_message");
      default:
        throw new Error(`Unknown Slack action: ${action}`);
    }
  },
};

const notion: ConnectorDef = {
  info: {
    id: "notion",
    name: "Notion",
    category: "Docs",
    description: "Search pages, read and append docs, query databases.",
    auth: "token",
    docs: "https://www.notion.so/my-integrations",
    actions: [
      { name: "search", description: "Search pages and databases", input: { query: "..." } },
      { name: "get_page", description: "Read a page", input: { page_id: "..." } },
      { name: "create_page", description: "Create a page in a database", input: { database_id: "...", title: "..." }, write: true },
      { name: "append_blocks", description: "Append paragraphs to a page", input: { block_id: "...", text: "..." }, write: true },
      { name: "query_database", description: "Query a database", input: { database_id: "..." } },
    ],
  },
  async test(token, signal) {
    const response = await fetch("https://api.notion.com/v1/users/me", {
      headers: { Authorization: `Bearer ${token}`, "Notion-Version": "2022-06-28" },
      signal,
    });
    if (!response.ok) throw new Error(`Notion rejected the token (HTTP ${response.status})`);
    const body = (await response.json()) as { name?: string; bot?: { owner?: { workspace_name?: string } } };
    return { account: body.bot?.owner?.workspace_name ?? body.name ?? "workspace" };
  },
  async run(action, input, ctx) {
    const headers = {
      Authorization: `Bearer ${ctx.token}`,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    };
    switch (action) {
      case "search":
        return call(
          await fetch("https://api.notion.com/v1/search", {
            method: "POST",
            headers,
            body: JSON.stringify({ query: opt(input, "query") ?? "", page_size: 20 }),
            signal: ctx.signal,
          }),
          "search",
        );
      case "get_page":
        return call(
          await fetch(`https://api.notion.com/v1/pages/${str(input, "page_id")}`, { headers, signal: ctx.signal }),
          "get_page",
        );
      case "create_page":
        return call(
          await fetch("https://api.notion.com/v1/pages", {
            method: "POST",
            headers,
            body: JSON.stringify({
              parent: { database_id: str(input, "database_id") },
              properties: {
                title: { title: [{ text: { content: str(input, "title") } }] },
              },
            }),
            signal: ctx.signal,
          }),
          "create_page",
        );
      case "append_blocks":
        return call(
          await fetch(`https://api.notion.com/v1/blocks/${str(input, "block_id")}/children`, {
            method: "PATCH",
            headers,
            body: JSON.stringify({
              children: [
                {
                  object: "block",
                  type: "paragraph",
                  paragraph: { rich_text: [{ type: "text", text: { content: str(input, "text") } }] },
                },
              ],
            }),
            signal: ctx.signal,
          }),
          "append_blocks",
        );
      case "query_database":
        return call(
          await fetch(`https://api.notion.com/v1/databases/${str(input, "database_id")}/query`, {
            method: "POST",
            headers,
            body: JSON.stringify({ page_size: 25 }),
            signal: ctx.signal,
          }),
          "query_database",
        );
      default:
        throw new Error(`Unknown Notion action: ${action}`);
    }
  },
};

const linear: ConnectorDef = {
  info: {
    id: "linear",
    name: "Linear",
    category: "Planning",
    description: "Issues, projects and teams.",
    auth: "token",
    docs: "https://linear.app/settings/api",
    actions: [
      { name: "list_issues", description: "List issues", input: { limit: "25" } },
      { name: "create_issue", description: "Create an issue", input: { team_id: "...", title: "...", description: "..." }, write: true },
      { name: "update_issue", description: "Change issue state or assignee", input: { issue_id: "...", state_id: "..." }, write: true },
      { name: "list_projects", description: "List projects", input: {} },
      { name: "list_teams", description: "List teams", input: {} },
    ],
  },
  async test(token, signal) {
    const response = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: token },
      body: JSON.stringify({ query: "{ viewer { name email } }" }),
      signal,
    });
    if (!response.ok) throw new Error(`Linear rejected the key (HTTP ${response.status})`);
    const body = (await response.json()) as { data?: { viewer?: { name?: string; email?: string } } };
    return { account: body.data?.viewer?.email ?? body.data?.viewer?.name };
  },
  async run(action, input, ctx) {
    const query = (graphql: string, variables: Record<string, unknown>) =>
      fetch("https://api.linear.app/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: ctx.token },
        body: JSON.stringify({ query: graphql, variables }),
        signal: ctx.signal,
      });
    switch (action) {
      case "list_issues":
        return call(
          await query(
            `query($first:Int){ issues(first:$first, orderBy: updatedAt){ nodes { identifier title state { name } assignee { name } url } } }`,
            { first: Number(opt(input, "limit") ?? 25) },
          ),
          "list_issues",
        );
      case "create_issue":
        return call(
          await query(
            `mutation($teamId:String!,$title:String!,$description:String){ issueCreate(input:{teamId:$teamId,title:$title,description:$description}){ success issue { identifier title url } } }`,
            {
              teamId: str(input, "team_id"),
              title: str(input, "title"),
              description: opt(input, "description") ?? "",
            },
          ),
          "create_issue",
        );
      case "update_issue":
        return call(
          await query(
            `mutation($id:String!,$stateId:String){ issueUpdate(id:$id, input:{stateId:$stateId}){ success issue { identifier state { name } } } }`,
            { id: str(input, "issue_id"), stateId: opt(input, "state_id") ?? null },
          ),
          "update_issue",
        );
      case "list_projects":
        return call(await query(`{ projects(first:25){ nodes { name state progress url } } }`, {}), "list_projects");
      case "list_teams":
        return call(await query(`{ teams(first:25){ nodes { id name key } } }`, {}), "list_teams");
      default:
        throw new Error(`Unknown Linear action: ${action}`);
    }
  },
};

const gmail: ConnectorDef = {
  info: {
    id: "gmail",
    name: "Gmail",
    category: "Mail",
    description: "Search and read mail, send replies.",
    auth: "oauth",
    docs: "https://console.cloud.google.com/apis/credentials",
    actions: [
      { name: "list_messages", description: "Search the inbox", input: { query: "is:unread", max: "10" } },
      { name: "get_message", description: "Read a message", input: { id: "message id" } },
      { name: "list_labels", description: "List labels", input: {} },
      { name: "send_message", description: "Send an email", input: { to: "...", subject: "...", body: "..." }, write: true },
    ],
  },
  async test(token, signal) {
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (!response.ok) throw new Error(`Gmail rejected the token (HTTP ${response.status})`);
    const body = (await response.json()) as { emailAddress?: string };
    return { account: body.emailAddress };
  },
  async run(action, input, ctx) {
    const headers = { Authorization: `Bearer ${ctx.token}` };
    switch (action) {
      case "list_messages": {
        const query = encodeURIComponent(opt(input, "query") ?? "is:unread");
        return call(
          await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=${opt(input, "max") ?? 10}`,
            { headers, signal: ctx.signal },
          ),
          "list_messages",
        );
      }
      case "get_message": {
        const response = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${str(input, "id")}?format=full`,
          { headers, signal: ctx.signal },
        );
        if (!response.ok) throw new Error(`get_message failed: HTTP ${response.status}`);
        const body = (await response.json()) as {
          snippet?: string;
          payload?: { headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: { body?: { data?: string } }[] };
        };
        const header = (name: string) => body.payload?.headers?.find((entry) => entry.name.toLowerCase() === name)?.value;
        const data = body.payload?.body?.data ?? body.payload?.parts?.[0]?.body?.data;
        const text = data ? Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8") : "";
        return truncateOutput(
          JSON.stringify({ from: header("from"), to: header("to"), subject: header("subject"), date: header("date"), snippet: body.snippet, text }, null, 2),
        );
      }
      case "list_labels":
        return call(
          await fetch("https://gmail.googleapis.com/gmail/v1/users/me/labels", { headers, signal: ctx.signal }),
          "list_labels",
        );
      case "send_message": {
        const raw = [
          `To: ${str(input, "to")}`,
          `Subject: ${str(input, "subject")}`,
          "Content-Type: text/plain; charset=utf-8",
          "",
          str(input, "body"),
        ].join("\r\n");
        const encoded = Buffer.from(raw).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        return call(
          await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ raw: encoded }),
            signal: ctx.signal,
          }),
          "send_message",
        );
      }
      default:
        throw new Error(`Unknown Gmail action: ${action}`);
    }
  },
};

const DEFS: ConnectorDef[] = [github, slack, notion, linear, gmail];

export class ConnectorManager {
  constructor(
    private readonly auth: Auth,
    private readonly getEnabled: () => Record<string, { enabled?: boolean; account?: string }> = () => ({}),
  ) {}

  list(): ConnectorInfo[] {
    const enabled = this.getEnabled();
    return DEFS.map((def) => {
      const stored = enabled[def.info.id];
      return {
        ...def.info,
        connected: Boolean(stored?.enabled),
        account: stored?.account ? { id: def.info.id, connector: def.info.id, label: stored.account, account: stored.account, connectedAt: 0, storage: "file" as const } : undefined,
      };
    });
  }

  actions(id: string): ConnectorAction[] {
    return this.get(id)?.info.actions ?? [];
  }

  get(id: string): ConnectorDef | undefined {
    return DEFS.find((def) => def.info.id === id);
  }

  async connect(id: string, token: string): Promise<{ account?: string }> {
    const def = this.get(id);
    if (!def) throw new Error(`Unknown connector: ${id}`);
    const result = await def.test(token, AbortSignal.timeout(15_000));
    await this.auth.set(`connector:${id}`, { apiKey: token, account: result.account });
    return result;
  }

  async disconnect(id: string): Promise<void> {
    await this.auth.remove(`connector:${id}`);
  }

  async call(id: string, action: string, input: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const def = this.get(id);
    if (!def) throw new Error(`Unknown connector: ${id}`);
    const credential = await this.auth.get(`connector:${id}`);
    const token = credential?.apiKey;
    if (!token) throw new Error(`${def.info.name} is not connected. Connect it in the Apps panel first.`);
    log.info(`connector call ${id}.${action}`);
    return def.run(action, input, { token, signal, account: credential?.account });
  }

  isWrite(id: string, action: string): boolean {
    return this.get(id)?.info.actions.find((entry) => entry.name === action)?.write ?? false;
  }
}
