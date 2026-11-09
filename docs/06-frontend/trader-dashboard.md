# Trader application and analytics

The trader app displays server-provided policy values only. The payout workspace shows the rolling eligibility from the API (balance threshold, `eligibleGrossAmount`, `minimumGrossAmount`, settlement mode FULL or PARTIAL, PAID-count tier) and the browser never calculates the financial minimum, tier or net amount. Policy: [rolling model policy](../01-product/rolling-model-policy.md).

**Status:** React 19.3.0, React Router 7.18.3 and Vite application with source routes and component tests, described against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. The rolling interfaces below are implemented in source with UI-fixture tests; they were not exercised against a live API or a browser, and public backend availability is not verified.

## Routing and data

[App routing](../../apps/web/src/app/app.tsx) includes public/auth routes and `/app`, profile/security, support tickets, trading, trade history, analytics, challenge catalog and per-product checkout (`/app/challenges/:productId/checkout`), weekly subscriptions (`/app/subscriptions`), affiliates (`/app/affiliates`), payment status (`/app/checkouts/:checkoutId`, `/app/billing/payments/:paymentId`), KYC, funded, payouts and competition detail/leaderboard routes (`/app/bundles` redirects to the catalog). Route existence does not prove a screen is publicly deployed.

[API client](../../apps/web/src/lib/api-client.ts) uses credentialed browser requests and existing CSRF/session handling. [Trader APIs](../../apps/web/src/lib/) parse actual response contracts. Account progress and dashboard values are server-provided decimal strings, including current/target equity and purchased consistency limit.

## Trade history and analytics

One CLOSED position is one historical trade. Partial closes and opening/closing costs belong to its execution lineage; executions are aggregated before metrics. Backend ownership checks occur before reads, and execution joins retain position plus account scope.

[Trade history persistence](../../apps/api/src/modules/trading/infrastructure/trade-history-read.persistence.ts) and [analytics persistence](../../apps/api/src/modules/trading/infrastructure/trader-analytics-read.persistence.ts) preserve NUMERIC text. Frontend formatting uses [decimal display](../../apps/web/src/lib/decimal-display.ts); [chart adapter](../../apps/web/src/lib/chart-adapter.ts) provides display-only finite coordinates for Recharts. Never calculate financial totals/text from plotted rounded values.

Filtering/account switches use request cancellation/stale-result safeguards in their route implementation. Errors must be visible, and missing metrics stay missing rather than becoming fabricated zeros. Exact accessible data tables complement charts.

## UI changes and validation

Reuse shared primitives and theme tokens. Keep loading, empty, error, session-ended and pending states; test keyboard focus, narrow screens, long exact values and both themes. Financial mutations retain confirmation, duplicate prevention, stable uncertain-retry keys and authoritative refresh.

The web package exposes `dev`, `build`, `test`, `typecheck` and `lint`. Component/API parser tests exist; DOCS-001 did not run a browser or change UI code.

Related: [terminal](trading-terminal.md), [design system](design-system.md), [API overview](../04-backend/api-overview.md).

## Rolling subscription, timers and affiliate screens

- **Lifecycle timers** ([`account-lifecycle-panel.tsx`](../../apps/web/src/components/account-lifecycle-panel.tsx), full panel on funded and compact strip on the dashboard and terminal): subscription deadline and 240-hour inactivity deadline with the exact UTC instant, a `DD:HH:MM:SS` countdown, and a sr-only severity announcement. Deadlines are server UTC from `GET /api/v1/trading/account-lifecycles` (batch) and `GET /api/v1/trading/accounts/:accountId/lifecycle`. The browser only counts down from a conservative monotonic anchor (latency is shown as uncertainty and never added to the remaining time), re-anchors on visibility, focus or reconnect, refetches once when a deadline reaches zero (shown as "confirming"), labels stale data and removes the renewal link on a terminal account. Warnings: subscription under 24 hours, inactivity under 48 hours (urgent under 24).
- **Subscriptions** (`/app/subscriptions`, [`rolling-billing-view.tsx`](../../apps/web/src/components/rolling-billing-view.tsx)): immutable quote, estimated versus committed coverage, held receipts and payment history; legacy calendar rows appear only under a "Historical calendar billing" heading.
- **Checkout and renewal** ([`rolling-checkout-panel.tsx`](../../apps/web/src/components/rolling-checkout-panel.tsx), used by the weekly checkout, subscriptions and funded routes): 1 to 4 weeks, quote bound to the exact selection, `expectedNetAmount`, a stable retry key scoped to every body field, stale quote refused, no optimistic success. Affiliate and coupon codes show only the server discount and net. Paid Funded activation shows the invoice amount only on the invoice (no pre-invoice funded quote endpoint exists).
- **Capability gate:** the panels render a rolling action only when the server capability read (`GET /api/v1/billing/capabilities`) answered `phase: "LIVE"` and the specific flag (`rollingSale`, `fundedActivation`, `affiliateWithdrawals`) is true; before the answer, on a failed read, or in PREPARING or FROZEN the action stays unavailable (fail closed). No client flag grants a capability **[RV: cutover in Phase 9]**.
- **Payouts** (`/app/payouts`): exact `eligibleGrossAmount` prefill that is read-only while the payout must take all profit (payouts 1 to 5), the 2% minimum shown for later partial payouts, and a Proceed-held notice explaining that PAID, REJECTED and CANCELLED do not unlock trading.
- **Affiliates** (`/app/affiliates`, [`rolling-affiliate-view.tsx`](../../apps/web/src/components/rolling-affiliate-view.tsx)): lifetime tier and renewals, next threshold, protected 40% and 10% rates, available, reserved, paid and recognized amounts, commission events with their net basis, the withdrawal list with a safe `SEND_UNKNOWN` state (no retry or send control) and a withdrawal form with a $100.00 minimum display (the server decides).

Implemented here: the screens above. Staged or absent: a trader phase and account lineage selector, a pre-invoice Funded quote, and coupon entry for rolling coupons beyond the issue-time pricing described in [checkout](../07-commerce/checkout-bundles.md). Phase 8 reports: `output/pv-rolling-model-002/phase8/reports/WEB.md`.

## Current news policy display

Evaluation product cards state that trading through HIGH-impact events and speeches is allowed without news strikes. Old snapshot news values remain historical metadata. The funded terminal explains the global six-minute blackout, cancellation of working entries, genuine-price automatic closes and continued entry restrictions during incomplete reconciliation. Account status and financial eligibility remain server authority; no browser timer authorizes entry. See [terminal](trading-terminal.md).
