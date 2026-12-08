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

Describe the main packages, how they talk to each other, and where the entry points are.

## Conventions

- Formatting, naming, error handling, and anything you do not want changed.
- Things that look wrong but are deliberate.

## Never

- Files or directories an agent must not touch.
- Destructive commands that are not allowed in this repository.
