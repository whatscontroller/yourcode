import type { Session, Usage } from "@yourcode/protocol";

export interface UsageAggregate {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  cost: number;
  sessions: number;
  messages: number;
}

export interface ModelUsage extends UsageAggregate {
  model: string;
  provider: string;
}

export interface UsageStats {
  total: UsageAggregate;
  byModel: ModelUsage[];
  byProvider: (UsageAggregate & { provider: string })[];
  topSessions: (UsageAggregate & { id: string; title: string; model: string })[];
}

function empty(): UsageAggregate {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, sessions: 0, messages: 0 };
}

function add(target: UsageAggregate, session: Session): void {
  const tokens: Usage = session.tokens ?? { input: 0, output: 0 };
  target.input += tokens.input ?? 0;
  target.output += tokens.output ?? 0;
  target.cacheRead += tokens.cacheRead ?? 0;
  target.cacheWrite += tokens.cacheWrite ?? 0;
  target.reasoning += tokens.reasoning ?? 0;
  target.cost += session.cost ?? 0;
  target.sessions += 1;
  target.messages += session.messageCount ?? 0;
}

export function computeStats(sessions: Session[], topN = 10): UsageStats {
  const total = empty();
  const models = new Map<string, ModelUsage>();
  const providers = new Map<string, UsageAggregate & { provider: string }>();
  const perSession: (UsageAggregate & { id: string; title: string; model: string })[] = [];

  for (const session of sessions) {
    add(total, session);
    const model = session.model || "(unknown)";
    const provider = model.includes("/") ? model.slice(0, model.indexOf("/")) : "(unknown)";

    if (!models.has(model)) {
      models.set(model, { ...empty(), model, provider });
    }
    add(models.get(model)!, session);

    if (!providers.has(provider)) {
      providers.set(provider, { ...empty(), provider });
    }
    add(providers.get(provider)!, session);

    const row = { ...empty(), id: session.id, title: session.title, model };
    add(row, session);
    perSession.push(row);
  }

  const sortByCost = <T extends UsageAggregate>(a: T, b: T) => b.cost - a.cost || b.input + b.output - (a.input + a.output);
  return {
    total,
    byModel: [...models.values()].sort(sortByCost),
    byProvider: [...providers.values()].sort(sortByCost),
    topSessions: perSession.sort(sortByCost).slice(0, topN),
  };
}

export function totalTokens(aggregate: UsageAggregate): number {
  return aggregate.input + aggregate.output + aggregate.cacheRead + aggregate.cacheWrite;
}
