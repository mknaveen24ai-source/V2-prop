# Testing guide

**Status:** commands verified against package manifests and CI. Coverage presence is not a passing test run. Current documentation checks are in the [DOCS-002 report](../10-reference/docs-002-implementation-report.md); the [DOCS-001 report](../10-reference/docs-001-implementation-report.md) is historical.

## Checks by risk

| Change                | Appropriate evidence                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown/skills       | Complete tracked + untracked scope, relative links/source paths, format, frontmatter, secret scan, protected-file and worktree hashes |
| Policy or DTO         | Focused domain/schema tests and package typecheck                                                                                     |
| Financial persistence | Isolated PostgreSQL tests covering replay, concurrency, locks and historical snapshots                                                |
| API security          | Controller HTTP tests plus durable persistence/ownership evidence                                                                     |
| Engine state/recovery | Domain/service tests plus runtime and financial PostgreSQL integration                                                                |
| UI interaction        | Component tests and real browser QA for affected states/layouts                                                                       |
| Release               | Required repository gates, migrations, deployment smoke/recovery and explicit release authorization                                   |

## Repository commands

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm db:check
pnpm test
pnpm db:test:integration
```

Root `test` runs import-boundary tests before package tests. Root `db:test:integration` runs database, API, Engine and Worker integration scripts. The qualification harnesses under [tests/integration](../../tests/integration/) compose built API, Engine, Worker and database artifacts. Both P0-004B and P0-004C are mandatory through `db:test:integration` and the CI `qualification-integration` group. Current weekly-tier analytics is mandatory in the API integration selection; obsolete product administration is decommissioned. The root `typecheck` includes the entire root integration harness configuration:

```bash
pnpm exec vitest run tests/integration/p0-004b-auto-qualification.integration.test.ts --hookTimeout=30000
pnpm exec vitest run tests/integration/p0-004c-order-terminal-reevaluation.integration.test.ts --hookTimeout=30000
pnpm exec tsc -p tests/integration/tsconfig.json --noEmit
```

Build packages, Engine and Worker before API, then package the same-run artifacts. API integration test sources import built Engine modules, so building them concurrently on a clean checkout is insufficient. CI requires API, Engine, Worker, config and database outputs, source/run/attempt identity and the archive checksum before executing selections. The reports gate compares all shard unions with independent Git discovery of every application test file and rejects cross-suite duplication.

Build first. A stale `@propfirm/contracts` output can masquerade as a missing feature export.

## Database tests

Use an isolated local database ending in `_test`, `APP_ENV=test`, `NODE_ENV=test`, `ALLOW_DESTRUCTIVE_TEST_DATABASE=true`, `MIGRATION_MODE=apply` and `MIGRATION_DEPLOYMENT_CONTEXT=test`; provide local Redis where the suite needs it. [Database test utilities](../../packages/database/src/test-utils/) enforce safeguards and may create/destroy independent databases. These commands write test databases; never run them against development/shared/production data.

[CI](../../.github/workflows/ci.yml) provisions PostgreSQL 17 and Redis 7, installs frozen dependencies, audits dependencies, and runs format/lint/typecheck/build/schema/unit/integration gates. A source workflow is not proof that current CI is green.

## Documentation formatting

The existing [Prettier ignore file](../../.prettierignore) ignores `docs`. Explicit documentation checks must override that ignore path and name only authorized Markdown:

```bash
pnpm exec prettier --check --ignore-path /dev/null README.md apps/marketing/README.md 'docs/**/*.md' '.agents/skills/prop-venturas-*/SKILL.md' '.agents/rules/*.md'
```

On environments without `/dev/null`, use an empty temporary ignore file. The explicit Prop Venturas glob preserves ignored upstream shadcn documentation/assets. Formatting writes must use an explicit changed-document allowlist; final verification uses CHECK mode. Do not run repository-wide `format` during a bounded docs task.

## Payment and compatibility checks

Use the provider tests in `packages/providers/src/payments/nowpayments/` (client, lossless JSON, IPN signature profiles, provider), the config test `packages/config/src/nowpayments-config.test.ts`, the API policy and controller tests (`apps/api/src/modules/commerce/domain/nowpayments-policy.test.ts`, `.../presentation/nowpayments-ipn.controller.test.ts`) and the isolated-database settlement and inbox suites (`.../infrastructure/nowpayments-settlement.integration.test.ts`, `payment-inbox.integration.test.ts`) for source-contract regressions. They use synthetic fixtures and a fake provider only; no live NOWPayments merchant was contacted. Durable changes need isolated payment, inventory, bundle and lifecycle PostgreSQL tests. A documentation task must not apply migrations or contact a live processor simply to obtain a pass. Plisio is retired; its history is in the [Plisio notice](../07-commerce/plisio-integration.md#existing-test-entry-points) and no Plisio test is a current gate.

`pnpm --filter @propfirm/marketing test` covers marketing UI and static contracts. Since Phase 11 it reads the approved prices from `packages/shared/src/challenge-products/rolling-prices.ts` and the generated `weekly-products.json`, not from `docs/44-PROP-VENTURAS-LABS-PRODUCT-CONTRACT.md` (now a compatibility pointer). Keep the marketing source-comment path `docs/P0-004B-AUTO-QUALIFICATION.md` and do not modify tests to accommodate deletions. If the task worktree lacks dependencies, do not install automatically; label missing checks NOT RUN and any baseline-checkout test evidence separately.

## Rolling model suites (PV-ROLLING-MODEL-002)

Each suite below exists in source; whether it passed is recorded only in the dated phase reports under `output/pv-rolling-model-002/phase*/reports/` and the [progress file](../engineering/PV-ROLLING-MODEL-002-PROGRESS.md), never inferred from this list. Counts are pinned in `scripts/ci/tests.mjs`; the final cross-phase run is the coordinator's final stage and is NOT VERIFIED here.

| Area                          | Suites (source paths)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared time, prices, quotes   | `packages/shared/src/time/rolling-subscription.test.ts`, `challenge-products/rolling-prices.test.ts`, `pricing/rolling-quote.test.ts`                                                                                                                                                                                                                                                                                                              |
| Contracts                     | `packages/contracts/src/account-lifecycle/*.test.ts`, `rolling-billing/*.test.ts`                                                                                                                                                                                                                                                                                                                                                                  |
| Database authority and schema | `packages/database/src/operations/{account-lifecycle-authority,subscription-authority,authority-generation,rolling-adoption,rolling-cutover}.test.ts`; `src/*.integration.test.ts` for `account-lifecycle-*`, `rolling-*` (billing, coverage grant, lifecycle, adoption, cutover), `boundary-day-release-schema`, `payout-lifecycle-authority`, `evaluation-qualification-payout-guards`, `nowpayments-schema`, and `legacy-write-seal` (untracked new file) |
| API billing and lifecycle     | `apps/api/src/modules/billing/rolling-billing*.test.ts`, `account-lifecycle/*.test.ts`, `account-operations/boundary-day-release.integration.test.ts`                                                                                                                                                                                                                                                                                              |
| API payouts and Proceed       | `apps/api/src/modules/payouts/**/payout-proceed*.test.ts`, `drizzle-universal-payout-rolling.integration.test.ts`, `payout-rolling-races.integration.test.ts`                                                                                                                                                                                                                                                                                      |
| API qualification             | `apps/api/src/modules/challenges/**/*qualification*.test.ts`, `completion-policy.boundary.test.ts`                                                                                                                                                                                                                                                                                                                                                 |
| API cutover                   | `apps/api/src/rolling-cutover-composition.test.ts`, `rolling-cutover-http.integration.test.ts`, `platform/http/authority-generation.guard.test.ts`                                                                                                                                                                                                                                                                                                 |
| Engine                        | `apps/engine/src/modules/orders/**/account-lifecycle-recovery*.test.ts`, `risk/infrastructure/lifecycle-risk-termination.test.ts`, `postgres-utc-risk-boundary.integration.test.ts`, `runtime/application/engine-account-lifecycle-service.test.ts`                                                                                                                                                                                                |
| Worker                        | `apps/worker/src/account-lifecycle-worker.test.ts`, `account-lifecycle-api.client.test.ts`, `authority-generation-gate.test.ts`, `main-lifecycle-cutover.test.ts`, `worker-lifecycle.integration.test.ts`                                                                                                                                                                                                                                          |
| Frontends                     | `apps/web/src/test/{account-lifecycle-timers,rolling-billing-ui,rolling-capability,rolling-payouts-route}.test.*`, `apps/admin/src/test/{boundary-release-routes,payout-proceed-routes,rolling-capability-gate}.test.*`, `apps/support/src/test/account-lifecycle-context.test.tsx`                                                                                                                                                                |

Database and integration suites need a disposable database and Redis; the isolated-database helper refuses non-test databases. The retired calendar-billing suites (`weekly-billing.integration.test.ts`, `weekly-billing.test.ts`, the Worker `funded-inactivity` suites) are deleted in the Phase 10 working tree (`packages/shared/src/time/weekly-billing.test.ts`, `apps/api/.../weekly-billing.integration.test.ts`, `apps/worker/src/funded-inactivity.integration.test.ts`; the Engine `funded-inactivity.integration.test.ts` remains and now uses a legacy claim fixture); the old unlimited-evaluation upgrade suites in the dated records below are historical.

## Unit-test coverage baseline (PV-PROD-READY-001, T-02)

Coverage uses V8 (`@vitest/coverage-v8@5.0.5`, same version as Vitest). It covers each package's unit tests only (the same file set as its `test` script), with no database. `pnpm test` is unchanged. Thresholds sit in each package's `vitest.config.ts` and equal the baseline rounded down to the whole percent. Money and risk packages: `apps/engine` (risk, drawdown, liquidation, orders), `apps/api` (payouts, billing, affiliates, commerce ledger), `packages/database` (financial persistence and migrations), `packages/shared` (decimal, pricing and challenge rules).

Run, from the repository root (the API needs the same test environment as CI: `APP_ENV=test`, `NODE_ENV=test`, `DATABASE_URL` and `REDIS_URL` set; unit tests do not connect):

```bash
pnpm --filter @propfirm/engine test:coverage
pnpm --filter @propfirm/api test:coverage
pnpm --filter @propfirm/database test:coverage
pnpm --filter @propfirm/shared test:coverage
```

| Package             | Lines  | Branches | Functions | Statements | Date       | Commit    |
| ------------------- | ------ | -------- | --------- | ---------- | ---------- | --------- |
| `apps/engine`       | 57.97% | 52.72%   | 61.07%    | 56.43%     | 2026-11-16 | `f1e8f1d` |
| `apps/api`          | 32.63% | 29.42%   | 30.18%    | 32.51%     | 2026-11-16 | `f1e8f1d` |
| `packages/database` | 39.20% | 41.89%   | 16.56%    | 38.76%     | 2026-11-16 | `adfcf0d` |
| `packages/shared`   | 83.49% | 71.06%   | 89.76%    | 81.59%     | 2026-11-16 | `f1e8f1d` |

## Reporting

Record commands, date, environment and actual exit/results. Report NOT RUN for absent dependencies and NOT VERIFIED for unresolved required gates. Old baseline lint or integration reports are historical evidence until reproduced; do not silently repair unrelated application tests.

Related: [development workflow](development-workflow.md), [local setup](local-setup.md), [current state](../11-roadmap/current-state.md).

## Dated validation records

The task sections below (MANUAL-NEWS-001, LEGACY-PURGE-002 and the PV-CI reports) are dated records with the counts and results of that time. Several suites they count or mention were removed when development-only policy dropped support for upgrading older databases: the historical Forex Factory suites that replayed migration 0043, the populated-cutover database scenario, the legacy-catalog purge and local-catalog compatibility suites, the other `*-upgrade` integration suites and the migration 0040 preflight. Current expected counts live in `scripts/ci/tests.mjs`; the removed suites no longer run.

## MANUAL-NEWS-001 validation

The mandatory CI selections retain their existing filters and strict failure/skip/coverage checks. Manual authority adds seven contract checks, fifteen Admin HTTP checks, three Admin UI checks, twenty-six PostgreSQL authority scenarios, one populated-cutover scenario and one Worker retirement check: expected totals are 2,183 units and 1,121 integrations. The existing eight Engine news scenarios and twenty-six RC1 recovery scenarios now publish through the manual authority. See [calendar persistence and test boundaries](../04-backend/manual-news-calendar.md).

Historical Forex Factory suites run explicitly against migration 0043, with test-only planner compatibility functions retaining original window-end semantics. They do not establish manual-authority proof. F09-COVERAGE-001 restores the three formerly omitted integration suites: three product-administration, twenty-two qualification and fifteen terminalization executions. Combined expected application totals are 2,183 units and 1,161 integrations (3,344 executions), 243 files, 23 shard records, 14 groups and 21 mandatory workflow jobs. The manual-news counts above remain unchanged. FinanceCalendar changes and provider activation are excluded. Local reports, source hashes and the independent post-review prompt are external to the repository in `/home/prime24/manual-news-001-evidence`.

## LEGACY-PURGE-002 validation

The catalog purge appends migration 0045 without rewriting migrations 0000–0044 or their historical checksums. Deployment safety comes from the exact complete retired seed manifest (150 records), dependency locks and reference scans, atomic rollback and full current weekly catalog/rule validation. A partial or inconsistent catalog fails closed. An already-clean database passes only after the same complete validation. Migration SQL needs no local/test connection flags. Production/staging initialization tests run only in positively verified factory-created disposable databases using synthetic connection contexts.

Destructive test setup still requires `APP_ENV=test`, `ALLOW_DESTRUCTIVE_TEST_DATABASE=true`, `MIGRATION_MODE=apply`, matching test context and safe factory database identities. These test restrictions remain separate from normal deployment migration authority. For retained evidence, `PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES=true` affects only generated databases. `TRUNCATE ... CASCADE` and trigger-disabling fixture setup must remain confined to verified disposable test resources. The converted commerce, inventory and payment regressions use fresh factory databases per scenario. Historical upgrade proofs stop at their actual migration boundary; historical account reading, financial evidence and replay remain covered.

Expected CI totals are **2,195 unit/boundary and 1,185 integration executions**, across **245 selected files**, 23 shard records and 14 groups. The 22 purge cases include fresh unset/local/test/staging/production contexts, exact deletion, current-weekly account preservation, partial manifest rejection, clean-state validation, UUID, numeric and composite cascading-FK protection and rollback. Two additional dashboard cases preserve historical two/three-step account parsing without enabling retired product purchases. The five CI verifier tests remain separate. Collection counts alone are not execution proof; exact executed results and Git/CI provenance are recorded in the project changelog and task evidence.

## PV-CI-COST-001 / PV-CI-COST-002: local CI optimization

> Consolidation record (2026-10-22): both original optimization candidates are now committed and merged locally with unfinished application work. Counts and PV-CI-FINAL-001 results below describe the original accepted-main candidate. The consolidated declared baseline is 2,361 unit/boundary plus 1,307 integration cases; execution of the integrated application suites is a separate claim.

The PV-CI-COST-003 candidate at accepted-main baseline `c4ea42e6049fcbbba4c9a90e8681316d1d2c565c` retains **2,249 unit/boundary and 1,252 integration tests** (3,501 total), 252 application test files and 23 original shard selections. Counts describe enforced baselines. PV-CI-FINAL-001 subsequently executed all 3,501 instances locally; the results below distinguish that failed run from collection and fixture evidence. It groups the selections into nine runner groups: three unit matrix children, supporting units in the combined build/quality job, and five integration children. Original test commands, workers, filters, shards, timeouts and artifact checks remain intact.

Full CI executes 14 jobs. A strict documentation-only PR executes three: `selection`, `documentation`, and the authoritative `validate`. Every push to `main` requires full CI. The classifier executes from the PR base commit, compares immutable event base/head Git objects, and accepts only modified, existing, regular UTF-8 files at these exact paths:

- `docs/03-development/testing-guide.md`
- `docs/10-reference/changelog.md`
- `docs/10-reference/PV-CI-COST-OPTIMIZATION-REPORT.md`

All other paths, additions/deletions/renames, executable/symlink modes, mixed changes, invalid evidence and unavailable base classifiers select full CI. A crashed classifier fails selection and final validation. There is no `docs/**` or Markdown-extension exemption. The `docs/44-PROP-VENTURAS-LABS-PRODUCT-CONTRACT.md` compatibility pointer (formerly consumed by a marketing test) and retained contracts always select full CI. Any new executable documentation dependency requires reassessing this allowlist in a full-CI change.

Documentation mode rechecks the diff, checks whitespace and Prettier on the exact changed paths using frozen dependencies, and runs the CI verifier fixtures. Full mode additionally requires all build, format, audit, lint, typecheck, schema and application-test jobs; `validate` downloads and aggregates every original report before publishing verified coverage. Unexpected skips, failed classifiers, incomplete matrix reports and identity/count mismatches fail validation. Lightweight success does not certify execution of the full application suites.

Focused local verification:

```bash
node --test scripts/ci/*.test.mjs
pnpm exec prettier --check .github/workflows/ci.yml scripts/ci/*.mjs
```

The [optimization report](../10-reference/PV-CI-COST-OPTIMIZATION-REPORT.md) records historical timing evidence, estimates, local results, limitations, rollback and the hosted validation checklist. This candidate remains uncommitted for second Antigravity review and CTO acceptance; hosted CI has not been triggered.

## PV-CI-FINAL-001 actual local execution

On 2026-10-22 the accepted-main candidate executed all 3,501 application instances across all 252 original files and 23 shard selections exactly once: **2,249 units passed; 1,249 integrations passed and three timed out; zero skipped or not run**. The three failures are existing BR003 catalog-rejection cases at `packages/database/src/unlimited-evaluation-upgrade.integration.test.ts:328`, each exceeding its unchanged 5,000ms deadline. No application source, assertion, test selection or timeout was changed. The actual aggregator rejects this run; complete local acceptance is not claimed.

PostgreSQL 17.11 and Redis 7.4.11 ran in newly created, positively identified disposable containers. A private network namespace routed the existing hard-coded Redis test endpoints to the disposable service, preserving the host's existing services. Explicit test-only environment variables and the existing generated-database factory safeguards were retained. Only the exact task containers and their attached anonymous volumes were removed after recording evidence. No development/shared/staging/production database was used.

Eight CI verifier tests passed; a separate read-only inspection rejected all 156 invalid report/gate/coverage cases. Formatting (including explicit changed-doc checks), lint, typecheck, the production build, schema metadata, actual build artifact pack/restore, existing actionlint and YAML/shell checks passed. Dependency audit exhausted advisory-service timeout retries and remains unverified. Verdict: **LOCAL_VERIFICATION_PARTIAL**. The [final report](../10-reference/PV-CI-COST-OPTIMIZATION-REPORT.md) and `/home/prime24/pv-ci-final-001-evidence` contain actual command logs, JSON execution reports, failure diagnosis, manifests and the hosted follow-up checklist. Independent Antigravity review, CTO acceptance and separately authorized Git delivery remain pending.
