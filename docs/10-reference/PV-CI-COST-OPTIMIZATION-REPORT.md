# PV-CI-FINAL-001 final local verification

> Consolidation record (2026-10-22): this report describes the pre-consolidation accepted-main candidate and its historical execution evidence. That candidate is now preserved in WIP commit `5a643a877f32d6ce553bfe71994d172811b69746` and merged locally with the other project work. The earlier PR62-based candidate is preserved in `765ff2333ddc35f584eebbd05f204542b1da99de`. Statements below about unchanged application sources, no commits and 3,501 executions apply to those original verification snapshots, not the consolidated tree. Current declared CI baselines are 2,361 unit/boundary and 1,307 integration cases; these are not an execution claim. Remote publication remains blocked by unverified deployment triggers and failed PR checks.

Date: 2026-10-22 (Asia/Kolkata). Verdict: **LOCAL_VERIFICATION_PARTIAL**. Actual application execution and available engineering checks are recorded below. Three existing BR003 database cases exceeded their unchanged five-second limit; dependency auditing could not complete because the advisory endpoint timed out after retries. Full local acceptance is not achieved. No hosted CI pass, billing result, production readiness, Antigravity acceptance or CTO acceptance is claimed.

## Baseline, scope and lineage

Worktree: `/home/prime24/pv-ci-optimization-main`; branch: `task/pv-ci-cost-optimization-main`; unchanged accepted-main HEAD: `c4ea42e6049fcbbba4c9a90e8681316d1d2c565c`. Accepted-main ancestry passes and there are zero commits after that base. Old PR #62 head `58552d2639490881496477d6d5e2e667b0e81571` is not an ancestor. No PR #62 application changes were imported. Application, financial/trading, test, dependency and schema sources remain identical to accepted main. The existing eight-file candidate was preserved; this completion pass changes only its two documentation files because inspection found no confirmed optimization defect requiring implementation changes.

The earlier PR #62-based 534/2,251/3,503/253 figures remain excluded. Accepted-main requires Web 532, unit/boundary 2,249, integration 1,252, total 3,501 and 252 test files. Collection-only PV-CI-COST-003 evidence is historical; the actual execution evidence in this report supersedes its NOT RUN application-suite entries.

Evidence: `/home/prime24/pv-ci-final-001-evidence`. `initial-manifest.json` and `initial-candidate/` preserve the starting candidate; `lineage-scope.json`, final source manifests and worktree snapshots establish delivery scope. The original Antigravity review and its lineage correction are documented in `/home/prime24/pv-ci-cost-003-evidence`; that review does not approve this final candidate. Branch-protection verification remains an external integration prerequisite. Graphify has no graph in this worktree, so the mandated provenance attempt failed and source inspection was used. No stale graph was copied or certified.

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

| Job definition | Full executed children | Docs executed children | Timeout minutes |
| -------------- | ---------------------: | ---------------------: | --------------: |
| selection      |                      1 |                      1 |               5 |
| documentation  |                      0 |                      1 |               5 |
| prerequisites  |                      1 |                      0 |              10 |
| checks         |                      1 |                      0 |              10 |
| lint           |                      1 |                      0 |              10 |
| typecheck      |                      1 |                      0 |              10 |
| unit           |                      3 |                      0 |              10 |
| integration    |                      5 |                      0 |              10 |
| validate       |                      1 |                      1 |               5 |
| **Total**      |                 **14** |                  **3** |                 |

The YAML has nine job definitions and 15 expanded jobs including the inactive alternate documentation job. Full mode executes 14; documentation mode executes three (`selection`, `documentation`, `validate`). Frozen dependency installs fall from 19 full-mode runners to 12. Documentation mode installs frozen dependencies on its one formatting/verifier runner.

`prerequisites` still builds packages/Engine/Worker before API and publishes unchanged SHA/run/attempt-bound artifacts containing build outputs and Turbo cache with SHA-256 verification. Every consuming runner restores and validates them before work. Existing pnpm caching is retained; no new cross-run build-cache trust, remote cache service or paid infrastructure was introduced. The complete `pnpm build` gate remains; supported Turbo cache reuse avoids repeating prerequisite work within the run.

Backend grouping executes Engine shard 1, Engine shard 2, API shard 1 and API shard 2 sequentially. Supporting grouping executes Admin, Marketing, Support, boundaries, config, shared, database, contracts, providers and Worker sequentially after build/quality checks. Worker integration and the qualification integration selections execute sequentially within one runner's private PostgreSQL 17 and Redis 7 services. No separate runners share databases; the existing factory safeguards remain unchanged. The other database/API/Engine integration groups, Web shards, lint and typecheck remain parallel. Long lint/typecheck/build jobs were not all serialized together because historical timings would threaten the elapsed-time target. Timeouts remain ten minutes for full work and five for selection/docs/validation.

`validate` first checks all job/matrix results, then downloads separate per-group artifact directories and runs the original full report aggregator. It publishes verified coverage only after aggregation passes. There is no independent `reports` job now; its mandatory verification is inside `validate`. Artifact names still include SHA, run and attempt; `if-no-files-found: error`, per-shard counts/assertions, complete Git discovery, exactly-once file execution, report identity, baseline totals and original build archive checks are retained. A failed early combined step may prevent later selections executing, but cannot produce a successful final status.

## Documentation-only trust boundary

The exact allowlist is:

- `docs/03-development/testing-guide.md`
- `docs/10-reference/changelog.md`
- `docs/10-reference/PV-CI-COST-OPTIMIZATION-REPORT.md`

These prose files have no executable application/test consumers in the inspected baseline. `apps/marketing/src/test/static-contracts.test.ts` directly reads `docs/44-PROP-VENTURAS-LABS-PRODUCT-CONTRACT.md`; that file is denied, as are `docs/P0-004B-AUTO-QUALIFICATION.md`, retained contracts, all other docs, README files and agent guidance. Adding a source consumer for an allowlisted file requires reviewing this policy in that full-CI source change. No wildcard or extension-based allowlist exists.

Selection checks out the candidate merge with complete Git history, but executes only the self-contained classifier read from the immutable event base SHA into a temporary file. It does not execute the PR's proposed classifier, install PR dependencies or use privileged events. Permissions stay `contents: read`; classification checkout credentials are not persisted. Checkout itself uses its standard read token, so the approach also supports private repositories without unauthenticated manual fetching. No `pull_request_target`, self-hosted runner, ignored failure or `continue-on-error` was added.

The base classifier reads base/head SHAs from the event, requires valid complete Git objects and a single merge base, and inspects NUL-delimited raw changes from merge base to PR head. Only nonempty changes consisting entirely of modifications to existing regular `100644` allowlisted files qualify. Both current-base existence/mode and head UTF-8/nonbinary content are verified. New/deleted/renamed files, symlinks, executable bits, code/frontend/business/security/database changes, mixed changes, missing history, ambiguous evidence, unexpected events and classifier input errors require full CI. A missing base classifier selects full mode, allowing safe first-rollout bootstrap. A crashed classifier fails the selection job; the final status fails closed.

Every push to main selects full mode independently of changed paths. Every non-PR event is also rejected by the final gate if it claims docs mode. Docs mode independently rechecks its diff, runs whitespace and exact changed-file Prettier checks with frozen dependencies, and runs classifier/gate/report/artifact fixtures. The final gate requires all full jobs skipped and documentation successful only in verified docs mode. In full mode, documentation must be skipped and every full job/matrix must succeed. Missing/unknown output, failed/cancelled/skipped mandatory jobs and unexpected successful full jobs in docs mode are rejected. Application execution, dependency audit, full builds, lint, typecheck and schema checks are intentionally omitted only for this narrow docs mode; docs success is not full-suite execution evidence.

The unchanged concurrency policy cancels only superseded synchronize events for the same PR; main pushes retain separate groups. Required-check configuration was not accessed or modified. Hosted acceptance must confirm `validate` is the authoritative required status and reconcile any legacy required job names.

## Actual application execution and quality results

All **3,501 original application test instances were executed once across all 252 files and 23 shard selections**. Actual results: **3,498 passed, three failed, zero skipped/pending/todo, zero not run**. Unit/boundary: **2,249/2,249 passed**; integration: **1,249 passed, three failed out of 1,252**. Twenty-two shard reports passed; one failed. `execution-reconciliation.json` independently normalizes the failed shard's raw absolute filenames and verifies the exact selected-file manifests, 252-file union without duplication and actual assertion statuses. This is failed-run execution evidence, not an accepted full-suite pass.

| Original shard                | Files | Passed | Failed |
| ----------------------------- | ----: | -----: | -----: |
| `admin-1`                     |    15 |    134 |      0 |
| `api-1`                       |    24 |    320 |      0 |
| `api-2`                       |    23 |    271 |      0 |
| `api-integration-1`           |    17 |    319 |      0 |
| `api-integration-2`           |    17 |    178 |      0 |
| `boundaries-1`                |     1 |      5 |      0 |
| `config-1`                    |     1 |     63 |      0 |
| `contracts-1`                 |     5 |     21 |      0 |
| `database-1`                  |     5 |    123 |      0 |
| `database-integration-1`      |    31 |    371 |      3 |
| `engine-1`                    |    19 |    232 |      0 |
| `engine-2`                    |    19 |    262 |      0 |
| `engine-integration-1`        |    12 |    302 |      0 |
| `marketing-1`                 |     3 |     67 |      0 |
| `news-recovery-integration-1` |     1 |     26 |      0 |
| `providers-1`                 |     7 |     69 |      0 |
| `qualification-integration-1` |     2 |     39 |      0 |
| `shared-1`                    |    10 |     82 |      0 |
| `support-1`                   |     3 |     44 |      0 |
| `web-1`                       |    16 |    233 |      0 |
| `web-2`                       |    15 |    299 |      0 |
| `worker-1`                    |     3 |     24 |      0 |
| `worker-integration-1`        |     3 |     14 |      0 |

The database shard reported 371 passed and three five-second timeouts in `packages/database/src/unlimited-evaluation-upgrade.integration.test.ts:328`:

- rejects incorrect v3 non-duration field without repairing catalog data;
- rejects missing weekly product without repairing catalog data;
- rejects unexpected canonical model without repairing catalog data.

These existing parameterized test bodies create disposable databases and run historical migrations. The suite source, original `--maxWorkers=2 --hookTimeout=30000` command, default test deadline and selections are unchanged from accepted main. The local report shows timeout failures rather than failed business assertions. A cause such as host load/I/O variance has not been established; unchanged source alone does not prove a clean-baseline execution would pass. `database-timeout-diagnosis.json` preserves exact names/durations and scope analysis. No timeout, application assertion, fixture, business rule or migration was modified, and no failed selection was repeated or replaced to manufacture success.

`node scripts/ci/tests.mjs aggregate /home/prime24/pv-ci-final-001-evidence/reports` **rejects** the actual run with `Incomplete command: database-integration-1` (exit 1). The failed command's record correctly remains incomplete (`exit: null`). No successful `summary.json` or accepted coverage was published. Full local acceptance remains blocked by these failures and the unavailable audit.

| Command/check                                                                                                                                                    | Result                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --test scripts/ci/*.test.mjs`                                                                                                                              | PASS: 8 top-level CI tests, 0 failed, 0 skipped; synthetic fixtures remain separate                                                             |
| Prerequisites: `pnpm exec turbo run build --filter='./packages/*' --filter=@propfirm/engine --filter=@propfirm/worker`, then `pnpm --filter @propfirm/api build` | PASS: required build dependency order                                                                                                           |
| `node scripts/ci/build-artifact.mjs pack` and `restore` against actual outputs                                                                                   | PASS: actual archive identity/checksum/required outputs                                                                                         |
| `pnpm format:check`                                                                                                                                              | PASS                                                                                                                                            |
| Explicit Prettier on both changed Markdown files, with `--ignore-path /dev/null`                                                                                 | PASS; docs excluded by the ordinary root ignore are checked explicitly                                                                          |
| `pnpm lint`                                                                                                                                                      | PASS: 19 Turbo tasks                                                                                                                            |
| `pnpm typecheck`                                                                                                                                                 | PASS, including root integration harness configuration                                                                                          |
| `pnpm build`                                                                                                                                                     | PASS: full production build, all 13 tasks successful (8 cached); no deployment                                                                  |
| `pnpm db:check`                                                                                                                                                  | PASS: schema/migration metadata only                                                                                                            |
| Existing `actionlint` 1.7.12 binary against candidate workflow                                                                                                   | PASS; found locally, no download/install                                                                                                        |
| Duplicate-key YAML/dependency/condition parser and `bash -n`                                                                                                     | PASS: nine job definitions, 14 full / 3 docs children, all 29 shell run blocks                                                                  |
| Exact baseline suite/shard comparison                                                                                                                            | PASS: 19 original suite configurations and all 23 original selections unchanged                                                                 |
| `pnpm audit --audit-level moderate`                                                                                                                              | UNAVAILABLE: attempted, exit 1 after 198.02s and retries; advisory POST timed out, no vulnerability result; security audit remains NOT VERIFIED |
| Final scope/manifests, unchanged application/test sources, other worktree snapshots and `git diff --check`                                                       | PASS; complete inventory includes untracked additions                                                                                           |
| GitHub-hosted workflow, required-status settings, billed minutes and hosted resource measurements                                                                | NOT RUN / NOT VERIFIED                                                                                                                          |

Every mandatory original selection ran once through `node scripts/ci/tests.mjs run <group> <reports>`. The standard package Vitest script bodies, workers, filters, 23 shards and reporting flags were retained. Host commands use `run-check.py` to isolate environment and record exact argv, UTC start, seconds, exit and log; integration execution uses the saved namespace runner. `setup-diagnostics.md` distinguishes initial orchestration setup errors from application execution failures.

Locally measured selection-group times, including collection/report overhead:

| Group                   | Seconds |
| ----------------------- | ------: |
| `unit-web-1`            |   27.02 |
| `unit-web-2`            |   30.16 |
| `unit-backend`          |   63.32 |
| `unit-supporting`       |   84.32 |
| `database-integration`  |  305.68 |
| `api-integration-1`     |   84.54 |
| `api-integration-2`     |   58.25 |
| `engine-integration`    |  169.06 |
| `lifecycle-integration` |   39.48 |

These are shared-host measurements, with sequential integration groups. They do not predict hosted matrix elapsed time or billed minutes. Individual quality measurements are in `*.result.json`: prerequisites 21.54s, API build 15.09s, lint 72.74s, typecheck 28.51s, full build 16.88s, root formatting 27.50s, schema metadata 5.12s and focused CI tests 7.79s. Turbo reused verified local prerequisite outputs where applicable. No hosted 20–25-minute cost claim follows from these numbers.

## Database and Redis isolation

Only task-owned containers were created from already cached images with `--pull=never`: PostgreSQL 17.11 (`postgres:17-alpine`), Redis 7.4.11 (`redis:7-alpine`) and a Node 22.23.2 execution container (`node:22-bookworm`). Host-side build/unit tooling uses Node 22.23.1 and pnpm 11.24.0. No new tools, images, dependency versions or paid services were installed. Exact immutable container/image IDs, creation times, ports and mounts are in `test-resources.json` and the final resource snapshot.

Dedicated host loopback ports are 55471 for PostgreSQL and 56371 for Redis. The integration runner shares only the disposable PostgreSQL container's network namespace. Its database endpoint is `127.0.0.1:5432/pv_ci_final_test`, role `pv_ci_final_test`, inside that namespace. A task-only TCP proxy at namespace-local `127.0.0.1:6380` forwards to the disposable Redis container. This accommodates two pre-existing tests with hard-coded Redis URLs without modifying their code or contacting the existing host Redis service at port 6380. The runner mounts only the candidate, task evidence directory and installed pnpm (read-only); no existing environment files or database volumes are mounted into its namespace.

Commands start from explicit test environments with no inherited development credentials/endpoints. APP_ENV and NODE_ENV are test, destructive-test opt-in is true, migration mode is apply and deployment context is test. Factory review confirmed safe `_test` base names, generated `_test_vitest_<16 hex>` identities, current-database verification, capability-branded destructive operations and cleanup. All migration/cleanup operations were confined to those generated databases on the new PostgreSQL instance. The new base database is only a connection seed; migrations were not run against it. `resource-check-*.log`, `databases-during.log` and final isolation checks record identities and cleanup. No connection to `localhost:5433/propfirm_v2`, shared, staging or production databases was made.

Final checks found zero public tables in the untouched connection-seed database and zero Redis keys. Existing test cleanup left 68 generated test databases on the disposable instance; every name matched the task-only generated prefix, and no other application database was present. That expectation was corrected in the resource evidence rather than changing application cleanup code. After capturing identities and the final inventory, the three exact ID/label-verified task containers were stopped and removed together with their attached anonymous volumes. `resource-cleanup.json` records only those IDs; no unrelated container, volume or existing service was stopped or removed.

## Independent local negative verification

The user-requested separate read-only subagent inspected false-green full/docs paths, trusted-base bootstrap, malicious PR classifier changes, history/modes, current executable documentation dependencies, matrix cancellation/missing evidence, exact coverage/counts, archive identity/checksum and database isolation. No confirmed introduced implementation defect was found. `independent-local-review.md` records its scope and limitation; this internal inspection does not replace Antigravity review.

Independent executable inspection accepted the actual Web shard report (233 assertions, 16 files) and three other valid inputs. It rejected **156/156 invalid cases**: 35 report/artifact mutations, 114 full/docs job/mode/event mutations and seven incomplete/duplicate/malformed coverage cases, with zero unexpected acceptances. Exact case names and counts are in `independent-negative-verification.json`. No application suite was rerun for these in-memory mutations.

CI fixtures remain synthetic consistency/failure-gate tests, separate from actual application execution. The verifier checks consistency rather than cryptographically attesting arbitrary report producers. Duplicate names/locations can be legitimate parameterized cases; execution is reconciled by shard/file identity and exact assertion counts. The real application proof consists of actual command logs, unmodified application sources, Vitest JSON and matching manifests; synthetic successes are never substituted for it.

## Historical timings and projections

The brief supplies a historical baseline of approximately 39–42 billed minutes and 6–7 minutes elapsed. Locally cached hosted evidence independently contains:

| Cached run, dated 2026-10-20                                           | Jobs | Sum elapsed job minutes | Sum rounded job minutes | Overall elapsed |
| ---------------------------------------------------------------------- | ---: | ----------------------: | ----------------------: | --------------: |
| main run `39393087391`, SHA `c4ea42e6049fcbbba4c9a90e8681316d1d2c565c` |   21 |                   31.18 |                      39 |           6m03s |
| PR run `39390345486`, SHA `f4e58ec8a3b7ce7de4701894588e3103647f1608`   |   21 |                   30.45 |                      40 |           6m50s |

Cached JSON paths are `/home/prime24/prop-venturas-local-catalog-compat-001/output/local-catalog-compatibility-001/main-merge/main-ci-final.json` and `/home/prime24/prop-venturas-local-catalog-compat-001/output/local-catalog-compat-ci-fix-001/pr-delivery/ci-run-final.json`. Their SHA-256 hashes are `446b68230f3aadca005e0997c0155a00496fd7fada290e27df8ee8d38920b0d8` and `79c85bbd8fc6aa9271984412e59c351194654eb6dce6766b0ae9d08570ab5fd2`. These are historical cached job timestamps, not live queries, invoices or proof for this candidate. Rounded figures use `sum(ceil(job_seconds / 60))` as a cost proxy; account/repository billing rules were not checked.

This baseline-only correction does not claim an additional speed/cost improvement over PV-CI-COST-001/002. The unchanged conservative model retains historical long jobs, adds one classifier runner, and replaces short-job setup repetition with sequential original task steps. Example projections: backend 78s, combined checks 250s, lifecycle integration 72s, selection 12s, final validation 15s. The original database integration remains the longest downstream job at 284s; lint remains 180s and typecheck 133s. Full-model total is 28.57 raw minutes / **36 rounded runner minutes**, with a nominal critical path of approximately **6m16s** including modest scheduling gaps. Allow **34–40 rounded minutes and 6–8 minutes elapsed** until measured. There is no evidence to claim the 20–25-minute full-CI target has been achieved, and ≤7 minutes is not guaranteed. The safe grouping removes seven full runners/installs and their rounding/setup overhead; it does not erase the underlying mandatory execution time.

Documentation mode is projected at **3–5 rounded minutes**, approximately **1–2 minutes elapsed** with warm dependency caches and available runners. Three minimum rounded jobs alone imply roughly three runner minutes. Frozen dependency installation, full-history checkout, formatter/verifier execution, cold caches and queueing may increase it. These estimates are aspirational, not hosted measurements. The main economic improvement is avoiding application CI for the narrow verified docs-only case.

At the nominal 36-minute projection, savings versus the two cached rounded proxies are three minutes (7.7%) and four minutes (10.0%). Against the brief's 39–42 range, nominal savings are three to six minutes (7.7–14.3%). Docs-only PRs projected at 3–5 minutes save roughly 87–93% relative to that full baseline; pushes to main still run full CI. The 34–40 full range permits variance as poor as 40 versus 39 minutes, so positive billing savings are not guaranteed. All percentages compare the same rounded-job proxy, not invoices.

Remaining assumptions: runner availability, Ubuntu image, cache/install/artifact/network speeds, present source/runtime timing, hosted memory/CPU headroom, action expression/matrix semantics and required-check settings. Local shared-cache build times cannot predict clean hosted performance. No self-hosting, extra resources, wider skip rules, lower counts or concurrency-induced database sharing were used to force the targets.

## Risks, rollback and post-reset checklist

Consolidation delays quality feedback until prerequisites and makes supporting tests depend on quality success. It also places more sequential work in one runner; the estimated checks job remains below the historical database critical path, but hosted variance and peak resources are unmeasured. Future test growth may require splitting groups again. Full-history classification adds cloning cost. The exact allowlist may become unsafe if new executable consumers are added, so consumer review is required when source begins reading those documents. Source changes themselves select full CI. Required legacy job names may need founder/CTO configuration review.

Rollback before delivery: preserve this reviewable worktree and choose the unchanged accepted baseline for any future delivery; do not reset/delete dirty worktrees. After separately authorized delivery, a reviewed follow-up patch can restore the previous workflow/group/gate definitions from accepted-main baseline `c4ea42e6049fcbbba4c9a90e8681316d1d2c565c`, remove the classifier/tests and reverse these documentation additions. Do not lower baselines when rebasing this work onto later accepted application tests. A publication rollback requires its own explicit authorization and full validation.

After Actions minutes reset, and only after Antigravity review, CTO acceptance and explicit Git delivery/run authorization:

1. Confirm task HEAD, accepted review manifest and all mandatory source counts against the then-current accepted baseline; integrate newer legitimate test-count changes without importing unfinished work.
2. Confirm branch protection requires authoritative `validate`; resolve legacy `quality`/`build`/`reports`/matrix check names before accepting lightweight PRs.
3. Run exact-head full CI and reconcile 2,249 + 1,252 (or later approved) executed tests, all files, 23 shards, identity/checksum artifacts and every mandatory gate.
4. Exercise safe docs, mixed/code, marketing-contract, schema and classifier-change PRs. Confirm only exact safe modifications obtain docs mode, including forks/private-repository checkout access and bootstrap behavior.
5. Exercise classifier failure, missing evidence/artifacts, failed assertions, unexpected skips, cancelled matrix children and missing output; `validate` must fail.
6. Verify every main push runs full mode, and PR synchronize cancellation cannot cancel unrelated PRs or main pushes.
7. Measure job start/end/queue time, per-job billed rounding, cache state, artifact overhead and peak runner resources. Compare cold/warm runs, verify ≤7-minute behavior, and report actual savings without substituting estimates.
8. If the real result exceeds resource/time budgets, split only the affected runner groups while preserving every original selection and gate. Reassess the 20–25-minute aspiration using measured evidence; do not weaken verification.

Stop boundary: local implementation and verification only. No publication, paid services, existing development environment changes or deployment are authorized by this report.

## Exact inventory and final handoff

Four tracked modifications and four untracked additions remain, with no staging or commits:

| Path                                                  | Status             |
| ----------------------------------------------------- | ------------------ |
| `.github/workflows/ci.yml`                            | Modified           |
| `docs/03-development/testing-guide.md`                | Modified           |
| `scripts/ci/tests.mjs`                                | Modified           |
| `scripts/ci/verification.test.mjs`                    | Modified           |
| `docs/10-reference/PV-CI-COST-OPTIMIZATION-REPORT.md` | Untracked addition |
| `scripts/ci/classify.mjs`                             | Untracked addition |
| `scripts/ci/classify.test.mjs`                        | Untracked addition |
| `scripts/ci/workflow.test.mjs`                        | Untracked addition |

`build-artifact.mjs`, all 252 application test files, package scripts, financial/trading code, migrations, lockfile and application configuration are unchanged. All existing candidate code is byte-identical to the starting manifest. Other worktree HEAD, status and tracked-diff snapshots match their initial values. Final status, whitespace, stat, tracked names and untracked inventory are retained under the evidence directory. Build/test outputs and logs stay ignored or outside the worktree.

Remaining limitations: failed mandatory database test cases and rejected actual aggregation; unavailable dependency audit; no GitHub-hosted workflow/expression/matrix execution, branch-protection confirmation, fork checkout proof, billing/scheduling measurement or hosted resource/timing proof. The estimated 20–25-minute cost target remains unachieved. No Actions runs/reruns, fetch, push, staging, commit, PR, merge, branch/worktree deletion, deployment or existing-database change was performed. Stop after local completion; independent Antigravity review and CTO acceptance precede any separately authorized Git delivery. GitHub verification requirements are the post-reset checklist above.
