# Prop Venturas trader, admin and support blueprint

Created: 2026-10-23, Asia/Kolkata. Status: **PLANNED — implementation not started** (original plan; see the 2026-11-08 note below).

**2026-11-08 note (PV-ROLLING-MODEL-002):** commercial assumptions in this plan follow the [rolling model policy](../docs/01-product/rolling-model-policy.md): rolling 168-hour subscriptions bought any day for one to four weeks (W1), expiry liquidation without a 3× fee (W2), 240-hour inactivity (W3) and approved rolling campaigns with no calendar period or free Funded activation. The plan describes no new commercial expansion. Where the text below names the earlier Monday period, a 48-hour campaign window, weekend payment window or funded unlock purpose, that text is retired.

## Objective and interpretation

Design one coherent prop-firm platform with a trader dashboard, trading terminal, performance analytics, challenges, competitions, direct manual KYC, full permissioned admin operations and customer/staff support experiences. Complete and improve the existing React/Vite applications and deterministic backend services. This is a construction plan, not a fresh platform rewrite or a claim of production readiness.

“Direct KYC, no third party” means evidence stays within Prop Venturas-controlled infrastructure and authorized staff review it inside the admin panel. No external identity-verification vendor, hosted OCR, face recognition or automated approval is introduced. Manual selfie review is not automated liveness verification. “Close” is interpreted as close a position or flatten an account; permanent account closure is a separate policy/lifecycle operation. These assumptions can be amended without restarting unrelated work.

“All admin controls” means a permissioned operational surface for the capabilities inventoried below. It does not mean arbitrary database writes, editing historical trades, changing prices/P&L, bypassing risk, deleting evidence or impersonating a trader.

## Verified planning baseline

- Root `/home/prime24/prop firm`; branch `main`; inspected HEAD `f4156eeac5a9272e31cadd089ac0ac6075db94ef`.
- A later read-only status check also showed concurrent untracked `tools/test-harness/vitest.config.ts`; it was not created or modified by this task and remains outside scope.
- Existing modified files: `AUDIT_REPORT.md`, `FIX_PROGRESS.md`, `security-tests/stack.mjs`. Existing untracked directories include `.ecc/` and `plans/`. Index was empty. Preserve all this work.
- Git and GitHub CLI are installed; CLI authentication succeeded. Origin is `git@github.com:mknaveen24ai-source/V2-prop.git`; local default ref is `origin/main`. Remote HEAD, CI, deployment and live service state were not checked. No fetch/pull was run.
- Scope is a large cross-system roadmap. Discovery would start with focused 4,000-token queries and expand only for missing relationships. The required Graphify provenance command returned `STALE OR DIFFERENT GRAPH: head, source_sha256, exclusion_sha256`. Actual source inspection replaced graph queries; no refresh or external graph analysis ran.
- Existing [dashboard-only plan](prop-venturas-trader-dashboard.md) remains intact. Its confirmed layout intent can supply Step 03, after reconciling current source. It does not authorize parallel duplicate dashboard edits. This broader plan adds terminal, commerce, KYC, admin and support work.
- Primary evidence: [Trader routes](../apps/web/src/app/app.tsx), [Admin routes](../apps/admin/src/app/app.tsx), [Support routes](../apps/support/src/app/app.tsx), [Admin permissions](../apps/api/src/modules/auth/admin/admin-permissions.ts), [account operations](../apps/api/src/modules/account-operations/account-operations.controller.ts), [balance API](../apps/api/src/modules/admin-governance/admin-balance.service.ts), [balance Engine](../apps/engine/src/modules/orders/application/admin-balance-adjustment-service.ts), [KYC policy](../apps/api/src/modules/compliance/domain/kyc-policy.ts), [KYC persistence](../apps/api/src/modules/compliance/infrastructure/drizzle-kyc-service.ts), [coupon controller](../apps/api/src/modules/coupons/admin-coupon.controller.ts), [coupon schema](../apps/api/src/modules/coupons/coupon.schemas.ts).
- This inspection establishes reachable routes and selected contracts/guards, not exhaustive correctness. Application tests, browser QA, database checks and runtime checks were not executed for this planning task. Historical audit findings are not assumed current.

## Product structure and page design

### Shared design language

Use the existing `packages/ui` components, typography, spacing and theme tokens. Trader screens retain the charcoal/neutral dark palette and restrained green accent; support and admin prioritize readable dense lists. Preserve light mode. Red denotes a destructive outcome, amber a pending/held state; always pair color with text. No new UI framework or chart library is necessary.

Every workspace has a stable page title, context, primary action, filters, content and explicit loading/empty/error/session-expired states. Financial values use exact server Decimal strings and tabular digits; chart coordinates may use numbers. Missing metrics display “Unavailable”, never zero. Timestamp labels identify timezone; authoritative billing/risk/competition boundaries remain UTC. Show data freshness when supported by the contract.

Use desktop split panes and mobile stacked screens. At 360/390/768/1280/1440px and 200% zoom, controls remain usable, values wrap sensibly and only intentional tables scroll horizontally. Preserve mobile Sheet focus, keyboard traversal, reduced motion and existing desktop sidebar behavior. Persistent navigation must not remount the trading terminal or duplicate sockets.

### Trader workspace

Navigation groups: **Trade** (Overview, Terminal, History, Analytics), **Accounts** (Challenges, Subscriptions, Funded, Payouts), **Community** (Competitions, Affiliates), **Help & identity** (KYC, Support, Profile/Security). Preserve existing URLs; labels can improve without replacing working routes.

| Screen and existing route                    | Proposed composition and actions                                                                                                                                                                      | Backend/data owner                                     |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Overview `/app`                              | Selected-account identity and phase; balance/equity; exact risk buffers and qualification holds; next eligible action; challenge collection; recent activity only if backed by an existing read model | Trader/challenge reads; Engine-derived financial state |
| Terminal `/app/trading`                      | Context and connection status; watchlist; candle chart; order ticket; positions/working orders/executions tabs; explicit partial/full close and cancel confirmations                                  | Trading API to Engine; realtime reconciliation         |
| History `/app/trade-history`                 | Account, date and symbol filters; exact closed-position table; execution/cost detail                                                                                                                  | Trading history persistence                            |
| Analytics `/app/analytics`                   | Date/account filters; net realized P&L, trade count and supported metrics; equity/P&L chart; activity and symbol breakdown; accessible exact table; clear exclusion of balance corrections            | Trader analytics read model                            |
| Challenges `/app/challenges` and `/app`      | Catalog with current server price/rules/availability; my purchased attempts and phase progress; checkout coupon, payment status and renewal context                                                   | Commerce, challenges, weekly billing                   |
| Subscriptions `/app/subscriptions`           | Current plan, UTC renewal window, payment/expiry state, next permitted action and history                                                                                                             | Billing; browser timers never determine eligibility    |
| Competitions `/app/competitions`             | Upcoming/live/completed tabs; detail with rules/prizes and join eligibility; leaderboard with rank basis and refresh timestamp                                                                        | Competition service; reward/payout workflows           |
| KYC `/app/kyc`                               | Required status, identity form, three evidence uploads, review summary, submission receipt, correction instructions and status timeline                                                               | Compliance service; direct private storage             |
| Funded/payouts `/app/funded`, `/app/payouts` | Activation prerequisites, server eligibility, minimum/split/fees and payout history; explicit confirmation                                                                                            | Funded/payout services                                 |
| Support `/app/support`                       | Category help cards, ticket filters and status list; “Create ticket”; ticket conversation with account/payment reference                                                                              | Trader support API                                     |
| Profile/security/affiliates                  | Preserve working routes, exact affiliate values and session/security controls; use the shared navigation                                                                                              | Existing corresponding modules                         |

Conceptual terminal wireframe (labels are layout, not sample financial data):

```text
Account / phase / restrictions        Balance / equity / risk      Connection
Watchlist          Candle chart + timeframe                       Order ticket
                   Symbol, bid/ask and quote freshness           Side / size
                                                                 SL / TP / submit
Positions | Working orders | Executions     Action status / refresh
```

On mobile: context and restrictions, chart, order-ticket tab, positions/orders. Never hide a risk restriction behind the trading form. Accepted is not filled; a lost response remains pending/unknown until reconciled.

### Admin workspace and control inventory

Organize navigation around **Operations**, **Review queues**, **Commercial**, **Insights**, **Security & governance**. Account detail becomes the operational center: identity/status, balances/risk, positions/orders, ledger, lifecycle and audit. Dangerous controls live in a dedicated action drawer with prerequisites, reason, confirmation and result evidence.

“Existing” below means source route/controller present; end-to-end correctness still requires validation. A new capability must be explicitly marked proposed in both implementation and product copy until implemented.

| Control group                    | Required surface and behavior                                                                                          | Current evidence / intended treatment                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Traders                          | Search, detail, owned accounts, payments, cases and support references                                                 | Existing `/traders`; permissioned read context, no password/secret disclosure                               |
| Account operations               | Detail, lock/unlock, positions/orders/ledger, deletion-impact preview                                                  | Existing `/accounts`; locking is distinct from flattening; deletion preview is not erasure                  |
| Increase/decrease balance        | Preview before/after/delta; immutable reason/reference; approval, reauth and ledger receipt                            | Existing break-glass balance path; funded-flat restrictions below remain mandatory                          |
| Close position / flatten account | Select position or explicit account; preview affected exposure; approval; durable command status with per-item results | Proposed admin workflow; inspected account controller exposes lock/unlock/preview, not admin position-close |
| Challenges                       | Review queue, rule/evidence detail and approve/reject via current lifecycle; no manual “pass” override                 | Existing challenge review routes; preserve frozen evidence and qualification guards                         |
| Funded activation                | KYC/capacity/rule prerequisites and activation result                                                                  | Existing `/funded`                                                                                          |
| KYC operations                   | Queue/claim or start review, authorized document viewer, approve/reject/request corrections                            | Existing `/kyc`; no support-agent document access                                                           |
| Payments                         | Review/reconcile/retry, immutable invoice/callback/fulfillment evidence                                                | Existing payment review routes; do not make “mark paid” an unsupported incoming-payment shortcut            |
| Weekly billing                   | Subscriptions, renewal/payment evidence, delinquency/expiry and supported operator actions                             | Existing `/billing`; no invented cancel/refund/reset operations                                             |
| Coupons                          | Create draft, edit version, estimate, activate/deactivate, duplicate, redemption/audit history                         | Existing `/coupons`; actual coupon policy retained                                                          |
| Inventory/bundles                | Capacity/availability and supported inventory changes; bundle order evidence                                           | Existing routes; no resurrection of retired product-rule editor                                             |
| Payouts                          | Review/approve/reject and paid-recording with current proof/version/reauth gates                                       | Existing `/payouts`; external settlement evidence required                                                  |
| Competitions                     | Creation/detail, scheduling/lifecycle, participants/disqualification and reward evidence only as supported             | Existing routes; no arbitrary rank editing or duplicate rewards                                             |
| News/risk                        | Manual calendar drafts/publication/correction; current risk holds and safe resolution                                  | Existing news route and risk-hold permissions/modules; discover any missing risk-hold navigation            |
| Analytics                        | Users/sales/funded/payouts/affiliates/coupons, weekly tiers, metric definitions and drilldown                          | Existing analytics; confirmed sales are not profit; adjustments are not trading returns                     |
| System health                    | Engine readiness/quotes, worker queues/retries, payment reconciliation and observable incidents                        | Existing route; one HTTP success does not mean whole-platform health                                        |
| Audit/governance                 | Actor/target/time/reason/correlation/result; proposals/decisions; break-glass/order halt                               | Existing routes; append-only evidence, no audit-delete button                                               |
| Staff access                     | Invite, permission grant/revoke, disable/enable, session revoke and security setup                                     | Existing admin governance routes; Support team/queue administration requires a separate source gap check    |
| Retention/export/closure         | Permissioned export only where supported; data-retention and permanent closure policies                                | Policy-dependent gaps; no arbitrary erasure or bulk financial mutations in this plan                        |

Functional role bundles are a proposed UI grouping, not new database roles: Operations, Finance, Compliance, Support, Read-only analyst. Map them to existing `ADMIN` permissions; `SUPER_ADMIN` remains a privileged separate role, and Support has its own authentication surface. Coupon reads/mutations currently use `PRODUCTS_READ`/`PRODUCTS_MANAGE`, not invented coupon permission keys. Balance operations require Super Admin plus current privileged-action checks. Any new permission requires a reviewed migration/assignment plan with default denial.

Conceptual admin account page:

```text
Trader > Account ID / purpose / lifecycle               Actions
Balance | Equity | Risk availability | Restrictions
Overview | Positions/orders | Ledger | Lifecycle | Audit
Evidence table                                         Action drawer
                                                       Scope + consequences
                                                       Reason + approval
                                                       Confirm / result
```

### Direct KYC design

Preserve the existing states: `NOT_REQUIRED` is a read state; persisted flow is `REQUIRED → SUBMITTED → UNDER_REVIEW → APPROVED / REJECTED / RESUBMISSION_REQUIRED`. Only REQUIRED and RESUBMISSION_REQUIRED accept a submission. No frontend creates eligibility or silently reopens REJECTED.

The existing contract requires identity/contact details and exactly three documents: GOVERNMENT_ID, SELFIE and PROOF_OF_ADDRESS; supported content types are JPEG, PNG and PDF. UI displays the actual size limits from the upload contract. Keep unsent document bytes out of localStorage and analytics. Clear previews/object URLs on cancel, account change and sign-out. The current body transport is base64; do not silently replace it with multipart or external signed uploads.

Admin review uses a list/detail split: case history and document viewer on the left; evidence checklist, internal reason, customer-safe reason and correction instructions on the right. Expected-version conflicts force refresh. Documents are served through authenticated, session-bound, short-lived access; do not embed permanent public URLs. Internal reasons never reach trader responses.

Selected identity fields are encrypted in current source; private document bytes and checksums do not establish encryption at rest. Step 07 must establish an explicit first-party storage/encryption, local validation/quarantine, backup/access and retention plan before claiming document security. Existing `scan_status` is not proof of a functioning malware scanner. Fail closed on invalid/unsafe evidence; isolate PDF rendering. No statutory retention period or legal-compliance claim is invented. Production use requires the accepted operating policy and verified controls; the planning task does not access real documents.

### Support page and agent console design

Customer help page: prominent “How can we help?” heading; topic cards for Trading, Challenges/Billing, KYC/Payouts and Competitions; contextual documentation links; ticket list with status/last reply; one Create ticket action. Add search only if an actual indexed help source exists; otherwise use topic navigation. No fake live-chat badge or invented response-time promise.

New ticket form: category, subject, description and optional owned account/order/payment reference supported by schema. Sensitive KYC evidence goes through the KYC flow, not ordinary support attachments. Ticket detail: timeline, customer-visible messages, composer, current status, resolve/reopen actions when allowed. Preserve draft text in memory on retry, prevent duplicate sends and show pending/failed delivery accurately.

Agent console: queue list → filterable ticket list → conversation → contextual account/status panel. Reply and Internal note are visibly distinct modes. Claim/release/transfer/escalate/resolve/reopen obey team membership and assignment checks. Surface queue age and priority only from available fields; an SLA clock needs an approved policy. Staff can link to admin escalation; Support credentials never gain money, KYC-review or Engine authority. Do not assume mailbox sync, telephony, canned replies, attachments or notification delivery exists; each requires contract verification and a separately sized gap step if wanted.

```text
Customer: Topics / New ticket → Ticket list → Conversation + Reply
Agent:    Queues | Tickets     | Conversation + Reply/Internal note | Context
                                      Assignment / Escalation / Resolution
```

## Backend contracts and invariants

```mermaid
flowchart LR
  T[Trader UI] --> A[API: sessions, ownership, lifecycle]
  M[Admin UI] --> A
  S[Support UI] --> A
  A --> E[Engine: commands, execution, live risk]
  A --> D[(PostgreSQL: durable truth)]
  E --> D
  A --> K[Private first-party KYC storage]
  D --> W[Worker: authorized outbox consumers]
  W --> A
  E --> R[Existing realtime delivery]
  R --> T
```

This is a responsibility diagram; verify exact Worker transport per event. It does not authorize app-to-app source imports or imply every worker calls HTTP.

1. Browser → credentialed API → authoritative service. Human roles, ownership, CSRF, reauth, session revocation and per-resource permissions are checked server-side. Lists, details, downloads and exports all need scoping.
2. Balances/ledger/risk/eligibility remain backend Decimal/NUMERIC values. No direct balance SQL from admin controllers and no synthetic trade/price to make a correction. Preserve immutable purchased contracts, original funded size and historical provider/order/payment identities.
3. Balance execution currently permits ACTIVE USD FUNDED accounts with a matching active funded instance, proven flat/settled exposure, no working entries, valid break-glass session, approved payload and expected balance. Target must be strictly above the original funded size × 0.98 floor. Preserve all additional Engine guards and ledger pairing. The broader API preview is not proof of execution eligibility. UI needs consistent authoritative eligibility/reasons. Challenge/competition balance editing remains unavailable pending explicit capital/risk/leaderboard policy approval.
4. Proposed admin-close command uses dedicated authorization and the existing Engine close logic; never call trader routes with a forged trader identity. Engine authenticates the internal caller and validates durable operator authority/command scope. API returns command identity/status; financial effect completes only with Engine/ledger evidence.
5. Flatten semantics must be decided before implementation: proposed default is a temporary account entry restriction, cancel working entries, close the explicitly scoped live exposure with genuine executable quotes, reconcile until flat, then retain/remove the restriction according to the approved command policy. New exposure cannot race past the restriction. Quote unavailability produces a visible pending/failed state, never fabricated fills. Preserve other risk/news/breach locks. Do not auto-unlock or auto-adjust balance after closing.
6. Commands have server-bound account/actor/payload, stable retry identity, concurrency/version guards and durable result lookup. A timeout is unknown, not failure or permission to resubmit under a new key. Audit and financial effects commit consistently; replay cannot duplicate fills, credits, rewards or payouts. Bulk closes are recoverable per-item jobs, not an all-or-nothing promise.
7. Coupon rules were tied to a weekly Monday UTC period, a campaign window within a 48-hour weekend payment window and a funded-unlock purpose; those calendar and unlock assumptions are retired. Rolling campaigns (spec §9) carry no calendar period, purposes are purchase, renewal and Funded reactivation, and free Funded activation is prohibited (W1, W2). Preserve product/size/customer eligibility, budget and usage caps. Checkout preview is not a reservation or settlement. Preserve redemption concurrency, immutable invoice terms and settled-history semantics; a coupon and an affiliate code never combine, and arbitrary campaign dates are not added.
8. Challenge/funded/payout/competition changes follow their actual state machines. Preserve current 35% One-Step consistency and Universal PAID-count tiers/2% original-size gross payout minimum. This design does not redefine founder policies.
9. Expose safe error codes and reason text. No secrets, private KYC, wallet destinations or raw provider bodies in logs, client bundles, support notes or planning evidence. State-changing access is never inferred from visible buttons.

## Execution contract for every step

Each numbered package defines an intended review boundary and must be split if necessary; it is not automatic permission to implement, create a branch/PR or deploy. The current task authorizes the blueprint files only. Future execution starts by rereading [AGENTS.md](../AGENTS.md), [standards](../.agents/rules/prop-venturas-standards.md), [documentation entry](../docs/00-START-HERE.md), [workflow](../docs/03-development/development-workflow.md) and applicable frontend/architecture/security/trading/database/testing skills. Recheck Git root/HEAD/status/index/worktrees and Graphify freshness. A changed baseline requires comparison, not reset.

Default to existing `main`; no new branch/worktree unless explicitly requested. No stash/reset/clean, broad staging, unrelated fixes, migration rewrites or protected-file edits. Local implementation → scoped checks → read-only Antigravity review → CTO acceptance → separately authorized commit/push/PR/merge. Exact accepted paths/hashes and current CI identity must accompany any delivery; a blueprint reviewer is not independent implementation approval. Deployment remains separately authorized.

Before a unit starts, expand its path ownership into an exact file allowlist, record acceptance cases and verify all input contracts exist. Changes to API/Engine/database/shared contracts require the relevant service owner and tests. New schema uses additive forward migrations, reviewed rollback/disable behavior and disposable test databases. No original/shared database mutations.

All units run `git diff --check` plus explicit checks for untracked files and applicable profiles below. Commands are future instructions, NOT execution evidence:

| Profile  | Commands (from repository root)                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WEB      | `pnpm --filter @propfirm/web typecheck`; `pnpm --filter @propfirm/web lint`; `pnpm --filter @propfirm/web test`; `pnpm --filter @propfirm/web build`                 |
| ADMIN    | `pnpm --filter @propfirm/admin typecheck`; `pnpm --filter @propfirm/admin lint`; `pnpm --filter @propfirm/admin test`; `pnpm --filter @propfirm/admin build`         |
| SUPPORT  | `pnpm --filter @propfirm/support typecheck`; `pnpm --filter @propfirm/support lint`; `pnpm --filter @propfirm/support test`; `pnpm --filter @propfirm/support build` |
| API      | `pnpm --filter @propfirm/api typecheck`; `pnpm --filter @propfirm/api lint`; `pnpm --filter @propfirm/api test`                                                      |
| ENGINE   | `pnpm --filter @propfirm/engine typecheck`; `pnpm --filter @propfirm/engine lint`; `pnpm --filter @propfirm/engine test`                                             |
| BOUNDARY | `pnpm exec vitest run tests/boundaries`                                                                                                                              |
| DB       | After isolated-environment gate: `pnpm db:check`; `pnpm db:test:integration` (includes database/API/Engine/Worker and qualification integration)                     |
| DOC      | `pnpm exec prettier --check --ignore-path /dev/null plans/prop-venturas-platform-workspaces-blueprint.md plans/README.md`; verify relative source links              |

Build dependent packages in the documented order before tests that import `dist`; use [testing guide](../docs/03-development/testing-guide.md). DB profile requires a verified disposable local `_test` database and test-only environment, `APP_ENV=test`, `NODE_ENV=test`, `ALLOW_DESTRUCTIVE_TEST_DATABASE=true`, `MIGRATION_MODE=apply`, `MIGRATION_DEPLOYMENT_CONTEXT=test`, and local Redis when required. The destructive-test switch alone is not proof of an isolated target. Record sanitized target identity before execution. Never reuse production/development credentials. No migrations or services run during blueprint creation.

All UI units additionally require real rendered browser checks for loading, empty, denial, stale selection, network failure, uncertain mutation, keyboard focus, both themes and the responsive sizes above. Component mocks are not runtime/financial proof. API/Engine units add allow/deny, replay, stale version, concurrent operation and restart/recovery tests appropriate to the boundary.

A coordinator owns CI test-inventory changes in `scripts/ci/tests.mjs` and `scripts/ci/verification.test.mjs`. After any test addition/removal, measure the affected complete suite, update all affected suite/aggregate assertions from measured results and run `node --test scripts/ci/*.test.mjs`. Do not copy historical counts or wait until final release to fix earlier units. Include this scope in each unit's manifest and rollback. Integration discovery/shard coverage must still cover every test. Parallel combined-tree results do not prove an isolated unit.

## Dependency order and parallel work

Twenty-two initial work packages (01–21 plus 17a) cover three applications and sensitive backend operations. Step 01 must measure and split them into bounded, one-PR-sized review units before implementation; storage/scanning and durable close/flatten are not yet proven to fit one PR. “Strongest” identifies high-reasoning design/security/concurrency work; “default” identifies bounded implementation against accepted contracts. No estimate in weeks is credible until Step 01 identifies the actual gaps.

```mermaid
flowchart TD
  S01[01 Contracts and scope] --> S02[02 Navigation and UI seams]
  S02 --> S03[03 Trader overview]
  S02 --> S04[04 Terminal]
  S02 --> S05[05 Analytics and history]
  S02 --> S06[06 Challenges and checkout]
  S01 --> S07[07 KYC storage boundary]
  S07 --> S08[08 KYC screens]
  S02 --> S08
  S02 --> S09[09 Competitions]
  S02 --> S10[10 Account operations]
  S10 --> S11[11 Balance corrections]
  S01 --> S12[12 Admin close backend]
  S10 --> S13[13 Admin close UI]
  S12 --> S13
  S02 --> S14[14 Coupons]
  S02 --> S15[15 Billing and payment ops]
  S08 --> S16[16 Lifecycle and payouts]
  S10 --> S16
  S02 --> S17[17 Admin insights and governance navigation]
  S02 --> S17a[17a Risk holds and news controls]
  S02 --> S18[18 Customer support]
  S18 --> S19[19 Agent console]
  S02 --> S20[20 Staff and access controls]
  S03 & S04 & S05 & S06 & S09 & S11 & S13 & S14 & S15 & S16 & S17 & S17a & S19 & S20 --> S21[21 Integrated verification and handoff]
```

Parallel-ready after contracts/seams freeze: Steps 03–06, 09, 10, 14, 15, 17, 17a, 18 and 20, each with separate route/component/test files. Step 07 can run independently of Step 02; Step 12 can also start after Step 01. This is logical independence, not permission to race on shared files. Router/shell, API module registration, shared DTO exports, schema/migration numbering, lockfiles and CI-count files are coordinator-owned integration points. Freeze them first or serialize changes. Limit actual concurrency to available agents and disjoint allowlists. Steps 08 and 16 both touch KYC/lifecycle boundaries and remain ordered; 10 precedes 11 and 13. Step 20 permission registry changes must be integrated serially with 12 and 17a if any are needed.

No financial operation is implicitly sequenced by this development DAG: completing close does not authorize a balance adjustment, payout or unlock.

## Step 01 — Freeze capability contracts and policy decisions

**Status:** pending. **Tier:** strongest. **Dependencies:** none.

**Cold-start context and ownership:** Existing routes cover most requested domains; this plan is based on f4156ee, not live proof. Read the source links in the baseline and all three app routers. Own only proposed plans/platform-contracts.md and a path/acceptance manifest.

**Tasks:** Inventory each admin action from UI through controller/service/Engine or persistence, including permission, payload, version/idempotency, audit, result read and denial. Mark implemented/partial/proposed. Resolve the new admin-close permission, approval and flatten semantics; record funded-only correction restrictions and direct KYC storage policy. Freeze frontend contracts and exact ownership for following units. Map every control-inventory row to an existing verified flow or explicit follow-up; unknown backend work cannot be hidden in a UI step.

**Verification:** DOC; source-link/route/permission cross-check. No app tests needed for this document-only unit. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Every requested capability has an owner, route/contract and acceptance case. Unresolved policy blocks only its dependent unit; no fabricated endpoint. Any gap exceeding one review unit is split and added to the DAG before implementation.

**Rollback:** Revert only this unit’s proposed planning files; preserve the prior dashboard plan.

## Step 02 — Establish navigation and shared UI seams

**Status:** pending. **Tier:** default. **Dependencies:** 01.

**Cold-start context and ownership:** The three apps are React/Vite with separate authentication surfaces and existing shells. Own their shell/router/navigation integration and app-local styles; inspect packages/ui without redesigning it.

**Tasks:** Wire the agreed navigation groups to current routes. Establish reusable page headings, data-state slots and action-drawer composition through existing primitives. Keep auth/session boundaries, trader sidebar defaults and terminal socket lifetime. Add proposed admin-close UI only after its backend unit is ready; reserve the seam without an enabled unsupported action.

**Verification:** WEB + ADMIN + SUPPORT + BOUNDARY; browser navigation, keyboard, mobile Sheet and route-refresh checks. Apply the global per-unit CI and evidence rules.

**Exit criteria:** All existing routes remain reachable; no auth crossover or duplicate terminal subscription. Shared-file seams and integration ownership are frozen for parallel units.

**Rollback:** Restore only navigation/layout changes; keep original route URLs and shared component compatibility.

## Step 03 — Redesign trader overview

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Read apps/web/src/routes/trader-shell-route.tsx, components/trader-dashboard.tsx and plans/prop-venturas-trader-dashboard.md. Own dashboard-local components/styles/tests; do not run the older plan as a second concurrent project.

**Tasks:** Lead with selected challenge/account, phase, exact progress/risk and completion holds. Consolidate repeated identity/count cards; show useful next navigation actions and challenge collection. Preserve stale-request guards and current API contracts; recent activity is included only if an authoritative read exists.

**Verification:** WEB; test/trader-dashboard.test.tsx and real account-switch/empty/503 layouts. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Account identity, money and risk cannot mix across selections; nullable values stay unavailable; no invented financial calculations.

**Rollback:** Revert dashboard composition while retaining current API/session behavior.

## Step 04 — Improve terminal usability

**Status:** pending. **Tier:** strongest. **Dependencies:** 02.

**Cold-start context and ownership:** Read apps/web/src/routes/trading-terminal-route.tsx, components/trading/ and apps/api/src/modules/trading/presentation/trading.controller.ts. Own terminal-local UI/tests; Engine changes are outside this UI unit.

**Tasks:** Build the watchlist/chart/order-ticket/position-tabs layout. Preserve order types and SL/TP/partial-close behavior actually supported. Make stale quotes, restrictions, pending/unknown commands and reconciliation visible. Keep account/symbol switches from leaking old state; do not use UI timers to authorize trading.

**Verification:** WEB; terminal component/API tests and browser reconnect, rejected order, partial/full close and uncertain-response scenarios using an isolated runtime. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Every mutation has confirmation where appropriate, duplicate protection and authoritative result refresh; no accepted-as-filled display or duplicate socket.

**Rollback:** Restore terminal presentation; preserve durable orders and stable command identities.

## Step 05 — Unify trader analytics and history

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own apps/web/src/routes/analytics-route.tsx, trade-history-route.tsx, related components and tests. Read trader-analytics-read.persistence.ts and trade-history-read.persistence.ts under API trading infrastructure.

**Tasks:** Provide consistent account/date/symbol filters, exact metric definitions, accessible chart tables and execution-cost drilldown. Separate realized trade performance from cash/balance corrections; show unavailable unsupported metrics. Exports are enabled only if scoped, exact and supported; otherwise register a separate read-model step.

**Verification:** WEB; existing analytics-route and trade-history-route tests; compare displayed exact values with fixture API values, chart-only numeric conversion and timezone boundaries. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Closed positions are not double-counted as executions; no cash adjustment is mislabeled trading gain; stale results cannot overwrite new filters.

**Rollback:** Restore visual/filter changes without changing historical analytics source records.

## Step 06 — Connect challenge purchase and subscription journeys

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own trader challenge-catalog, weekly-checkout, payment-status, subscriptions, billing-payment and funded/payout navigation surfaces. Existing commercial services retain policy authority.

**Tasks:** Clarify catalog versus purchased attempts; expose current server rules, renewal windows and payment status. Make coupon validation, expired invoice, out-of-stock and retry states clear. Preserve settlement-owned fulfillment and historical purchase snapshots. Improve links to KYC/funded/payout prerequisites; do not add a new payment provider or refund path.

**Verification:** WEB; checkout/subscription parser and route tests; isolated paid/pending/expired inventory scenarios. If backend behavior changes, split a unit with API + DB. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Purchase is never marked successful from invoice creation or browser callbacks alone; eligibility and prices remain server-owned.

**Rollback:** Restore route presentation; retain invoices, redemptions, subscriptions and purchased evidence.

## Step 07 — Close direct KYC storage and document-access gaps

**Status:** pending. **Tier:** strongest. **Dependencies:** 01.

**Cold-start context and ownership:** Read API compliance infrastructure/domain, platform/http/kyc-upload-transport.ts and admin-kyc-api.controller.ts. Own a narrowly inventoried document-boundary change and its tests; schema additions need coordinator registration.

**Tasks:** Inventory current transport limits, byte validation, private storage, read-token/session binding, orphan cleanup and scan-state behavior. Implement the smallest accepted gap in first-party quarantine/encryption/access handling. Define local scanning/isolated rendering and backup/retention ownership. A larger storage migration or scanner rollout becomes a separate prerequisite unit, never an unreviewed dependency installation. Preserve base64 submission compatibility and current evidence; never rename scan_status to imply protection that is absent.

**Verification:** API + DB + BOUNDARY; KYC transport/persistence/orphan tests; owner-denial, revoked/expired viewer access, malformed/oversize payload, rollback/orphan and unsafe-document cases. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Document-read access is restricted and audited; no public/raw path leak. Encryption/quarantine/scanner controls are either tested or explicitly block production KYC. Existing documents are preserved; no automatic retention purge.

**Rollback:** Disable new uploads/viewer entry if required; preserve encrypted bytes, keys and old/new reader compatibility. No destructive down migration or deletion of evidence.

## Step 08 — Deliver trader KYC wizard and admin review workspace

**Status:** pending. **Tier:** default. **Dependencies:** 02, 07.

**Cold-start context and ownership:** Own apps/web/src/routes/kyc-route.tsx, apps/admin/src/routes/kyc-route.tsx and related app-local tests. Existing KYC schema requires identity fields plus GOVERNMENT_ID, SELFIE and PROOF_OF_ADDRESS.

**Tasks:** Implement status-first wizard, accepted file previews, submission receipt and correction flow. Build admin case history/document review with separate internal/customer reasons and expected-version conflict handling. Use existing states and authorization; do not reopen rejected cases or auto-approve from a completed form.

**Verification:** WEB + ADMIN; KYC route tests; browser rejected file, resubmission, expired viewer access and conflicting reviewer scenarios with synthetic evidence. Apply the global per-unit CI and evidence rules.

**Exit criteria:** No private bytes persist in browser storage or telemetry; customer sees only safe reasons; approval is a server decision.

**Rollback:** Restore KYC views; preserve submissions, review history and stored evidence.

## Step 09 — Complete competition navigation and operations

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own trader competition list/detail/leaderboard and admin competition routes/components/tests. Read apps/api/src/modules/competitions/ controllers and service; preserve the existing API contract.

**Tasks:** Expose upcoming/live/completed states, server eligibility, participant rules and reward progress. Improve authorized admin lifecycle and disqualification controls only where supported. Add leaderboard timestamp, stable pagination and clear ranking definitions; any backend ranking/pagination defect becomes a separate verified fix unit.

**Verification:** WEB + ADMIN; competition API/participants tests; browser pagination, already-joined, locked entry, delayed results and reward-pending states. Apply the global per-unit CI and evidence rules.

**Exit criteria:** No frontend rank/reward calculation, duplicate join, arbitrary ranking override or unsupported lifecycle transition.

**Rollback:** Restore views; retain participant, disqualification, leaderboard and reward evidence.

## Step 10 — Build the admin account operations center

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own apps/admin/src/routes/traders-route.tsx, trader-detail-route.tsx, accounts-route.tsx and account-detail-route.tsx with read-model tests. API account-operations controller already provides read, lock/unlock and deletion-preview.

**Tasks:** Organize identity, status/risk, orders/positions, ledger/lifecycle/audit and action prerequisites. Surface existing trader suspend/reactivate, session inspection and logout-all through apps/api/src/modules/users/presentation/admin-users.controller.ts, preserving their independent authorization and reason/audit requirements; do not confuse trader suspension with account locking. Reuse lock/unlock and deletion-impact preview with current authority checks. Reserve dedicated balance and close drawers via coordinator seams. Link support references only through authorized contracts.

**Verification:** ADMIN; account-operations route tests and browser lock conflict, absent permission, stale version, empty positions and long decimal cases. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Lock is never described as liquidation or cancellation; unlock never promises removal of unrelated news/breach/competition restrictions; deletion preview never deletes.

**Rollback:** Restore account presentation; preserve locks and historical records.

## Step 11 — Make funded balance corrections clear and safe

**Status:** pending. **Tier:** strongest. **Dependencies:** 10.

**Cold-start context and ownership:** Own admin balance-adjustment route/tests and the narrow API preview contract if needed. Read AdminBalanceService, privileged governance controller and Engine AdminBalanceAdjustmentService; execution is funded-flat only.

**Tasks:** Expose Increase/Decrease/Set target as clear intent while the backend owns exact target/delta calculations. Align preview eligibility with execution, showing unsupported account purpose, open positions/orders, floor and approval failures. Bind immutable approval payload, expected balance, reauth, reason/reference and stable key. Display before/delta/after with ledger receipt and unknown-response recovery. Do not broaden capital policy.

**Verification:** ADMIN + API + ENGINE + DB + BOUNDARY; governance/balance tests for credit/debit, challenge/competition denial, non-flat denial, stale preview, floor denial, expired approval/session and duplicate/concurrent execution. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Exactly one paired ledger effect; preview cannot promise a prohibited action; neither correction nor rollback resets risk floors, P&L history or qualification.

**Rollback:** Disable correction entry; preserve already-posted corrections. Financial reversal requires a separately approved compensating entry, never deleting ledger rows.

## Step 12 — Implement dedicated admin close command backend

**Status:** pending. **Tier:** strongest. **Dependencies:** 01.

**Cold-start context and ownership:** This is proposed functionality. Own dedicated API command/controller/result-read files, shared DTOs and an Engine adapter around existing position-close logic. Read trading.controller.ts, engine-trading.client.ts and Engine position-close-service.ts; coordinator owns exports/module/schema integration.

**Tasks:** Freeze dedicated permissions and policy from Step 01. Implement one-position close first with durable operator authority, reauth/approval as accepted, reason, account/position binding and idempotent result lookup. Add account-flatten orchestration only if independently small; otherwise split into 12a close and 12b recoverable flatten with their own gates. Flatten fences new exposure, cancels working entries, uses genuine quotes and records per-item outcomes; recovery must survive restart/retry without bypassing existing locks. Never impersonate the trader or accept a caller-provided fill price.

**Verification:** API + ENGINE + DB + BOUNDARY; add admin command allow/deny, actor revocation, scope mismatch, double-click, concurrent SL/TP/trader close, stale quote, pending-order race, partial result and crash/restart integration cases. Reconcile new tests into CI before this unit is deliverable. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Durable result lookup explains complete/partial/pending/failed; financial effects are idempotent and account-serialized. New-entry fencing works across restart and does not remove independent restrictions. If scope exceeds one review unit, the required split is registered before code.

**Rollback:** Disable new admin command ingress while retaining command/result readers and recovery workers until in-flight work is reconciled. Never reverse executed trades via schema rollback.

## Step 13 — Add admin close and flatten UX

**Status:** pending. **Tier:** default. **Dependencies:** 10, 12.

**Cold-start context and ownership:** Own dedicated admin close drawer/status components and tests; coordinator integrates with account detail. Consume only the accepted admin command contract; this is separate from trader close routes.

**Tasks:** Show account/position scope, volume, quote freshness, reasons, restriction policy and affected entries. Use typed confirmation for flatten, appropriate reauth/approval and an explicit progress/result view. Keep pending/partial outcomes visible and allow safe status refresh. No automatic balance adjustment, unlock or account deletion after completion.

**Verification:** ADMIN; browser cancel, denied permission, pending quote, lost response, partial flatten, completed replay and account-switch scenarios. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Button success means durable verified completion; safe retries reuse identity and scope; partial outcomes cannot appear fully flat.

**Rollback:** Hide command creation while leaving result/history views available for existing commands.

## Step 14 — Finish coupon creation and campaign management

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own apps/admin/src/routes/coupons-route.tsx, lib/coupon-api.ts and coupon route tests. API coupon schemas/controllers already cover write, estimate, activate/deactivate, duplicate, analytics, audit and redemptions.

**Tasks:** Build a clear form for code/name, fixed/percentage discount, products/sizes, purposes/renewal stage/customer scope, caps/budget and the rolling campaign validity window. Show server estimate, draft/active state and exact validation. Preserve PRODUCTS_READ/PRODUCTS_MANAGE and route-specific Super Admin/reauth behavior. Expose version conflicts and immutable redemption evidence.

**Verification:** ADMIN; coupon route/parser tests plus existing API coupon-policy and coupon-http tests. If changing redemption semantics, split a backend unit with API + DB first. Apply the global per-unit CI and evidence rules.

**Exit criteria:** No arbitrary date policy, frontend-only limit enforcement or retroactive change to settled invoice discount. Creation/activation permissions and conflicts are explicit.

**Rollback:** Restore form/UI; deactivate through an authorized audited command if needed, never erase redeemed campaigns.

## Step 15 — Consolidate billing, payments and inventory operations

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own admin billing, payment-reviews/detail, inventory and bundle route composition/tests only. Existing API commerce/billing controllers remain authority; trace individual allowed actions before exposing them.

**Tasks:** Organize queues by actionable state, show invoice/renewal/reservation/reconciliation evidence and provide existing authorized review/retry/reconcile controls. Include the existing admin-billing POST schedules operation and its allowed schedule changes, with version/security checks and UTC preview; no arbitrary retroactive renewal rewrite. Explain expiry/late payment/manual-review conditions. Preserve immutable purchased prices, provider identities and no-refund behavior. This step does not implement a new payment state machine.

**Verification:** ADMIN; payment-routes/operations tests and isolated UI fixtures for late payment, exhausted retries, inventory hold and duplicate click. Backend gaps require separate API + DB steps. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Incoming payment success is server-confirmed; retry cannot promise fulfillment; historical evidence is retained; unsupported mark-paid/refund controls are absent.

**Rollback:** Restore operator views; disable affected new navigation only and retain payments/reservations/reconciliation state.

## Step 16 — Connect challenge review, funded activation and payouts

**Status:** pending. **Tier:** strongest. **Dependencies:** 08, 10.

**Cold-start context and ownership:** Own admin challenge-reviews, funded and payouts route/test changes; existing API challenges/funded/payout services retain state machines. Read current rule snapshots and payout eligibility contracts.

**Tasks:** Present immutable qualification evidence and blockers, KYC decision linkage, funded activation prerequisites and payout review/proof workflow. Separate approval from external payment/PAID recording. Link exact audit/ledger evidence and preserve internal/customer-safe reason boundaries. Implement only UI gaps here; split any state-machine change into its own unit.

**Verification:** ADMIN; challenge-review/funded/payout tests; isolated lifecycle walkthrough through rejected/stale review, missing KYC, no capacity, minimum not met and concurrent decision. Apply the global per-unit CI and evidence rules.

**Exit criteria:** No bypass of KYC, flatness, capacity, risk or payout tier/minimum. Only PAID advances the approved payout tier; no invented settlement evidence.

**Rollback:** Restore workflow presentation; preserve decisions, funded instances and payout history.

## Step 17 — Improve admin analytics, health and audit navigation

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own admin analytics/metric, weekly-tier, system-health and audit view changes. Read admin-insights metric catalog and governance audit APIs; read-only aggregate UI is not financial authority.

**Tasks:** Provide useful domain tabs, metric definitions, exact tables and evidence drilldowns. Separate gross sales, discounts, payouts and performance; label profitability only if a complete approved definition exists. Clarify stale/unknown health, queue failures and actionable links. Surface existing governance read navigation after permission checks. Step 17a owns news and risk-hold controls, keeping financial mutations out of this analytics unit.

**Verification:** ADMIN; analytics-route/system-health/governance tests; date-boundary, absent metric, denied drilldown, unavailable Engine and exact CSV cases where supported. Apply the global per-unit CI and evidence rules.

**Exit criteria:** One green health tile cannot imply platform readiness. Cash corrections are not trading profit; no client-derived financial totals or unscoped export.

**Rollback:** Restore read-only views; never modify audit records or metric source data.

## Step 17a — Surface risk-hold resolution and verify news operations

**Status:** pending. **Tier:** strongest. **Dependencies:** 02; 01 policy/permission inventory.

**Cold-start context and ownership:** `apps/api/src/modules/risk-holds/risk-holds.controller.ts` exposes GET list/detail and POST `:id/resolve`; the current admin router has no risk-holds route. Own proposed admin risk-holds list/detail/API-client/test files and existing news-calendar route checks. Coordinator owns the new route/navigation export. Read existing risk-hold schema/service and news-calendar controller before defining UI commands.

**Tasks:** Add a scoped risk-hold queue/detail with durable evidence, expected state/version, resolution reason and result. Preserve `RISK_HOLDS_READ`, `RISK_HOLDS_RESOLVE`, CSRF, single-use `RISK_HOLD_RESOLUTION` reauth and additional Super Admin requirement for `NO_CLAIM`. Render only decisions accepted by the existing schema; resolution is not a general unlock or permission to bypass funded/news/breach restrictions. Verify the existing news-calendar draft/edit/review/publish/correct/cancel history flow and expose any missing navigation without redefining blackout policy. If a news mutation defect needs backend work, register 17b as a prerequisite to acceptance with an exact narrow scope.

**Verification:** ADMIN + API; risk-hold controller/policy tests and new route tests for denied role, expired proof, conflicting resolution, replay and `NO_CLAIM` denial; news-calendar-route tests for UTC preview and version conflicts. DB whenever persistence changes. Browser queue/detail/result and cancellation checks. Apply global per-unit CI and evidence rules.

**Exit criteria:** Existing risk-hold backend operations have a usable, permissioned admin surface; concurrent/denied decisions cannot appear successful. News lifecycle controls and audit history are accounted for; no missing-week rule or restriction bypass is introduced.

**Rollback:** Disable new resolution entry while preserving historical hold/decision reads. Restore navigation/UI only; never erase hold or published-news history or auto-release independent restrictions.

## Step 18 — Redesign customer support pages

**Status:** pending. **Tier:** default. **Dependencies:** 02.

**Cold-start context and ownership:** Own apps/web/src/routes/support-route.tsx, support-new-route.tsx, support-ticket-route.tsx and components/support-ticket-ui.tsx with tests. Read trader-support.controller.ts and actual ticket schema.

**Tasks:** Build topic navigation, ticket filters, clear create form and conversation timeline. Accept only owned references and supported fields. Preserve sender/visibility rules, pending-send retry behavior, draft text and allowed reopen/resolve. Use documentation links where no searchable knowledge base exists; do not add attachment uploads or promise live chat.

**Verification:** WEB; support-routes and support API tests; browser empty queue, failed send/retry, session expiry, long conversation and cross-account reference denial. Apply the global per-unit CI and evidence rules.

**Exit criteria:** No duplicate message after timeout, private internal note disclosure or KYC document upload into ordinary tickets.

**Rollback:** Restore support UI; preserve tickets/messages and reply identities.

## Step 19 — Redesign support-agent queue and ticket console

**Status:** pending. **Tier:** default. **Dependencies:** 18.

**Cold-start context and ownership:** Own apps/support/src/routes/queues-route.tsx, tickets-route.tsx, ticket-detail-route.tsx and related components/tests. Read support-agent.controller.ts, support schema and separate Support authentication.

**Tasks:** Build queue/list/conversation/context panes, filters and assignment actions. Make reply/internal note modes unmistakable; expose existing claim/release/transfer/escalate/resolve/reopen with server conflict handling. Support-safe customer context only. Staffing/queue configuration or canned replies absent from source become separately sized proposals.

**Verification:** SUPPORT; existing routes/support-api tests; API support-user integration when changing contracts; browser concurrent claim, forbidden team, transfer, internal note isolation and expired session. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Only permitted agent/team sees tickets; claim/resolve is not optimistic; no Support money/KYC-review authority or invented SLA.

**Rollback:** Restore console presentation; retain assignment/message history and customer visibility boundaries.

## Step 20 — Complete staff and privileged-access UX

**Status:** pending. **Tier:** strongest. **Dependencies:** 02.

**Cold-start context and ownership:** Own admin-users, security, governance and break-glass route UX/tests; coordinate any permission-registry edits with Step 12. Read auth/admin permissions and governance controllers; Support credentials remain a separate surface.

**Tasks:** Expose existing invitation, access changes, disable/enable, session revoke and approvals with clear scope and consequences. Show proposed functional role bundles only as mappings to actual permissions. Preserve second-factor, step-up proof and independent-approver rules. Complete a mandatory Step 01 disposition for Support staff/team/queue administration: map supported actions and access owners; if its management backend is absent, register required proposed unit 20a with API/auth/schema/UI ownership and its own gates before claiming admin-controls completeness. Do not invent backend role support or silently defer it as optional.

**Verification:** ADMIN + API for touched auth contracts; governance/auth denial and revoked-session cases; DB for permission/approval persistence changes; browser least-privilege, expired proof and self-approval denial. Apply the global per-unit CI and evidence rules.

**Exit criteria:** No UI-only authorization, privilege escalation by bundle mapping, raw credential exposure or bypass of required independent approval.

**Rollback:** Restore UI; permission rollback uses an audited authorized access change and session revocation, not deletion of audit rows.

## Step 21 — Verify complete journeys and prepare review handoff

**Status:** pending. **Tier:** strongest reviewer; default coordinator. **Dependencies:** 03–20 including 17a and all registered split/gap units.

**Cold-start context and ownership:** Own a proposed plans/platform-workspaces-verification.md report and exact delivery manifest. Integrate only accepted scoped changes; baseline dirty files remain outside this project. No publication is authorized by completing this unit.

**Tasks:** Exercise registration/session → challenge purchase → terminal/history/analytics → review/KYC → funded/payout and competition/reward journeys using synthetic local data. Exercise customer ticket → agent response and privileged balance/close/permission revocation flows. Reconcile test inventories per unit, verify all control-inventory rows and resolve coverage gaps. Obtain read-only Antigravity implementation review and CTO acceptance; prepare release and rollback evidence without deploying.

**Verification:** Run mandatory current repository gates once: pnpm lint; pnpm typecheck; pnpm build; pnpm test; pnpm db:check; isolated pnpm db:test:integration; changed-file formatting; node --test scripts/ci/*.test.mjs. Browser QA across all three apps, restart/recovery for new commands, and baseline-versus-new failure accounting. Exact-head remote CI only after separately authorized publication. Apply the global per-unit CI and evidence rules.

**Exit criteria:** Every included capability is verified or explicitly blocked with evidence; no unresolved critical issue. Source/component/isolated-runtime/CI/production evidence remain distinct. A missing database/browser/independent review gate prevents a readiness claim.

**Rollback:** Disable new entry points and keep compatibility/result readers for in-flight operations. Use accepted forward fixes/compensations; no reset, historical migration rewrite or data purge.

## Plan mutation and decision register

Before implementation, use a row with: date, step ID, observed gap/evidence, decision owner, change, file ownership, dependency changes, verification and rollback. Preserve completed step IDs and evidence; split with suffixes such as 12a/12b. Insert missing prerequisites before enabling dependent controls. Reorder only after checking shared files and output dependencies. Skip only with evidence that existing behavior meets the acceptance criteria. Abandon only with an explicit scope decision; do not quietly drop a requested capability. Re-review security/financial contract changes and update the graph and plan index.

Current assumptions/decisions to settle in Step 01:

| Decision                   | Working assumption                                                                                                       | Dependent work     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| KYC scope                  | First-party manual review, no external identity vendor; keep required document kinds/states                              | 07–08              |
| Document protection        | No claim of encrypted document bytes or malware scanning until verified; approved first-party controls before production | 07–08              |
| Balance correction         | Existing funded-flat policy retained; evaluation/competition edits excluded pending approved capital/risk policy         | 11                 |
| Admin close                | Dedicated operator command, genuine prices, durable results; close one first, flatten split if needed                    | 12–13              |
| Permanent closure/deletion | Existing impact preview only; policy-dependent separate lifecycle/retention project                                      | 01 inventory       |
| Support scope              | Database-backed tickets and agent console; no mailbox/live-chat integration or third-party helpdesk                      | 18–19              |
| Admin completeness         | Supported controls surfaced; unsupported backend operations get explicit, sized gap steps                                | 01 and owning unit |
| Delivery                   | Local main by default; implementation/review/publication gates remain independent                                        | All                |

## Review record and registration

Adversarial blueprint review completed on 2026-10-23 by a separate strongest-model reviewer (`gpt-6-astra`, read-only). Verdict: accept after the admin-control coverage correction; no critical financial/security finding. Review checked source assumptions, scope, dependencies, parallel ownership, sizing, cold-start steps, validation and rollback.

Corrections applied by the drafting agent: added required Step 17a for existing risk-hold resolution and news controls with an explicit final-verification edge; made Support staff/team/queue administration a mandatory scope disposition; changed the unproven single-PR sizing claim to initial work packages requiring splitting; recorded the concurrently appearing untracked harness file. Also explicitly included existing trader suspend/reactivate/session-revoke and billing schedule operations. These are blueprint corrections, not implemented controls.

Document validation: all relative Markdown links resolve; 22 packages each contain context/ownership, tasks, verification, exit criteria and rollback; explicit Prettier checks passed. Previously modified user files and the older dashboard plan retained their inspected SHA256 hashes. No application tests, browser/runtime/DB checks or publication were performed. This blueprint review does not replace Antigravity review and CTO acceptance of later implementation.

Registration belongs in [plans/README.md](README.md). No persistent agent-memory index is changed: this request authorizes a blueprint, not memory edits. Application code, historical data, existing dashboard plan and unrelated user work remain unchanged by this planning task.
