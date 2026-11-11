# Prop Venturas — PropFirm V2

Prop Venturas is a simulated proprietary trading evaluation platform with a deterministic Trading Engine, durable PostgreSQL state, an authenticated NestJS API, background Workers and React/Vite applications.

The selected website and email domain is **propventuras.com**. See the [branding notes](docs/03-development/brand-rename.md) for what the rename covers and the historical names it retains. Domain, mailbox and hosting operation have not been verified by this local rename.

DOCS-002 describes clean local main `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187` (2026-10-11), preserving its consolidated local ancestry. Source features are not proof of public availability or production readiness. The founder reported removing website hosting while retaining the domain of the earlier brand; the Prop Venturas domain is `propventuras.com`. Current DNS, Pages and domain operation for either domain are externally unverified. Marketing source is separate from the trading backend.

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
cp .env.development.example .env
docker compose up -d propfirm-v2-postgres propfirm-v2-redis
```

Review the local environment and explicitly prepare/apply the schema as described in [local setup](docs/03-development/local-setup.md), then run `pnpm dev`. Default operational ports are web 3000, Admin 3001, Support 3002, API 4000 and Engine 4100; PostgreSQL/Redis are local 5433/6380. The protected [same-origin guide](deploy/SAME-ORIGIN-API.md) explains cookie/API/realtime routing; dev servers alone do not configure it.

Marketing runs independently with `pnpm --filter @propfirm/marketing dev` on port 4174. Its [README](apps/marketing/README.md) covers static build/preview.

## Product and financial authority

Prop Venturas sells rolling weekly subscriptions for two evaluation plans (PV-ROLLING-MODEL-002, implemented on branch `feature/pv-rolling-model-002`). **One-Step** (`ONE_STEP`, 12% target) and **Two-Step** (`TWO_STEP`, 6% then 6%) each offer five sizes from $10K to $200K at ten exact weekly prices from $11.99 to $119.99. A subscription is 168-hour weeks bought one to four at a time on any day, with a 2% daily drawdown from verified end-of-day equity, a 4% trailing maximum drawdown with no lock and inclusive **35% consistency**. The [rolling model policy](docs/01-product/rolling-model-policy.md) is the single current-policy page; [evaluation rules](docs/01-product/evaluation-rules.md), [funded rules](docs/01-product/funded-rules.md) and the [business model](docs/01-product/business-model.md) carry the same numbers.

Funded accounts need a separately purchased subscription (evaluation time does not transfer), keep a static 98% floor and allow [payout requests](docs/07-commerce/payout-processing.md) every day once the realized balance reaches 102% of original principal. Trader shares are 60%, 70%, 80%, 90%, then 100% by PAID count; payouts 1 to 5 settle all eligible profit and payout 6 onward may be partial from 2% of principal; an authorized Admin Proceed releases the post-request trading hold. Accounts close permanently after 240 hours unpaid past expiry or 240 hours without a qualifying trade event. Evaluation bots are permitted by their snapshot; Universal funded bots are disallowed by theirs. Financial decisions and text retain Decimal/NUMERIC string authority. AI coaching/support/analysis is [planned](docs/11-roadmap/future-ai-roadmap.md). The cutover, legacy-code removal and release verification are still in progress; nothing here claims public availability or production readiness.

**PAYMENTS — NOWPAYMENTS IS THE PAYMENT PROVIDER (PLISIO RETIRED) / PRODUCTION OPERATION NOT VERIFIED.** Begin payment work with the [NOWPayments integration](docs/07-commerce/nowpayments-integration.md), [payment security](docs/09-security/payment-security.md) and [order fulfillment](docs/07-commerce/order-fulfillment.md). The [Plisio specification](docs/07-commerce/plisio-integration.md) and [BTCPay history](docs/07-commerce/payment-provider-history.md) are historical. Incoming payments do not send funded payouts or refunds.

Release material for this program: [operator runbook](docs/08-infrastructure/rolling-model-operator-runbook.md), [release runbook](docs/08-infrastructure/rolling-model-release-runbook.md) and [release notes](docs/10-reference/rolling-model-release-notes.md).

## Verification and contribution

Use `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm db:check`, `pnpm test` and isolated DB integration as appropriate. [The testing guide](docs/03-development/testing-guide.md) distinguishes source, focused tests, repository gates and production proof; documentation requires an explicit Prettier ignore override.

Follow [the bounded review/Git workflow](docs/03-development/development-workflow.md). Preserve user changes and purchased history. DOCS-001 is integrated into the source baseline; DOCS-002 remains unstaged/uncommitted on `task/docs-002-rebuild-delivery` pending Antigravity post-review and CTO acceptance. No commit/push/merge/deploy is authorized. Future publication can trigger connected CI/preview/production automation if it remains configured; external hosting state has not been verified.

See [current state](docs/11-roadmap/current-state.md), [migration history](docs/10-reference/changelog.md), [the complete old-to-new migration matrix](docs/10-reference/documentation-inventory.md) and [the DOCS-002 handoff](docs/10-reference/docs-002-implementation-report.md). The [DOCS-001 handoff](docs/10-reference/docs-001-implementation-report.md) remains a dated historical record.

Protected records: [third-party notices](THIRD_PARTY_NOTICES.md), [release audit](PropFirm-V2-Release-CI-Test-Reliability-Audit.docx), [same-origin deployment guide](deploy/SAME-ORIGIN-API.md).
