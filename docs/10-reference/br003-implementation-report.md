# Prop Venturas BR003 RC1 correction report

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../01-product/rolling-model-policy.md). Specification: [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).

Date: 2026-10-19 (Asia/Kolkata). Current status: **BR003_RC1_LOCAL_VALIDATION_PASS_REVIEW_PENDING**.

Checkout `/home/prime24/prop firm`, branch `main`, unchanged HEAD `a1d88da1166cf692d23c7f33f9c8c2a72a5102cc`. This is Codex local correction and validation evidence, not independent Antigravity acceptance, CTO acceptance, remote CI, publication or deployment.

## Finding resolution

**H1 FIXED.** The original SQL treated any active version 3 with null duration as successful replay and did not assert the complete five-product catalog. Draft 0047 now locks the same four catalog tables and validates the canonical model identity, single active authority, historical version-2 identity, status, duration, original timestamps and complete approved business values. It validates the canonical version-2 phase and all five canonical weekly SKU identities, sizes, prices, billing kind, currency, product version and current-rule links before writing. Only the expected version-2 predecessor may advance. Both upgrade and direct replay pass the same final checks: exact version-2 preservation except status, exact version-3 non-duration rule equivalence, null duration, coherent timestamps, exact phase business copies, unchanged historical phase rows and all five final links. Unexpected data raises an explicit BR003 exception; nothing is silently repaired. No schema change or snapshot is added.

The PostgreSQL regression file now has 16 passing tests. It retains fresh installation and populated preservation, verifies complete catalog equality across journal/direct replay, rejects 12 malformed states (stale v3 product link, missing/incorrect v3 phase, incorrect v3 business value, missing/wrong-identity/wrong-price weekly product, missing predecessor phase, unexpected predecessor duration, inconsistent historical status, changed historical duration and incorrect canonical model identity), and verifies post-write rollback. The rollback trigger exists only in a factory-owned disposable database: it proves version 2 was superseded and the new phase existed, then rejects the product update. Rules, phases, product links and the migration journal equal their complete pre-attempt state afterward. Normal journal replay skips an already-recorded migration under the existing runner; direct SQL replay performs the full final-state validation.

Populated preservation assertions now include nonempty verified daily-risk state, account-day authority and a real committed SQL freeze/witness/boundary capture, plus boundary quotes, balance journal and financial ledger tables. No trigger is disabled and no production test hook is introduced.

**H2 FIXED.** A null operational deadline did not prove purchased unlimited duration. New completion-review captures add a `purchasedRule` object containing purchased rule identity, version and duration from the existing canonical rule join. Unlinked captures explicitly carry no such authority (`null`). This is additive JSON evidence; historical stored snapshots are never rewritten, and replay returns their original evidence. Two additional production source files are required: the eligibility snapshot builder and lifecycle persistence. Qualification decisions and restrictions are unchanged.

Admin requires an explicit captured One-Step version-3 rule identity and null purchased duration, together with an absent operational deadline, to display Unlimited. Proven finite duration can display its day count before a deadline exists. Existing deadlines remain visible even with contradictory duration evidence. Missing, unstarted, malformed or legacy evidence displays the neutral deadline fallback. The 23 passing Admin tests include the original cases plus eight additional cases; the genuine lifecycle test verifies the production capture contains the purchased version-3 evidence.

**H3 FIXED.** The old test backdated `started_at` and cleared `deadline_at`. Its replacement creates an authorized version-3 isolated evaluation and proves null duration and an unstarted clock. A production position-close persistence/metrics call settles 4,200 on October 7 and creates the first start timestamp with no deadline. Five weekly renewals on October 10/17/24/31 and November 7 pass through production obligation creation, invoice binding and payment settlement with the local mock provider. Six contiguous paid periods cover October 5 through November 16. UTC days advance through the existing committed Engine fencing helper. Dated synthetic weekday sessions stay within the production coverage limit, and production exposure entitlement is checked before opening each supporting position.

Further production closes settle 3,900 on November 9 and 3,900 on November 10, 34 days after the first close. The resulting 12,000 realized profit reaches the 12% target, and highest-day 4,200 / 12,000 meets exactly 35% consistency. An authenticated internal qualification-controller invocation with the current test clock requests review through real lifecycle persistence. The test confirms unchanged first start/null deadline, purchased identity and snapshot, unchanged early daily-risk rows, no account-day history issue, and the captured duration authority. It never directly edits clock fields, purchased IDs, risk provenance or qualification status. Supporting position/payment/session fixtures remain synthetic; no provider is contacted. This scenario invokes the real controller directly; the retained suite separately covers HTTP/Worker composition. No production defect or restriction bypass was needed.

## Focused validation

All 15 previously selected BR003 test files were retained. Final execution: **297 passed, zero failed**, compared with the historical 276. The count grows by 13 migration tests and eight Admin cases. The previous day-31 scenario is replaced, not counted twice. Earlier red and intermediate diagnostic logs remain intact, including fixture validation, SQL parsing and integration TypeScript errors resolved during correction.

| Exact command | Files | Passed |
| --- | ---: | ---: |
| `pnpm --filter @propfirm/database exec vitest run src/unlimited-evaluation-upgrade.integration.test.ts` | 1 | 16 |
| `pnpm --filter @propfirm/api exec vitest run src/modules/billing/weekly-billing.integration.test.ts src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.integration.test.ts src/modules/challenges/application/challenge-use-cases.test.ts src/modules/challenges/domain/completion-policy.test.ts --maxWorkers=2 --hookTimeout=30000` | 4 | 140 |
| `pnpm --filter @propfirm/engine exec vitest run src/modules/challenge-rules/infrastructure/challenge-rules-persistence.integration.test.ts src/modules/risk/domain/challenge-risk.test.ts src/modules/risk/infrastructure/funded-inactivity.integration.test.ts --maxWorkers=1 --hookTimeout=30000` | 3 | 34 |
| `pnpm test:qualification:integration` | 2 | 39 |
| `pnpm --filter @propfirm/shared exec vitest run src/challenge-products/challenge-products.test.ts` | 1 | 3 |
| `pnpm --filter @propfirm/web exec vitest run src/test/landing.test.tsx src/test/trader-dashboard.test.tsx` | 2 | 34 |
| `pnpm --filter @propfirm/admin exec vitest run src/test/challenge-reviews-route.test.tsx` | 1 | 23 |
| `pnpm --filter @propfirm/marketing exec vitest run src/test/static-contracts.test.ts` | 1 | 8 |

Additional commands passed:

- `pnpm exec turbo run build --filter=@propfirm/api --filter=@propfirm/engine --filter=@propfirm/worker`: 8 successful tasks, one cached.
- `pnpm exec turbo run typecheck lint build --filter=@propfirm/database --filter=@propfirm/api --filter=@propfirm/admin --filter=@propfirm/shared`: 16 successful tasks, four cached.
- `pnpm exec tsc -p tests/integration/tsconfig.json --noEmit`: passed after correcting index-signature access in the test.
- `pnpm db:check`: passed.
- Final candidate formatting and `git diff --check`: passed; exact command results are in the RC1 evidence record.

Exact commands, exit codes and logs are recorded separately in [RC1 results](../../output/br003/rc1/test-results.json) and [command results](../../output/br003/rc1/command-results.jsonl). The existing Vite chunk-size advisory remains. No full-repository test run, remote CI or browser/provider/deployment attestation is claimed.

## Preservation and execution boundaries

The initial 26-file candidate and all 58 manifest hashes were verified before editing. Previous manifest, SQL, implementation report, test-results and review request were copied byte-for-byte under `output/br003/rc1/previous-*`. Earlier logs and the original review request/test-results remain unchanged. The previous independent findings and verdict are preserved separately in `prior-independent-findings.md`; their line references describe the pre-RC1 candidate. RC1 does not rewrite that review or claim its acceptance.

All 91 historical migration/snapshot/runner artifacts match both their previous SHA256 values and HEAD. Journal entries through 0046 are unchanged. There is no 0047 schema snapshot, conversion flag, schema column, account conversion or production test hook. Version 2 retains 30 days; only prospective version 3 receives unlimited duration. Weekly billing, risk, account states, funded inactivity and payout policies remain authoritative.

Tests used only task-owned `prop-venturas-br003-rc1-postgres-20261019`, PostgreSQL 16 Alpine, tmpfs data storage and `127.0.0.1:55474`, with `APP_ENV=test`, a task-local `_test` base and factory-created isolated databases. Explicit destructive-test and test-migration authorization applied only to those disposable fixtures. The configured persistent target `localhost:5433/propfirm_v2` was not accessed in RC1. Persistent migrations/deletes/conversions: **zero**. The older persistent inventory is preserved evidence and was not refreshed. The existing email worktree and unrelated untracked review file are preserved. No staging, commit, push, PR, merge, deployment, installation or worktree cleanup occurred.

## Final candidate inventory

The final candidate has **28 paths**: the original 26 plus the snapshot builder and lifecycle persistence needed for H2. The manifest records exact relative paths, SHA256 and byte sizes. Eight paths differ from the pre-RC1 candidate, including this report. Other candidate paths retain their previous bytes.

```text
apps/admin/src/routes/challenge-reviews-route.tsx
apps/admin/src/test/challenge-reviews-route.test.tsx
apps/api/src/modules/billing/weekly-billing.integration.test.ts
apps/api/src/modules/challenges/application/challenge-use-cases.test.ts
apps/api/src/modules/challenges/domain/challenge-eligibility-snapshot.ts
apps/api/src/modules/challenges/domain/completion-policy.test.ts
apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts
apps/api/src/modules/challenges/infrastructure/drizzle-challenge-read-persistence.ts
apps/api/src/modules/commerce/infrastructure/drizzle-active-challenge-rule-resolver.ts
apps/engine/src/modules/challenge-rules/infrastructure/challenge-rules-persistence.integration.test.ts
apps/marketing/src/data/evaluation-catalog.ts
apps/marketing/src/test/static-contracts.test.ts
apps/web/src/components/challenge-products.tsx
apps/web/src/components/trader-dashboard.tsx
apps/web/src/lib/trader-api.ts
apps/web/src/routes/challenge-catalog-route.tsx
apps/web/src/test/landing.test.tsx
apps/web/src/test/trader-dashboard.test.tsx
docs/01-product/business-model.md
docs/01-product/evaluation-rules.md
docs/07-commerce/product-catalog.md
docs/10-reference/br003-implementation-report.md
packages/database/src/migrations/0047_unlimited_evaluation_duration.sql
packages/database/src/migrations/meta/_journal.json
packages/database/src/unlimited-evaluation-upgrade.integration.test.ts
packages/shared/src/challenge-products/challenge-products.test.ts
packages/shared/src/challenge-products/index.ts
tests/integration/p0-004b-auto-qualification.integration.test.ts
```

The focused read-only handoff is [Antigravity RC1 delta review](../../output/br003/rc1/ANTIGRAVITY-RC1-REVIEW-REQUEST.md). CTO acceptance and publication authority remain separate.

---

## Historical simplified implementation report

The original handoff below is retained verbatim for provenance. Its 276-test count, 26-file inventory, restored-adapter statements and review-pending status describe the pre-RC1 candidate and are superseded by the RC1 section above.

# PROP-VENTURAS-BR-003 simplified implementation and review handoff

Date: 2026-10-19 (Asia/Kolkata). Status: **BR003_SIMPLIFIED_READY_FOR_REVIEW**.

Base: `/home/prime24/prop firm`, branch `main`, HEAD `a1d88da1166cf692d23c7f33f9c8c2a72a5102cc`. All changes remain uncommitted and unstaged. Independent Antigravity review and CTO acceptance are pending. No push, PR, merge, deployment, persistent migration or persistent data deletion occurred. The existing email worktree and unrelated `PROP-VENTURAS-DEVTOOLS-001-ANTIGRAVITY-REVIEW.md` are preserved.

## Founder decision and final implementation

Prop Venturas is an unlaunched development platform. BR003 applies unlimited evaluation duration prospectively to new One-Step rule version 3. Historical version 2 remains the old 30-day rule. Existing development evaluations require no conversion. Disposable old evaluations may be deleted only after database disposability and exact dependency scope are verified; mixed persistent records must be preserved.

- The current shared model uses `ruleVersion = 3` and `durationDays = null`.
- Draft migration 0047 creates version 3 by copying version 2 and changing only version identity, status, timestamps and duration. It copies every phase rule, supersedes version 2, and links active weekly products to version 3. Version-2 duration and all other economic/risk fields remain unchanged. It locks only catalog tables and changes no evaluation/account data.
- No bulk deadline conversion, eligibility/exclusion table, conversion event, stored duration override, schema column or new schema snapshot remains. Previous migrations, snapshots and journal entries through 0046 retain their bytes/values; 91 historical migration artifacts were verified against HEAD.
- Existing order provisioning already persists the purchased version and null duration. Existing Engine first-settlement projection already returns no deadline when that purchased rule has null duration. Those production adapters and the challenges schema now match base HEAD exactly; no parallel override authority is needed.
- Qualification already accepts a null deadline while retaining target, consistency, settled-flat, status, breach, risk-history and settlement-provenance gates. A version-3 PostgreSQL qualification test succeeds 31 days after the recorded first-trade start with its original rule/risk identity.
- The current-sale resolver rejects finite durations. Catalog/read responses use the purchased null duration. Progress derives `evaluationDurationUnlimited` from the purchased rule, with the existing snapshot authority for unlinked records. This is a read projection, not a stored override. An unstarted version-2 account with no deadline is explicitly finite; the UI does not infer Unlimited from a null deadline alone.
- Trader catalog/dashboard, public landing, static marketing and Admin captured review evidence display **Unlimited**. Supporting copy says: **No maximum time limit. Keep your weekly subscription active to continue trading.** Finite/missing duration evidence retains its conservative display.

Historical purchases awaiting fulfillment keep their purchased rule and snapshots, including finite version-2 duration. There is no special conversion at fulfillment. Evaluation duration is separate from weekly entitlement; payment review, renewal deadlines, missed-renewal expiry, subscription locks, risk breaches, funded inactivity and payout rules remain authoritative. No billing, risk, financial, funded or payout production policy was modified.

The previous report's excluded-state conversion decisions are obsolete. ACTIVE, pending, held, review, reset, failed, expired, locked and unpaid historical evaluations all remain unchanged by 0047. No state requires a conversion exception or reactivation policy.

## Migration draft and persistent data preflight

Before editing 0047, its untracked draft state and original SHA256 were recorded. All 31 files in the previous acceptance manifest matched disk. The previous implementation report states its migration tests used a task-owned tmpfs PostgreSQL container and that no persistent migration was performed. Read-only inspection of every connectable database on the configured local PostgreSQL instance found no draft-0047 checksum, no journal timestamp at/after 0047 and no override column. The configured persistent target is `localhost:5433/propfirm_v2`; its journal contains 40 entries, latest timestamp `1791900641587`. This evidence justified revising the local unpublished draft. No remote environment was accessed, and this is not a remote deployment attestation.

Preflight records are in `output/br003/simplified/migration-preflight.json`; the original SQL and acceptance manifest are archived beside it. The migration is a forward catalog change executed only by the existing transaction/journal runner. It refuses unexpected active rules, supports journal/direct transaction replay, and rolls back atomically. Operational rollback would require a separately reviewed forward migration, never rewriting a published checksum. No persistent application is authorized by this report.

Read-only development-data inventory found:

| Record type | Count |
| --- | ---: |
| Users | 4 |
| Active historical version-2 evaluation / phase / attempt / trading account | 1 each |
| Payments | 2 |
| Daily risk states | 1 |
| Funded accounts, payout requests, ledgers, KYC cases, positions, orders, executions, weekly subscriptions | 0 each |

The inventory records the exact evaluation/phase/attempt/account/order identifiers and 32 direct foreign-key dependencies in `output/br003/simplified/development-data-inventory.json`. This is mixed persistent data and disposability is unproven. **Deletion scope: empty. Persistent deletes: zero.** No cascade, shared test-database cleanup or account conversion was executed. Existing databases and containers were preserved.

## Fresh local verification

All results below were executed on the simplified implementation. `output/br003/test-results.json` reconciles **276 passing executions across 15 focused files**, with exact commands and logs. Earlier evidence is archived under `output/br003/simplified/previous-*`; it does not attest to the simplified version.

| Boundary | Files | Passed | Log in `output/br003/simplified/` |
| --- | ---: | ---: | --- |
| Fresh installation, populated preservation, replay, unexpected-rule rollback | 1 | 3 | `migration.log` |
| Weekly renewal/expiry and purchase snapshots; lifecycle; creation/completion policies | 4 | 140 | `api-tests.log` |
| First settlement, evaluation risk and funded inactivity | 3 | 34 | `engine-tests.log` |
| PostgreSQL/HTTP qualification, catalog, settlement and order terminalization | 2 | 39 | `qualification-tests.log` |
| Current shared model | 1 | 3 | `shared-tests.log` |
| Trader display and finite/unstarted fallback | 2 | 34 | `web-tests.log` |
| Admin captured evidence | 1 | 15 | `admin-tests.log` |
| Marketing contract | 1 | 8 | `marketing-tests.log` |

The populated preservation regression first failed against the original draft because it cleared the historical attempt deadline and incremented its version (`migration-red.log`). It passes after removing conversion. The final fresh-install test applies the complete migration chain in a new factory-owned database and verifies five active weekly products linked to unlimited version 3, alongside historical version 2 with duration 30. Populated tests compare existing evaluation/account/purchase/payment/subscription/history rows, all version-2 values except its prospective ACTIVE→SUPERSEDED status, and copied phase-rule fields. Replay and unexpected-duration rollback also pass.

Weekly billing tests exercise actual synthetic renewal and settlement calls through days 31, 90 and 365, risk denial despite paid billing, and missed-renewal expiry. No payment provider was contacted. The qualification fixture retains its original historical pre-0032→0044 upgrade coverage without a fabricated override column. Both finite-unstarted API output and version-3 day-31 qualification are covered.

Database suites used only a task-owned PostgreSQL 16 Alpine container, `prop-venturas-br003-simplified-postgres`, with tmpfs storage and loopback port 55473. Environment: `APP_ENV=test`, `ALLOW_DESTRUCTIVE_TEST_DATABASE=true`, `MIGRATION_MODE=apply`, `MIGRATION_DEPLOYMENT_CONTEXT=test`, task-local `br003_test` base and factory-created isolated databases. No configured persistent URL was used for tests. The temporary container is removed after verification.

Additional successful checks:

- `pnpm exec turbo run typecheck lint build --filter=@propfirm/shared --filter=@propfirm/database --filter=@propfirm/api --filter=@propfirm/engine --filter=@propfirm/worker --filter=@propfirm/web --filter=@propfirm/admin --filter=@propfirm/marketing`: 28 successful tasks, including 14 cache hits (`checks.log`). Backend build dependencies were prepared before qualification (`backend-build.log`).
- Database lint/typecheck were repeated after the final migration-test change (`database-lint.log`, `database-typecheck.log`). Root integration TypeScript compilation passed (`integration-typecheck.log`).
- `pnpm db:check`, final changed-file Prettier and `git diff --check` passed. Historical integrity is recorded in `history-integrity.json`.
- Graphify provenance was current at initial discovery. A focused local 2,000-budget query had weak symbol matches, so material findings were verified directly in source. Final local graph refresh, JSON validation, provenance record and check are logged in `graph-final.log`; no hosted backend was used.

The build retains the existing Vite large-chunk advisory. These are focused local implementation results, not full CI, independent review, authenticated browser QA, provider proof or deployment evidence.

## Skills and review delivery

Used the installed ECC `database-migrations` skill for draft immutability, bounded catalog migration and disposable fixtures, and Superpowers `using-superpowers`, `test-driven-development` (including writing-good-tests) and `verification-before-completion` for scoped regression and evidence. The founder's supplied final specification defines the approved implementation. Used the project Graphify skill and direct CLI as authorized. No `.agents/skills/prop-venturas-*` skill was invoked in this simplification.

The exact final changed-file manifest and SHA256 hashes are in `output/br003/acceptance-delta-hashes.json`. The fresh request is `output/br003/ANTIGRAVITY-REVIEW-REQUEST.md`. It requests direct file/hash verification and independent read-only review; no PASS is claimed here. Staging, commit, push, PR, merge, persistent migration and deployment remain unauthorized.
