# PropFirm V2

Day 1 monorepo foundation for the PropFirm V2 clean implementation.

## Workspace

- Applications: `web`, `admin`, `support`, `api`, `engine`, `worker`
- Packages: `database`, `contracts`, `shared`, `ui`, `config`, `providers`
- Tooling: pnpm, Turborepo, strict TypeScript, ESLint, Prettier, Vitest

## Local setup

```sh
pnpm install
cp .env.example .env
docker compose -p propfirm-v2 up -d
pnpm dev
```

Validation commands:

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

V2 documentation in [`docs/`](./docs) is authoritative. V1 is not an implementation source.

## Current business model

ONE STEP ONLY. New purchases offer exactly six products:

| Account size | Price (USD) |
| ------------ | ----------: |
| $5,000       |         $10 |
| $10,000      |         $20 |
| $25,000      |         $50 |
| $50,000      |        $100 |
| $100,000     |        $200 |
| $200,000     |        $400 |

One evaluation has a 12% profit target, 2% daily DD with an EOD closed-balance/broker-day reference
at 00:00 UTC, 4% TRAILING maximum DD with NO LOCK, and a 50% consistency completion gate.
Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.

See [P0-002A](docs/P0-002A-BUSINESS-MODEL.md) for historical compatibility and implementation scope.
