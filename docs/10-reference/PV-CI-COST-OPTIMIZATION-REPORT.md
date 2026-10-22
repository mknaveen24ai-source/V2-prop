# PV-CI-COST-001 + PV-CI-COST-002 optimization report

Date: 2026-10-22. Verdict: **READY_FOR_INDEPENDENT_REVIEW**. Evidence is local source, collection and synthetic CI-logic validation. Antigravity review and CTO acceptance remain required before Git delivery. No hosted CI, commit, push, PR, merge or deployment was performed.

## Baseline and isolation

Implementation worktree: `/home/prime24/pv-ci-optimization`, branch `task/pv-ci-cost-optimization`, unchanged HEAD `58552d2639490881496477d6d5e2e667b0e81571`, created from local `main`. No fetch/pull or assumption of current remote equality was made. Original main, its dirty Engine/UI/database work and CI count updates, and the other three pre-existing worktrees were preserved. No existing PV-CI-COST implementation was found. The older `task/ci-opt-001-parallel-fast` branch and its historical evidence were not changed.

The brief's 2,249 unit + 1,252 integration = 3,501 count predates two accepted Web tests. The actual committed baseline requires **2,251 + 1,252 = 3,503**. Dirty main's newer, unfinished counts are a separate future integration concern; none were imported or lowered here. Graphify was stale in original main and absent in the isolated worktree; discovery fell back to source and tests, without copying or certifying stale graphs.

## Architecture

| Responsibility                                         |                   Previous executed jobs |                         Candidate full-mode jobs |
| ------------------------------------------------------ | ---------------------------------------: | -----------------------------------------------: |
| Trusted mode selection                                 |                                        0 |                                                1 |
| Build prerequisites and package same-run outputs/cache |                                        1 |                                                1 |
| Quality + frontend build + supporting units            | 4 (quality, build, frontends, libraries) |                                     1 (`checks`) |
| Lint and typecheck                                     |                                        2 |                                                2 |
| Web and backend unit shards                            |                                        6 | 3 (two Web shards, one sequential backend group) |
| Integration groups with private PostgreSQL/Redis       |                                        6 |                                                5 |
| Report aggregation and authoritative validation        |                                        2 |                                   1 (`validate`) |
| **Total**                                              |                                   **21** |                                           **14** |

The YAML has nine job definitions and 15 expanded jobs including the inactive alternate documentation job. Full mode executes 14; documentation mode executes three (`selection`, `documentation`, `validate`). Frozen dependency installs fall from 19 full-mode runners to 12. Documentation mode installs frozen dependencies on its one formatting/verifier runner.

`prerequisites` still builds packages/Engine/Worker before API and publishes unchanged SHA/run/attempt-bound artifacts containing build outputs and Turbo cache with SHA-256 verification. Every consuming runner restores and validates them before work. Existing pnpm caching is retained; no new cross-run build-cache trust, remote cache service or paid infrastructure was introduced. The complete `pnpm build` gate remains; supported Turbo cache reuse avoids repeating prerequisite work within the run.

Backend grouping executes Engine shard 1, Engine shard 2, API shard 1 and API shard 2 sequentially. Supporting grouping executes Admin, Marketing, Support, boundaries, config, shared, database, contracts, providers and Worker sequentially after build/quality checks. Worker integration and the qualification integration selections execute sequentially within one runner's private PostgreSQL 17 and Redis 7 services. No separate runners share databases; the existing factory safeguards remain unchanged. The other database/API/Engine integration groups, Web shards, lint and typecheck remain parallel. Long lint/typecheck/build jobs were not all serialized together because historical timings would threaten the elapsed-time target. Timeouts remain ten minutes for full work and five for selection/docs/validation.

`validate` first checks all job/matrix results, then downloads separate per-group artifact directories and runs the original full report aggregator. It publishes verified coverage only after aggregation passes. There is no independent `reports` job now; its mandatory verification is inside `validate`. Artifact names still include SHA, run and attempt; `if-no-files-found: error`, per-shard counts/assertions, complete Git discovery, exactly-once file execution, report identity, baseline totals and original build archive checks are retained. A failed early combined step may prevent later selections executing, but cannot produce a successful final status.

## Documentation-only trust boundary

The exact allowlist is:

- `docs/03-development/testing-guide.md`
- `docs/10-reference/changelog.md`
- `docs/10-reference/PV-CI-COST-OPTIMIZATION-REPORT.md`

These prose files have no executable application/test consumers in the inspected baseline. `apps/marketing/src/test/static-contracts.test.ts` directly reads `docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md`; that file is denied, as are `docs/P0-004B-AUTO-QUALIFICATION.md`, retained contracts, all other docs, README files and agent guidance. Adding a source consumer for an allowlisted file requires reviewing this policy in that full-CI source change. No wildcard or extension-based allowlist exists.

Selection checks out the candidate merge with complete Git history, but executes only the self-contained classifier read from the immutable event base SHA into a temporary file. It does not execute the PR's proposed classifier, install PR dependencies or use privileged events. Permissions stay `contents: read`; classification checkout credentials are not persisted. Checkout itself uses its standard read token, so the approach also supports private repositories without unauthenticated manual fetching. No `pull_request_target`, self-hosted runner, ignored failure or `continue-on-error` was added.

The base classifier reads base/head SHAs from the event, requires valid complete Git objects and a single merge base, and inspects NUL-delimited raw changes from merge base to PR head. Only nonempty changes consisting entirely of modifications to existing regular `100644` allowlisted files qualify. Both current-base existence/mode and head UTF-8/nonbinary content are verified. New/deleted/renamed files, symlinks, executable bits, code/frontend/business/security/database changes, mixed changes, missing history, ambiguous evidence, unexpected events and classifier input errors require full CI. A missing base classifier selects full mode, allowing safe first-rollout bootstrap. A crashed classifier fails the selection job; the final status fails closed.

Every push to main selects full mode independently of changed paths. Every non-PR event is also rejected by the final gate if it claims docs mode. Docs mode independently rechecks its diff, runs whitespace and exact changed-file Prettier checks with frozen dependencies, and runs classifier/gate/report/artifact fixtures. The final gate requires all full jobs skipped and documentation successful only in verified docs mode. In full mode, documentation must be skipped and every full job/matrix must succeed. Missing/unknown output, failed/cancelled/skipped mandatory jobs and unexpected successful full jobs in docs mode are rejected. Application execution, dependency audit, full builds, lint, typecheck and schema checks are intentionally omitted only for this narrow docs mode; docs success is not full-suite execution evidence.

The unchanged concurrency policy cancels only superseded synchronize events for the same PR; main pushes retain separate groups. Required-check configuration was not accessed or modified. Hosted acceptance must confirm `validate` is the authoritative required status and reconcile any legacy required job names.

## Test preservation and local verification

Evidence directory: `/home/prime24/pv-ci-cost-optimization-evidence`. CI fixtures use synthetic Git objects and reports in disposable temporary directories, never project commits or application pass evidence. A byte comparison confirmed 1,196 tracked application/test/manifest/artifact files, including all 253 application test files, unchanged from HEAD (`preservation.json`).

| Local command/check                                                                      | Outcome and scope                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --offline --frozen-lockfile`                                               | PASS, pnpm 11.24.0, offline cached dependencies; lockfile unchanged                                                                                                                     |
| `node --test scripts/ci/*.test.mjs`                                                      | PASS, 8 top-level tests; real temporary Git diffs, trusted bootstrap shell, mode gates, mapping, report and archive fixtures                                                            |
| Original prerequisites Turbo build, then `pnpm --filter @propfirm/api build`             | PASS, local build outputs for collection; remote Turbo caching disabled, shared local worktree cache reported                                                                           |
| `node /home/prime24/pv-ci-cost-optimization-evidence/verify-mapping.mjs`                 | PASS, Vitest 4.1.11 collection: 253 files exactly once, 19 suites, 23 original shard selections, nine groups; original baseline suite/shard configuration and selection pairs unchanged |
| `pnpm db:check`                                                                          | PASS, Drizzle schema/migration metadata check; no database connection or migration                                                                                                      |
| Workflow YAML parser, dependency/condition assertions and `bash -n`                      | PASS, local PyYAML and shell syntax checks; nine definitions/14 executed full jobs/three docs jobs                                                                                      |
| `pnpm format:check`, explicit changed-doc Prettier and `git diff --check`                | PASS for implementation and changed documentation; see `root-format.log`, `docs-format.log` and `ci-tests.log`                                                                          |
| Full unit/integration execution, root lint/typecheck/build, dependency audit             | NOT RUN; outside focused CI-logic validation, audit would require network                                                                                                               |
| PostgreSQL/Redis application tests                                                       | NOT RUN; no database/container/service started or accessed                                                                                                                              |
| `actionlint`                                                                             | NOT RUN; unavailable locally, no installation/download performed                                                                                                                        |
| New hosted CI, actual billed minutes, hosted peak memory/CPU and exact-head elapsed time | NOT RUN / NOT VERIFIED while Actions minutes are exhausted                                                                                                                              |

Classifier cases cover each allowlisted path; multiple safe docs; forbidden application/frontend/Engine/billing/payout/ledger/auth/security/schema/workflow/dependency/contract changes; mixed changes; additions/deletions/renames; symlinks/executable bits; binary/invalid UTF-8; empty/missing/invalid diff evidence; base advancement; missing classifier bootstrap; hostile proposed classifier; crashed trusted classifier; main/other events; malformed event input; whitespace and formatter failures. Gate fixtures cover every required dependency in both modes, missing/extra jobs, every unexpected result and missing/invalid classifier output. Existing artifact fixtures retain missing/duplicate shards/reports, failed/skipped/pending/discarded assertions, changed commands/counts/identity, inconsistent/overlapping/incomplete inventories and changed build identity/checksum metadata. Synthetic success is labeled and never published as application coverage.

The preserved enforced totals are 2,251 unit/boundary and 1,252 integration executions. No assertions, test files, suite commands/filters, shard counts or baseline counts were removed or relaxed. `mapping.json` contains every collected file, shard and exact command. This establishes collection/selection preservation; execution proof still requires the hosted or equivalent isolated full run after approval. No `localhost:5433/propfirm_v2`, shared, staging or production database was accessed.

## Historical timings and projections

The brief supplies a historical baseline of approximately 39–42 billed minutes and 6–7 minutes elapsed. Locally cached hosted evidence independently contains:

| Cached run, dated 2026-10-20                                           | Jobs | Sum elapsed job minutes | Sum rounded job minutes | Overall elapsed |
| ---------------------------------------------------------------------- | ---: | ----------------------: | ----------------------: | --------------: |
| main run `39393087391`, SHA `c4ea42e6049fcbbba4c9a90e8681316d1d2c565c` |   21 |                   31.18 |                      39 |           6m03s |
| PR run `39390345486`, SHA `f4e58ec8a3b7ce7de4701894588e3103647f1608`   |   21 |                   30.45 |                      40 |           6m50s |

Cached JSON paths are `/home/prime24/pipzora-local-catalog-compat-001/output/local-catalog-compatibility-001/main-merge/main-ci-final.json` and `/home/prime24/pipzora-local-catalog-compat-001/output/local-catalog-compat-ci-fix-001/pr-delivery/ci-run-final.json`. Their SHA-256 hashes are `446b68230f3aadca005e0997c0155a00496fd7fada290e27df8ee8d38920b0d8` and `79c85bbd8fc6aa9271984412e59c351194654eb6dce6766b0ae9d08570ab5fd2`. These are historical cached job timestamps, not live queries, invoices or proof for this candidate. Rounded figures use `sum(ceil(job_seconds / 60))` as a cost proxy; account/repository billing rules were not checked.

The conservative model retains historical long jobs, adds one classifier runner, and replaces short-job setup repetition with sequential original task steps. Example projections: backend 78s, combined checks 250s, lifecycle integration 72s, selection 12s, final validation 15s. The original database integration remains the longest downstream job at 284s; lint remains 180s and typecheck 133s. Full-model total is 28.57 raw minutes / **36 rounded runner minutes**, with a nominal critical path of approximately **6m16s** including modest scheduling gaps. Allow **34–40 rounded minutes and 6–8 minutes elapsed** until measured. There is no evidence to claim the 20–25-minute full-CI target has been achieved, and ≤7 minutes is not guaranteed. The safe grouping removes seven full runners/installs and their rounding/setup overhead; it does not erase the underlying mandatory execution time.

Documentation mode is projected at **3–5 rounded minutes**, approximately **1–2 minutes elapsed** with warm dependency caches and available runners. Three minimum rounded jobs alone imply roughly three runner minutes. Frozen dependency installation, full-history checkout, formatter/verifier execution, cold caches and queueing may increase it. These estimates are aspirational, not hosted measurements. The main economic improvement is avoiding application CI for the narrow verified docs-only case.

Remaining assumptions: runner availability, Ubuntu image, cache/install/artifact/network speeds, present source/runtime timing, hosted memory/CPU headroom, action expression/matrix semantics and required-check settings. Local shared-cache build times cannot predict clean hosted performance. No self-hosting, extra resources, wider skip rules, lower counts or concurrency-induced database sharing were used to force the targets.

## Risks, rollback and post-reset checklist

Consolidation delays quality feedback until prerequisites and makes supporting tests depend on quality success. It also places more sequential work in one runner; the estimated checks job remains below the historical database critical path, but hosted variance and peak resources are unmeasured. Future test growth may require splitting groups again. Full-history classification adds cloning cost. The exact allowlist may become unsafe if new executable consumers are added, so consumer review is required when source begins reading those documents. Source changes themselves select full CI. Required legacy job names may need founder/CTO configuration review.

Rollback before delivery: preserve this reviewable worktree and choose the unchanged accepted baseline for any future delivery; do not reset/delete dirty worktrees. After separately authorized delivery, a reviewed follow-up patch can restore the previous workflow/group/gate definitions from baseline `58552d2`, remove the classifier/tests and reverse these documentation additions. Do not lower baselines when rebasing this work onto later accepted application tests. A publication rollback requires its own explicit authorization and full validation.

After Actions minutes reset, and only after Antigravity review, CTO acceptance and explicit Git delivery/run authorization:

1. Confirm task HEAD, accepted review manifest and all mandatory source counts against the then-current accepted baseline; integrate newer legitimate test-count changes without importing unfinished work.
2. Confirm branch protection requires authoritative `validate`; resolve legacy `quality`/`build`/`reports`/matrix check names before accepting lightweight PRs.
3. Run exact-head full CI and reconcile 2,251 + 1,252 (or later approved) executed tests, all files, 23 shards, identity/checksum artifacts and every mandatory gate.
4. Exercise safe docs, mixed/code, marketing-contract, schema and classifier-change PRs. Confirm only exact safe modifications obtain docs mode, including forks/private-repository checkout access and bootstrap behavior.
5. Exercise classifier failure, missing evidence/artifacts, failed assertions, unexpected skips, cancelled matrix children and missing output; `validate` must fail.
6. Verify every main push runs full mode, and PR synchronize cancellation cannot cancel unrelated PRs or main pushes.
7. Measure job start/end/queue time, per-job billed rounding, cache state, artifact overhead and peak runner resources. Compare cold/warm runs, verify ≤7-minute behavior, and report actual savings without substituting estimates.
8. If the real result exceeds resource/time budgets, split only the affected runner groups while preserving every original selection and gate. Reassess the 20–25-minute aspiration using measured evidence; do not weaken verification.

Stop boundary: local implementation and verification only. No publication, paid services, existing development environment changes or deployment are authorized by this report.
