# PIPZORA — PropFirm V2

PIPZORA is a simulated proprietary trading evaluation platform with a deterministic Trading Engine, durable PostgreSQL state, an authenticated NestJS API, background Workers and React/Vite applications.

This README describes fetched main `27ea7d8466d40cf6207bb75cc9687e4ee891eead` (2026-10-09). Source features are not proof of public availability or production readiness. The public marketing site at [pipzora.online](https://pipzora.online) is separate from deployment of the trading backend.

## Start here

Read [the documentation guide](docs/00-START-HERE.md), [architecture](docs/02-architecture/system-overview.md), [local setup](docs/03-development/local-setup.md) and [testing](docs/03-development/testing-guide.md). [Repository skills](docs/03-development/agent-skills.md) give compatible agents source-specific navigation and safety guidance.

| Application      | Package / responsibility                                    |
| ---------------- | ----------------------------------------------------------- |
| `apps/marketing` | `@propfirm/marketing`: public static website                |
| `apps/web`       | `@propfirm/web`: trader dashboard, terminal and commerce    |
| `apps/admin`     | `@propfirm/admin`: permissioned operations and governance   |
| `apps/support`   | `@propfirm/support`: agent queues and tickets               |
| `apps/api`       | `@propfirm/api`: HTTP authentication and lifecycle API      |
| `apps/engine`    | `@propfirm/engine`: trading execution, market data and risk |
| `apps/worker`    | `@propfirm/worker`: durable/scheduled jobs                  |

[Monorepo structure](docs/02-architecture/monorepo-structure.md) describes all six shared packages and trust boundaries.

## Local development

Use pnpm **11.24.0** and a supported Node version (`^20.19.0 || ^22.13.0 || >=24.0.0`); CI uses Node 22. From the intended development checkout:

```bash
pnpm install --frozen-lockfile
cp .env.example .env
docker compose up -d propfirm-v2-postgres propfirm-v2-redis
```

Review the local environment and explicitly prepare/apply the schema as described in [local setup](docs/03-development/local-setup.md), then run `pnpm dev`. Default operational ports are web 3000, Admin 3001, Support 3002, API 4000 and Engine 4100; PostgreSQL/Redis are local 5433/6380. The protected [same-origin guide](deploy/SAME-ORIGIN-API.md) explains cookie/API/realtime routing; dev servers alone do not configure it.

Marketing runs independently with `pnpm --filter @propfirm/marketing dev` on port 4174. Its [README](apps/marketing/README.md) covers static build/preview.

## Product and financial authority

Current new sales are one-step evaluations: six sizes from $5K to $200K, base prices $10–$400, 12% target, 2% daily drawdown, 4% trailing maximum drawdown with no lock and inclusive **40% consistency**. [Evaluation rules](docs/01-product/evaluation-rules.md) explain UTC closed-balance references, duration, settled equity, flatness and Admin review. Purchased v1 retains 50%, and older multi-phase contracts keep their own rules.

[Universal funded rules](docs/01-product/funded-rules.md) have separate static/daily loss and payout policies. Plisio is the current incoming-payment adapter; BTCPay records are historical. Financial decisions and text retain Decimal/NUMERIC string authority. AI coaching/support/analysis is [planned](docs/11-roadmap/future-ai-roadmap.md).

## Verification and contribution

Use `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm db:check`, `pnpm test` and isolated DB integration as appropriate. [The testing guide](docs/03-development/testing-guide.md) distinguishes source, focused tests, repository gates and production proof; documentation requires an explicit Prettier ignore override.

Follow [the bounded review/Git workflow](docs/03-development/development-workflow.md). Preserve user changes and purchased history. DOCS-001 remains unstaged/uncommitted pending read-only Antigravity review and CTO acceptance; no commit/push/merge/deploy is authorized. A main merge can trigger a Cloudflare production build even for documentation.

See [current state](docs/11-roadmap/current-state.md), [migration history](docs/10-reference/changelog.md), [the documentation migration matrix](docs/10-reference/documentation-inventory.md) and [the complete DOCS-001 handoff](docs/10-reference/docs-001-implementation-report.md).

Protected records: [third-party notices](THIRD_PARTY_NOTICES.md), [release audit](PropFirm-V2-Release-CI-Test-Reliability-Audit.docx), [same-origin deployment guide](deploy/SAME-ORIGIN-API.md).
