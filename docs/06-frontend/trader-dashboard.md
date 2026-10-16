# Trader application and analytics

P0-BR-002 displays the API's current 35% One-Step consistency threshold. The payout workspace displays `minimumGrossAmount` and the PAID-count tier from eligibility; `minimumMet=false` disables submission and explains the original-size 2% threshold. The browser does not calculate the financial minimum or payout share. See [current policy and verification](../10-reference/p0-br-002-implementation-report.md).

**Status:** React 19.3.0, React Router 7.18.3 and Vite application with source routes and component tests. Public backend availability and current browser QA are not verified by DOCS-001.

## Routing and data

[App routing](../../apps/web/src/app/app.tsx) includes public/auth routes and `/app`, profile/security, support tickets, trading, trade history, analytics, challenge catalog/checkout, bundles, KYC, funded, payouts and competition detail/leaderboard routes. Route existence does not prove a screen is publicly deployed.

[API client](../../apps/web/src/lib/api-client.ts) uses credentialed browser requests and existing CSRF/session handling. [Trader APIs](../../apps/web/src/lib/) parse actual response contracts. Account progress and dashboard values are server-provided decimal strings, including current/target equity and purchased consistency limit.

## Trade history and analytics

One CLOSED position is one historical trade. Partial closes and opening/closing costs belong to its execution lineage; executions are aggregated before metrics. Backend ownership checks occur before reads, and execution joins retain position plus account scope.

[Trade history persistence](../../apps/api/src/modules/trading/infrastructure/trade-history-read.persistence.ts) and [analytics persistence](../../apps/api/src/modules/trading/infrastructure/trader-analytics-read.persistence.ts) preserve NUMERIC text. Frontend formatting uses [decimal display](../../apps/web/src/lib/decimal-display.ts); [chart adapter](../../apps/web/src/lib/chart-adapter.ts) provides display-only finite coordinates for Recharts. Never calculate financial totals/text from plotted rounded values.

Filtering/account switches use request cancellation/stale-result safeguards in their route implementation. Errors must be visible, and missing metrics stay missing rather than becoming fabricated zeros. Exact accessible data tables complement charts.

## UI changes and validation

Reuse shared primitives and theme tokens. Keep loading, empty, error, session-ended and pending states; test keyboard focus, narrow screens, long exact values and both themes. Financial mutations retain confirmation, duplicate prevention, stable uncertain-retry keys and authoritative refresh.

The web package exposes `dev`, `build`, `test`, `typecheck` and `lint`. Component/API parser tests exist; DOCS-001 did not run a browser or change UI code.

Related: [terminal](trading-terminal.md), [design system](design-system.md), [API overview](../04-backend/api-overview.md).

## Current news policy display

Evaluation product cards state that trading through HIGH-impact events and speeches is allowed without news strikes. Old snapshot news values remain historical metadata. The funded terminal explains the global six-minute blackout, cancellation of working entries, genuine-price automatic closes and continued entry restrictions during incomplete reconciliation. Account status and financial eligibility remain server authority; no browser timer authorizes entry. See [terminal](trading-terminal.md).
