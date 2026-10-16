# Admin dashboard

**Status:** implemented source control plane. Every action remains subject to backend permissions and its route-specific security/lifecycle requirements.

## Actual surfaces

[Admin routing](../../apps/admin/src/app/app.tsx) defines login/invitation, overview, traders/detail, accounts/detail, payments/reviews, security, products, inventory, challenge review queue/detail, KYC queue/detail, funded activation, payouts, bundles, model analytics, analytics, system health, audit, Admin users, governance, break-glass/balance and competitions/detail.

Analytics covers users, challenge sales, funded accounts, payouts, affiliates and coupons with exact server metrics, Recharts projections, accessible values and CSV. A chart number is display-only. CONFIRMED payment settlement, not invoice creation, contributes to settled sales; gross sales must not be labelled profit.

System health separates runtime/provider diagnostics, historical payments and durable queue/state indicators. Plisio payment operations expose invoice-family/callback/reconciliation evidence, permissioned review/reconcile/retry and manual inventory handling as described in [payment processing](../07-commerce/payment-processing.md). Funded payout paid-recording uses a separate manual evidence pathway. A healthy Admin API request cannot prove merchant approval, Engine feed freshness, recoverability or a released deployment.

## Authorized operations

Account lock/unlock is audited, CSRF-protected and idempotent. Unlock can release an Admin-origin lock only when durable lifecycle/breach guards allow it. Neither action erases positions, orders or money.

Challenge review freezes purchased-rule/settlement/flatness evidence. Funded activation includes KYC/capacity checks and a reason dialog. Payment review/fulfillment retains late-payment inventory semantics. Payout transitions and PAID recording require the selected proof/reauth/version gates.

Governance/four-eyes and break-glass controls are server rules. Deletion preview provides dependency/impact evidence; it is not an implemented erasure action. Bulk financial/lifecycle mutation is not established by this UI.

## Sources and validation

[Admin routes](../../apps/admin/src/routes/), [permissions](../../apps/api/src/modules/auth/admin/admin-permissions.ts), [insights](../../apps/api/src/modules/admin-insights/), [account operations](../../apps/api/src/modules/account-operations/) and [governance](../../apps/api/src/modules/admin-governance/) define scope.

Admin UI and API/PostgreSQL tests exist. DOCS-001 did not rerun those gates or use privileged live actions. Keep reason, typed confirmation, reauth, pending/error and refresh behavior when changing these views.

Related: [authorization](../04-backend/authorization.md), [monitoring](../08-infrastructure/monitoring.md), [design system](design-system.md).

## Consolidated metric evidence navigation

The existing six-domain AnalyticsDashboard is retained. Metric ledger links now open `/analytics/metrics/:metricId` with the resolved UTC `from`/`to` window and domain in the URL. Evidence views display exact server values, definitions, exclusions, mapped daily series and trading-symbol context, related measures and vetted source-module links. Missing metrics, empty data, failures and retry remain explicit. The same authenticated Admin shell and existing API `ANALYTICS_READ` authority apply; no new permission or frontend financial formula is introduced. Source: [navigation](../../apps/admin/src/lib/analytics-navigation.ts), [metric view](../../apps/admin/src/routes/analytics-metric-route.tsx) and [combined tests](../../apps/admin/src/test/analytics-route.test.tsx).

## NEWS-RULES-001 product and operational evidence

[Products](../../apps/admin/src/routes/products-route.tsx) identifies evaluation news terms as inactive historical metadata and removes their editable news-window/strike controls. Current evaluation trading is permitted through news. Challenge review counts label retained news warnings and violations as historical. Funded policy is a global `[T−3m,T+3m)` operational restriction, with no disciplinary strikes; manual Admin unlock does not bypass its separate PostgreSQL guard.

Operational review uses `calendar_authority`, `calendar_sync_runs`, `economic_event_revisions`, `funded_news_restrictions`, `funded_news_intents` and `funded_news_attempts`, correlated with normal execution and balance-journal evidence. Engine/Worker reporters expose aggregate unavailable-calendar and pending-news-work signals. A dedicated Admin news-audit screen is not implemented; inspect authorized operational evidence through approved database procedures, without treating existing generic audit screens as a new news view.
