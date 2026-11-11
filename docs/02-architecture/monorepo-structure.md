# Monorepo structure

**Status:** pnpm workspaces with Turborepo; all current browser apps use React, TypeScript and Vite. `NEXT_PUBLIC_*` configuration names do not imply Next.js.

| Path                                            | Responsibility                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| [apps/marketing](../../apps/marketing/)         | Static public site and prerender/verification scripts                       |
| [apps/web](../../apps/web/)                     | Trader UI, terminal, history, analytics, commerce, KYC, support             |
| [apps/admin](../../apps/admin/)                 | Authorized operations and governance UI                                     |
| [apps/support](../../apps/support/)             | Agent queues/tickets and restricted competition views                       |
| [apps/api](../../apps/api/)                     | NestJS HTTP API and business lifecycle persistence                          |
| [apps/engine](../../apps/engine/)               | Authoritative trading runtime, execution, market data and risk              |
| [apps/worker](../../apps/worker/)               | Scheduled jobs and durable event consumers                                  |
| [packages/shared](../../packages/shared/)       | Decimal, identity, time, product/competition and auth primitives            |
| [packages/contracts](../../packages/contracts/) | Public API/trading DTOs, schemas and error catalog                          |
| [packages/config](../../packages/config/)       | Runtime/public/database-tooling configuration validation                    |
| [packages/database](../../packages/database/)   | Drizzle schemas, SQL migrations, transactions and test utilities            |
| [packages/providers](../../packages/providers/) | BiQuote/mock market data and NOWPayments/mock incoming payment adapters          |
| [packages/ui](../../packages/ui/)               | Shared shadcn-style primitives, tokens, theme and brand                     |
| [tests](../../tests/)                           | Import boundaries and cross-application qualification integration harnesses |
| [deploy](../../deploy/)                         | Same-origin guide, Caddy configuration and realtime environment example     |

## Versions and builds

The [root manifest](../../package.json) pins pnpm 11.24.0 and accepts Node `^20.19.0 || ^22.13.0 || >=24.0.0`. CI selects Node 22. Browser manifests pin React 19.3.0 and React Router 7.18.3; trader/admin charts use Recharts 3.8.0, and terminal candles use Lightweight Charts 5.2.1.

Manifest ranges include NestJS 11, TypeScript ^5.7.3 and Drizzle ORM ^0.45.2. Browser manifests pin Vite 7.3.6; the shared package declares Decimal.js ^10.6.0. Exact resolved versions live in the [lockfile](../../pnpm-lock.yaml); a declared range is not the installed version.

Workspace imports resolve package export maps. Backend packages build to `dist`; UI exports include source. Turbo's `^build` dependencies matter when a test composes built contracts or cross-application artifacts. A missing or stale built export should be diagnosed before rewriting feature code.

Read [local setup](../03-development/local-setup.md) and [testing](../03-development/testing-guide.md). No packages or dependencies were changed by DOCS-001.
