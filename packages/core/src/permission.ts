import type {
  PermissionConfig,
  PermissionDecision,
  PermissionReply,
  PermissionRequest,
  PermissionRule,
} from "@yourcode/protocol";
import { newID } from "@yourcode/protocol";
import { matchesGlob } from "./util/glob.ts";
import { Deferred } from "./util/bus.ts";
import { createLogger } from "./util/log.ts";

const log = createLogger("permission");

export type Action = "allow" | "ask" | "deny";

export interface CheckInput {
  sessionID: string;
  messageID: string;
  callID: string;
  tool: string;
  kind: PermissionRequest["kind"];
  patterns: string[];
  title: string;
  description?: string;
  input: Record<string, unknown>;
  diff?: string;
}

export interface CheckResult {
  action: Action;
  reason?: string;
  rule?: PermissionRule;
}

function ruleMatches(rule: PermissionRule, tool: string, kind: string, patterns: string[]): boolean {
  if (rule.permission !== tool && rule.permission !== kind && rule.permission !== "*") return false;
  if (!patterns.length) return rule.pattern === "*" || rule.pattern === "";
  return patterns.some((pattern) => matchesGlob(pattern, rule.pattern) || matchesGlob(pattern, `${rule.pattern}*`));
}

export function evaluate(
  config: PermissionConfig | undefined,
  tool: string,
  kind: string,
  patterns: string[],
): CheckResult {
  const rules = config?.rules ?? [];
  let result: CheckResult = { action: config?.default ?? "ask" };
  for (const rule of rules) {
    if (ruleMatches(rule, tool, kind, patterns)) result = { action: rule.action, rule };
  }
  if (kind === "edit" || kind === "write") {
    for (const protectedPath of config?.protectedPaths ?? []) {
      if (patterns.some((pattern) => matchesGlob(pattern, protectedPath) || pattern.includes(protectedPath.replace(/\*/g, "")))) {
        return { action: "deny", reason: `${protectedPath} is a protected path` };
      }
    }
  }
  if (kind === "command") {
    for (const denied of config?.deniedCommands ?? []) {
      if (patterns.some((pattern) => pattern.trim().startsWith(denied) || pattern.includes(denied))) {
        return { action: "deny", reason: `Command matches denied pattern "${denied}"` };
      }
    }
  }
  return result;
}

interface Pending {
  request: PermissionRequest;
  deferred: Deferred<PermissionDecision>;
}

export class PermissionManager {
  private pending = new Map<string, Pending>();
  private always = new Set<string>();

  constructor(
    private readonly emit: (request: PermissionRequest) => void,
    private readonly onResolved: (requestID: string, decision: PermissionDecision) => void,
  ) {}

  private key(sessionID: string, tool: string, patterns: string[]): string {
    return `${sessionID}\u0000${tool}\u0000${patterns.join("\u0001")}`;
  }

  isAlwaysAllowed(sessionID: string, tool: string, patterns: string[]): boolean {
    if (this.always.has(this.key(sessionID, tool, patterns))) return true;
    return patterns.some((pattern) => this.always.has(this.key(sessionID, tool, [pattern])));
  }

  grantAlways(sessionID: string, tool: string, patterns: string[]): void {
    this.always.add(this.key(sessionID, tool, patterns));
  }

  async ask(
    input: CheckInput,
    timeoutMs = 10 * 60_000,
    onRequest?: (request: PermissionRequest) => void,
  ): Promise<PermissionDecision> {
    const request: PermissionRequest = {
      id: newID("per"),
      sessionID: input.sessionID,
      messageID: input.messageID,
      callID: input.callID,
      tool: input.tool,
      kind: input.kind,
      title: input.title,
      description: input.description,
      input: input.input,
      patterns: input.patterns,
      diff: input.diff,
      createdAt: Date.now(),
    };
    const deferred = new Deferred<PermissionDecision>();
    this.pending.set(request.id, { request, deferred });
    onRequest?.(request);
    this.emit(request);
    log.info(`permission requested ${request.id} ${input.tool}`);

    const timer = setTimeout(() => {
      if (!this.pending.has(request.id)) return;
      this.resolve(request.id, { reply: "reject", at: Date.now(), answer: "Timed out waiting for approval" });
    }, timeoutMs);

    try {
      const decision = await deferred.promise;
      if (decision.reply === "always") this.grantAlways(input.sessionID, input.tool, input.patterns);
      return decision;
    } finally {
      clearTimeout(timer);
      this.pending.delete(request.id);
    }
  }

  resolve(requestID: string, decision: PermissionDecision): boolean {
    const entry = this.pending.get(requestID);
    if (!entry) return false;
    entry.deferred.resolve(decision);
    this.onResolved(requestID, decision);
    this.pending.delete(requestID);
    return true;
  }

  rejectAll(sessionID: string, reason: string): void {
    for (const [id, entry] of this.pending) {
      if (entry.request.sessionID !== sessionID) continue;
      entry.deferred.resolve({ reply: "reject", at: Date.now(), answer: reason });
      this.pending.delete(id);
    }
  }

  list(): PermissionRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  get(requestID: string): PermissionRequest | undefined {
    return this.pending.get(requestID)?.request;
  }
}

export type { PermissionReply };
