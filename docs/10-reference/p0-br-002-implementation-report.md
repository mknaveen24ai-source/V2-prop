# P0-BR-002 implementation report

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../01-product/rolling-model-policy.md). Specification: [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).

Date: 2026-10-11. Repository: `/home/prime24/prop firm`. Branch: `main`.
Base and advertised remote HEAD: `f84e184f866f9c0d8e9c29f528b827d1aa859e87`.

## Status and Git delivery

Implementation is complete with passing scoped policy, PostgreSQL, frontend, build, lint and typecheck checks. Local migration checksum integrity is **NOT VERIFIED** because the development database already records a different hash for migration 0030 than the unchanged base source. No checksum repair, database reset or unrelated migration rewrite was performed. The unconditional `READY FOR ANTIGRAVITY REVIEW` verdict is withheld pending resolution of that discrepancy.

All changes remain unstaged and uncommitted on the existing local main. No commit, push, merge, PR, CI trigger, deployment or production action was performed. Antigravity independent review and CTO approval are still required. Later Git delivery must include the approved code, tests, migration and documentation together, using an exact approved path manifest.

Final branch/local/advertised-remote recheck: main and both HEADs remain at the base SHA above. Index is empty. The 53-path manifest exactly matches 51 modified tracked files plus two untracked additions. `git diff --check`, `--stat` and `--name-status` were inspected; untracked SQL/report whitespace checks had no diagnostics (normal no-index difference exit 1).

## Final current policy

One-Step evaluation: 12% profit target, inclusive maximum consistency 35%, daily drawdown 2% of EOD closed balance at 00:00 UTC, and maximum drawdown 4% of trailing closed-balance high water with no lock. Above-limit consistency prevents qualification and keeps the account ACTIVE/tradable. Equity, positive net profit, flatness, provenance, deadline, breach and review gates remain enforced. Other current evaluation rules remain unchanged, including the 30-day first-closed-trade clock and zero required day/week counts.

Universal funded payouts: trader shares are 50%, 60%, 70%, 80%, 90%, then 100% for payout six and every later payout. Only PAID payouts advance the account-local tier. Eligible and requested gross must each reach 2% of `funded_accounts.original_funded_size`, using Decimal arithmetic. Requests cannot exceed eligible settled profit or consume principal. Seven-day activation-anchored cycles, KYC, ownership, password/destination confirmation, account locks, idempotency, concurrency and provider-evidence controls remain in force. Funded maximum drawdown remains static at 2%; payouts do not lower its original baseline.

| Original funded size | Minimum eligible/requested gross |
| -------------------: | -------------------------------: |
|               $5,000 |                             $100 |
|              $10,000 |                             $200 |
|              $25,000 |                             $500 |
|              $50,000 |                           $1,000 |
|             $100,000 |                           $2,000 |
|             $200,000 |                           $4,000 |

Trader net is rounded to eight decimals before firm share is calculated as gross minus net. This reconciles even fractional-cent requests. A 100% tier omits the zero firm-share ledger entry; the old Decimal `isPositive()` check incorrectly accepted positive zero and failed the positive-amount constraint.

## Code and database configuration

Shared catalog validation and API snapshot/resolver validation now use 35%. Existing general rule identifiers remain; no new rule version, historical reader or 40%/50% compatibility branch was added. Payout eligibility and locked request-time enforcement use the authoritative original funded size. Eligibility exposes `minimumGrossAmount` and `minimumMet`; trader payout controls display those backend values and disable submission below the threshold. Dashboard/catalog/Admin/marketing fixtures and descriptions agree with current policy. Funded snapshots use the same six-tier constants and 2% minimum formula; Universal activation explicitly supplies `funded_accounts.original_funded_size` independently of its risk baseline.

Migration [0034](../../packages/database/src/migrations/0034_development_business_rules.sql) is incremental and journaled. It updates both stored One-Step rule rows (model code PROP_VENTURAS_ONE_STEP since migration 0057) to 35%, aligns all existing One-Step development challenge links/phase/trading/fulfillment snapshots with current policy, sets 12% phase targets and 2%/4% drawdown configuration while retaining captured balance references, and updates existing Universal funded split/minimum snapshots. The founder explicitly approved applying the full current policy to the local retired PROP_VENTURAS_PULSE account. Unrelated multi-phase/funded modes and financial records are outside the change.

No schema table or column is added. The temporary migration policy table is dropped on transaction commit. Previously applied SQL files 0000-0033 are unchanged. The runner applies journal entries transactionally; it does not check old stored hashes against current files.

Local target: PostgreSQL 17 at `127.0.0.1:5433`, database `propfirm_v2`. Before: 33 applied migrations (0000-0032), one ACTIVE Pulse evaluation, no funded accounts or Universal payouts. After: 35 applied migrations (0000-0034), one ACTIVE current One-Step account with phase/account consistency 35%, target 12%, UTC, trailing floor $4,800 and daily floor $4,900. Starting balance, settled balance and equity all remain $5,000. Order/position/execution/ledger counts remain zero; both payment records remain. A second migration run adds no rows and leaves policy unchanged. No database was wiped.

Hash comparison: 34 of 35 stored migration hashes match source, including new 0033/0034. Existing 0030 stored hash is `1d874e4fdcb11b51f0d337b2aceff3a78e1eff4b2e30a3adc606685bfb5c2336`; both unchanged HEAD source and working file hash are `5cb3fb4f43bbb116cd13e6fcf286b5e1cceace12c8a8a293e81fdf5bfe7924e3`. This inherited discrepancy requires a separate source/database-history investigation; blindly replacing its journal hash would erase evidence.

## Executed validation

All results below were executed locally on 2026-10-11. PostgreSQL integration commands used `APP_ENV=test NODE_ENV=test`, a dedicated `p0_br002_test` base URL, `MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=test ALLOW_DESTRUCTIVE_TEST_DATABASE=true`. Existing test utilities created and destroyed isolated databases; the local development database was never used as an integration-test reset target.

| Check                                                                               | Result                                                                                         |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| API payout/completion/qualification/funded domain suites                            | PASS: 4 files, 122 tests                                                                       |
| Shared catalog                                                                      | PASS: 1 file, 2 tests                                                                          |
| Engine risk/live-risk/challenge-progress units                                      | PASS: 3 files, 45 tests                                                                        |
| Universal payout, bundle commerce and API read PostgreSQL suites                    | PASS: 3 files, 7 tests                                                                         |
| Universal funded activation PostgreSQL suite                                        | PASS: 1 file, 2 tests                                                                          |
| Auto-qualification PostgreSQL/HTTP/Worker/upgrade harness                           | PASS: 1 file, 22 tests                                                                         |
| Order-terminal reevaluation PostgreSQL harness                                      | PASS: 1 file, 15 tests                                                                         |
| Engine drawdown/EOD PostgreSQL suite                                                | PASS: 1 file, 17 tests                                                                         |
| Trader dashboard/catalog/commerce/funded UI suites                                  | PASS: 50 unique tests; 48 initially, then 4 funded/payout tests including 2 new minimum checks |
| Admin operations UI suite                                                           | PASS: 1 file, 4 tests                                                                          |
| Marketing suites                                                                    | PASS: 3 files, 66 tests                                                                        |
| Affected API/Engine/Worker/web/Admin/marketing builds and dependencies              | PASS: 12 Turbo tasks; web/Admin large-chunk advisory remains                                   |
| Affected API/Engine/database/shared/web/Admin/marketing typechecks and dependencies | PASS: 13 Turbo tasks                                                                           |
| Affected API/database/shared/web/Admin/marketing lint and dependencies              | PASS: 12 Turbo tasks                                                                           |
| `pnpm db:check`                                                                     | PASS                                                                                           |
| Local normal migration application and replay                                       | PASS; 35 applied migrations                                                                    |
| Fresh initialization and populated upgrade through actual runner                    | PASS inside qualification harness; no reset required                                           |
| Applied SQL hash integrity                                                          | NOT VERIFIED: inherited 0030 mismatch; 0034 matches                                            |

Important behavior covered: exactly 35% passes; unrounded above-35% fails; failed qualification stays ACTIVE and allows a new pending order; profit/equity/provenance gates remain; existing EOD/closed-balance/high-water logic passes; all six payout tiers and sixth-plus cap pass; all six original-size minimums reject either eligible or requested gross below the boundary; original funded size wins even when different from trading principal; gross/net/firm shares reconcile; duplicate and competing requests produce one effect; PAID evidence replay cannot debit twice; funded static baseline/floor remain unchanged.

Commands (package paths relative to repository root):

Additional final checks passed: API build/typecheck/lint after the original-size snapshot refinement; ESLint on both modified root integration harnesses; Prettier on all 52 non-SQL changed paths (including normally ignored Markdown); and existence checks for 289 relative links across 21 changed Markdown files. The qualification harness passed all 22 tests again after typing its migration-state rows.

```bash
pnpm --filter @propfirm/api exec vitest run src/modules/payouts/domain/payout-policy.test.ts src/modules/challenges/domain/completion-policy.test.ts src/modules/challenges/domain/challenge-qualification.test.ts src/modules/funded/domain --exclude '**/*.integration.test.ts'
pnpm --filter @propfirm/shared exec vitest run src/challenge-products/challenge-products.test.ts
pnpm --filter @propfirm/engine exec vitest run src/modules/risk/domain/challenge-risk.test.ts src/modules/risk/application/live-risk-service.test.ts src/modules/challenge-rules/domain/challenge-progress.test.ts
pnpm --filter @propfirm/api exec vitest run --maxWorkers=2 --hookTimeout=30000 src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts src/modules/commerce/infrastructure/drizzle-bundle-commerce.integration.test.ts src/modules/api-read-surfaces.integration.test.ts
pnpm --filter @propfirm/api exec vitest run --maxWorkers=2 --hookTimeout=30000 src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts src/modules/funded/infrastructure/drizzle-universal-funded-service.integration.test.ts
pnpm exec vitest run --maxWorkers=2 --hookTimeout=30000 tests/integration/p0-004b-auto-qualification.integration.test.ts tests/integration/p0-004c-order-terminal-reevaluation.integration.test.ts
pnpm --filter @propfirm/engine exec vitest run --maxWorkers=2 --hookTimeout=30000 src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.integration.test.ts
pnpm --filter @propfirm/web exec vitest run src/test/trader-dashboard.test.tsx src/test/landing.test.tsx src/test/challenge-commerce.test.tsx src/test/funded-route.test.tsx
pnpm --filter @propfirm/web exec vitest run src/test/funded-route.test.tsx
pnpm --filter @propfirm/admin exec vitest run src/test/operations-routes.test.tsx
pnpm --filter @propfirm/marketing test
pnpm exec turbo run build --filter=@propfirm/api --filter=@propfirm/engine --filter=@propfirm/worker --filter=@propfirm/web --filter=@propfirm/admin --filter=@propfirm/marketing
pnpm exec turbo run typecheck --filter=@propfirm/api --filter=@propfirm/engine --filter=@propfirm/database --filter=@propfirm/shared --filter=@propfirm/web --filter=@propfirm/admin --filter=@propfirm/marketing
pnpm exec turbo run lint --filter=@propfirm/api --filter=@propfirm/shared --filter=@propfirm/database --filter=@propfirm/web --filter=@propfirm/admin --filter=@propfirm/marketing
pnpm --filter @propfirm/api build
pnpm --filter @propfirm/api typecheck
pnpm --filter @propfirm/api lint
pnpm exec eslint tests/integration/p0-004b-auto-qualification.integration.test.ts tests/integration/p0-004c-order-terminal-reevaluation.integration.test.ts --max-warnings=0
pnpm db:check
APP_ENV=local NODE_ENV=development DATABASE_URL=postgresql://propfirm_v2:propfirm_v2_local@127.0.0.1:5433/propfirm_v2 MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=local pnpm db:migrate
```

The funded suite was executed in the initial three-suite integration command and rerun with payouts after explicitly passing the original funded size into activation snapshots. The qualification harness was rerun alone after adjusting distributed-profit fixtures to reach 35%. Initial failures (test values, a test method name and zero firm-share posting) were corrected and the affected commands rerun successfully. These are scoped results, not a root-suite/CI claim.

## Rendered frontend checks

Browser plugin/skill was unavailable. The repository had no Playwright executable; a pre-existing cached Playwright CLI and Chromium were used without adding dependencies. Dev servers: marketing `http://127.0.0.1:4174/evaluation`, trader `http://127.0.0.1:3000`. Viewports: desktop 1440x1000 and mobile 390x844.

Marketing rendered 35% consistency and all six payout shares/2% minimum; theme toggle changed state. Payout UI used explicitly mocked API responses: $10K original size rendered a $200 gross minimum and 50% first split; at $200 the request control enabled, below $200 it disabled with a clear reason. Password visibility toggle changed state. Both routes had meaningful content, correct title/URL, no framework overlay, no horizontal overflow and no relevant application console error. These mocks prove rendering, not an authenticated live payout or real transfer.

Screenshots outside repository: `/tmp/p0-br002-marketing-desktop.png`, `/tmp/p0-br002-marketing-mobile.png`, `/tmp/p0-br002-payout-desktop.png`, `/tmp/p0-br002-payout-mobile.png`, `/tmp/p0-br002-payout-blocked.png`.

## Documentation and limitations

Current product, evaluation, funded, catalog, payout, API, database, local setup, development workflow, trader/marketing guides, README, compatibility projections and directly conflicting agent policy lines were updated. Previous implementation reports and retained historical archives remain dated evidence; current policy supersedes their old values.

Remaining blocker: inherited local migration 0030 checksum discrepancy. Antigravity/CTO must review this before an unconditional verified handoff. Scope does not authorize repairing earlier migration history. Full root tests/CI, production deployment, independent outgoing transfer verification, calendar freshness and silent-account/downtime daily-rollover release proof were not established. Existing P2-006 remains blocked/non-executable. This task does not certify launch readiness.

## Changed-file manifest

The complete 53-path review manifest follows; all files are unstaged. No dependency, lockfile, secret, binary or Engine implementation file changed.

```text
.agents/rules/prop-venturas-standards.md
.agents/skills/prop-venturas-documentation/SKILL.md
.agents/skills/prop-venturas-risk-management/SKILL.md
README.md
apps/admin/src/routes/products-route.tsx
apps/admin/src/test/operations-routes.test.tsx
apps/api/src/modules/api-read-surfaces.integration.test.ts
apps/api/src/modules/challenges/domain/completion-policy.test.ts
apps/api/src/modules/commerce/infrastructure/canonical-challenge-rule-snapshot.ts
apps/api/src/modules/commerce/infrastructure/drizzle-active-challenge-rule-resolver.ts
apps/api/src/modules/commerce/infrastructure/drizzle-bundle-commerce.integration.test.ts
apps/api/src/modules/funded/domain/funded-domain.test.ts
apps/api/src/modules/funded/domain/funded-static-risk-policy.ts
apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts
apps/api/src/modules/payouts/domain/payout-policy.test.ts
apps/api/src/modules/payouts/domain/payout-policy.ts
apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts
apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts
apps/marketing/src/data/evaluation-catalog.ts
apps/marketing/src/data/site.ts
apps/marketing/src/routes/evaluation-route.tsx
apps/marketing/src/routes/home-route.tsx
apps/marketing/src/test/marketing-site.test.tsx
apps/marketing/src/test/static-contracts.test.ts
apps/web/src/lib/account-operations-api.ts
apps/web/src/routes/payouts-route.tsx
apps/web/src/test/commerce-test-fixtures.tsx
apps/web/src/test/funded-route.test.tsx
apps/web/src/test/landing.test.tsx
apps/web/src/test/trader-dashboard.test.tsx
docs/00-START-HERE.md
docs/01-product/business-model.md
docs/01-product/evaluation-rules.md
docs/01-product/funded-rules.md
docs/03-development/development-workflow.md
docs/03-development/local-setup.md
docs/04-backend/api-overview.md
docs/04-backend/database.md
docs/06-frontend/marketing-website.md
docs/06-frontend/trader-dashboard.md
docs/07-commerce/payout-processing.md
docs/07-commerce/product-catalog.md
docs/10-reference/changelog.md
docs/10-reference/historical-design-notes.md
docs/10-reference/p0-br-002-implementation-report.md
docs/44-PROP-VENTURAS-LABS-PRODUCT-CONTRACT.md
docs/P0-004B-AUTO-QUALIFICATION.md
packages/database/src/migrations/0034_development_business_rules.sql
packages/database/src/migrations/meta/_journal.json
packages/shared/src/challenge-products/challenge-products.test.ts
packages/shared/src/challenge-products/index.ts
tests/integration/p0-004b-auto-qualification.integration.test.ts
tests/integration/p0-004c-order-terminal-reevaluation.integration.test.ts
```

## P0-BR-002-CI-001 targeted CI regression repair — 2026-10-11

The failed [GitHub Actions run 38135278211](https://github.com/mknaveen24ai-source/V2-prop/actions/runs/38135278211) ran against `de4cc6afb647c8c846854fee48a455e8c5b2a5f4`. Its `validate` / `Test database integration` step reported 205 passing and 15 failing database tests. The failed log confirms 14 full-chain assertions still expected 34 applied migrations although the canonical journal now contains 35 (0000–0034). The remaining failure expected a populated development One-Step challenge to have no model association and unchanged legacy snapshots, contradicting the explicitly approved 0034 policy replacement. These are obsolete test expectations.

The repair changes those 14 full-chain assertions to 35 and updates six descriptions referring to that chain. Existing partial-chain counts, 114-table checks, schema assertions, catalog counts and historical non-One-Step checks remain intact. Existing conventions use explicit full-chain counts; no shared count abstraction was introduced.

The populated upgrade fixture now includes a linked trading account/attempt, a historical close execution and posted ledger evidence. It checks the original product/checkout/order/challenge/phase records through their original IDs and user/product/account relationships; model/rule-version foreign keys resolve to `PROP_VENTURAS_ONE_STEP`; phase, account and fulfillment metadata agree on 35% consistency, 12% target, 2% EOD closed-balance daily loss and 4% trailing drawdown. Original purchase amounts, original account size, balances, execution fields and ledger records remain unchanged. Explicit meaningful policy fields replace the obsolete whole legacy snapshot expectation. Full observed rows are compared only for before/after financial preservation and migration-runner replay; replay leaves policy, versions, timestamps, catalog and migration journal unchanged.

Production code, SQL, the canonical journal, approved rules and CI configuration are unchanged. The inherited local 0030 checksum discrepancy described above is unchanged and outside this repair.

Validation used PostgreSQL 17 at `127.0.0.1:5433` with `DATABASE_URL=postgresql://propfirm_v2:propfirm_v2_local@127.0.0.1:5433/propfirm_v2_test`, Redis at `redis://127.0.0.1:6380`, and `APP_ENV=test NODE_ENV=test ALLOW_DESTRUCTIVE_TEST_DATABASE=true MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=test`. Repository utilities created/destroyed isolated `propfirm_v2_test_vitest_*` databases. The ordinary `propfirm_v2` development database was not reset or migrated.

Executed commands:

```bash
# Integration commands used the test environment stated above.
pnpm --filter @propfirm/database exec vitest run src/database.integration.test.ts src/prop-venturas-legacy-upgrade.integration.test.ts
pnpm db:test:integration
pnpm --filter @propfirm/database lint
pnpm --filter @propfirm/database typecheck
# Explicit changed-path formatting check; Markdown ignores overridden.
git diff --name-only -z | xargs -0 pnpm exec prettier --check --ignore-path /dev/null
git diff --check
```

Targeted result: PASS, 2 files / 12 tests. The complete `pnpm db:test:integration` command exited 0: Database 220/220 (19 files), API 308/308 (23 files), Engine 154/154 (8 files), Worker 7/7 (3 files), totaling 689 passing tests. Database package lint and typecheck, explicit Prettier checks on all 15 changed paths, report relative-link checks and `git diff --check`: PASS. Full root unit/build/audit gates were not rerun for this test/documentation-only repair. No remaining local repair-test blocker was found; new remote CI remains pending delivery. The inherited 0030 checksum issue remains a separate unresolved history issue. Integration output is retained outside the repository at `/tmp/p0-br-002-ci-001-integration.log`.

Repair-only changed-file manifest (all modified, unstaged and uncommitted):

```text
docs/10-reference/p0-br-002-implementation-report.md
packages/database/src/admin-identity.integration.test.ts
packages/database/src/auth-token-foundation.integration.test.ts
packages/database/src/challenge-reset-orders.integration.test.ts
packages/database/src/challenge-review-request-evidence.integration.test.ts
packages/database/src/challenge-reviews-internal-identity.integration.test.ts
packages/database/src/commerce-promotions-foundation.integration.test.ts
packages/database/src/database.integration.test.ts
packages/database/src/financial-persistence.integration.test.ts
packages/database/src/funded-scaling-foundation.integration.test.ts
packages/database/src/manual-kyc-foundation.integration.test.ts
packages/database/src/multi-account-checkout-capacity.integration.test.ts
packages/database/src/prop-venturas-legacy-upgrade.integration.test.ts
packages/database/src/support-workspace-foundation.integration.test.ts
packages/database/src/trading.integration.test.ts
```

Git review base: `main`, HEAD `de4cc6afb647c8c846854fee48a455e8c5b2a5f4`; remote `origin/main` matched that SHA at preflight. No staging, commit or push is authorized in this implementation run. New GitHub CI validation awaits Antigravity review, CTO approval and Git delivery; local results do not establish remote CI success or resolve the inherited 0030 issue.
