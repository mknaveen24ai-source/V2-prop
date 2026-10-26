# Admin dashboard

**Status:** implemented source control plane. Every action remains subject to backend permissions and its route-specific security/lifecycle requirements.

## Actual surfaces

[Admin routing](../../apps/admin/src/app/app.tsx) defines login/invitation, overview, traders/detail, accounts/detail, payments/reviews, security, inventory, challenge review queue/detail, KYC queue/detail (sanctions/PEP attestation form, restricted-country, Ukraine region and age flags), legal documents (policy drafts and publishing), funded activation, payouts, bundles, weekly tier analytics, analytics, system health, audit, Admin users, governance, break-glass/balance and competitions/detail.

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

Legacy product management and rule publication have been removed. [Weekly tier analytics](../../apps/admin/src/routes/weekly-tier-analytics-route.tsx) shows the five current weekly products and their outcomes. Current evaluation trading is permitted through news. Challenge review counts label retained news warnings and violations as historical. Funded policy is a global `[T−3m,T+3m)` operational restriction, with no disciplinary strikes; manual Admin unlock does not bypass its separate PostgreSQL guard.

[/news-calendar](../../apps/admin/src/routes/news-calendar-route.tsx) provides Monday-to-Monday UTC weeks, exact timestamps, HIGH blackout previews, versioned drafts, one-person review/confirmation, scoped reauthentication, corrections/cancellations, immutable publication/draft history and upcoming published events. API permissions are `NEWS_CALENDAR_READ` and `NEWS_CALENDAR_MANAGE`; existing Admin cookies, CSRF and reauthentication remain in use. No automatic imports or invented event times are supplied. Missing publication allows otherwise eligible funded trading and creates no missing-week alert. See [manual authority](../04-backend/manual-news-calendar.md).
