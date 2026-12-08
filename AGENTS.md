# Project notes for YourCode

YourCode reads this file at the start of every session. Keep it short and factual:
the things a new engineer (or an agent) cannot guess from the code.

## Commands

- `npm run build` — tsc -b packages/protocol packages/core packages/server packages/cli
- `npm run clean` — tsc -b --clean packages/protocol packages/core packages/server packages/cli && rm -rf packages/*/dist apps/desktop/dist
- `npm run typecheck` — tsc -b packages/protocol packages/core packages/server packages/cli && tsc -p apps/desktop/tsconfig.json --noEmit
- `npm run pretest` — npm run build
- `npm run test` — node --experimental-transform-types --test test/*.test.ts
- `npm run test:e2e` — node --experimental-transform-types test/e2e.ts
- `npm run verify` — npm run typecheck && npm test && npm run test:e2e
- `npm run dev` — node --experimental-transform-types packages/cli/src/index.ts
- `npm run dev:server` — node --experimental-transform-types packages/server/src/bin.ts
- `npm run dev:desktop` — npm --workspace @yourcode/desktop run dev
- `npm run build:desktop` — npm --workspace @yourcode/desktop run build
- `npm run package:desktop` — npm --workspace @yourcode/desktop run package

## Architecture

- `packages/protocol` — shared types (`ToolDefinition`, `AppConfig`, events). No runtime logic.
- `packages/core` — engine: config loading, providers, tool registry, agent loop, prompt builder, skills loader, plugins, permissions, store.
- `packages/server` — local HTTP/SSE server and desktop static host.
- `packages/cli` — terminal UI, print mode, headless runner.
- `apps/desktop` — Electron shell around the server.

Skills live in `packages/core/skills/<id>/SKILL.md` and ship with the package
(`files` in `packages/core/package.json` includes `skills`). The loader in
`packages/core/src/skills.ts` resolves the bundled root relative to the compiled
module, so it works from `dist/` and from `src/` alike.

## Conventions

- Formatting, naming, error handling, and anything you do not want changed.
- Things that look wrong but are deliberate.

## Never

- Files or directories an agent must not touch.
- Destructive commands that are not allowed in this repository.
