# Prop Venturas branding

The public product name is **Prop Venturas**. The founder selected **propventuras.com** for website and email addresses on 2026-10-25. Local source branding, public metadata and contact links use that name and domain. This source change does not establish domain registration, DNS, mailbox delivery, hosting or a production deployment.

Source symbols use `PropVenturas`, file and tool names use `prop-venturas`, and SQL identifiers, settings and metric names use `prop_venturas`. The existing `@propfirm/*` package scope and the local development stack names (`propfirm-v2`) are not part of the product brand and remain unchanged.

## What the completed rename changed

The platform is unlaunched, so the rename is complete rather than layered over compatibility bindings:

- **Application and data identifiers.** Model codes (`PROP_VENTURAS_ONE_STEP` and, since migration 0064, `PROP_VENTURAS_TWO_STEP`; challenge types `ONE_STEP` and `TWO_STEP`, widened from the single type that migration 0058 enforced), the competition rule envelope tag (`PROP_VENTURAS_COMPETITION_RULES`), environment variables (`PROP_VENTURAS_IMAGE_TAG`, `PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES`), browser storage namespaces (`prop-venturas:billing`, `prop-venturas-marketing-theme`) and advisory-lock names (`prop-venturas:fraud:*`) use the new name.
- **Database objects.** The forward migration [0057](../../packages/database/src/migrations/0057_prop_venturas_rename.sql) renames the risk-clock function to `prop_venturas_risk_now()`, the billing and coupon guard functions, and the former migration-ledger schema (present only on a database that used the removed historical-retention path) to `prop_venturas_migrations`; recreates every function that read the old transaction-setting prefix so the guards read `prop_venturas.*` (for example `prop_venturas.subject_erasure_id`); and rewrites the stored model codes and names. It aborts and rolls back if any catalog object name, function source or stored model row still carries the old name, so an existing development database upgrades in place. Source, tests, the backup, security-test and performance scripts call the new names.
- **Deployment.** The Compose project is `prop-venturas`, images are `prop-venturas/<service>:${PROP_VENTURAS_IMAGE_TAG:-local}`, the rehearsal database role and database are `prop_venturas`, private storage lives under `/var/lib/prop-venturas/{kyc,exports}`, the offline backup identity is `prop-venturas-backup.key`, and the Grafana provider, dashboard and data source identifiers are `prop-venturas`, `prop-venturas-overview` and `prop-venturas-prometheus`. Metric names use the `prop_venturas_` prefix; exporters, alert rules and dashboard queries agree.
- **Tooling.** Repository skills, the standards rule, the root tooling reports, the developer-tools Compose projects and the Graphify provenance record (`graphify-out/PROP_VENTURAS_PROVENANCE.json`) use `prop-venturas` names. Graphify output is ignored by Git: refresh a local graph and renew its provenance record after the rename; a record under the previous filename is not read.

Application source keeps no compatibility layer: it no longer reads pre-rename environment variables, image names, storage paths, browser storage keys, metric prefixes or backup paths as fallbacks. The only code that still names the previous product is the applied migration history and the tests that replay it. Tooling that existed only to upgrade older databases is removed: the historical-retention migration runner with its compatibility SQL and manifests, the migration 0040 preflight, the legacy-catalog and `*-upgrade` integration suites and their fixtures. The standard migration runner and the applied migrations are the only upgrade path, and development databases that cannot use it are recreated.

## Retained historical names

These keep their original text on purpose:

- Applied migration files (0000-0056) and their journal entries stay byte-identical so recorded checksums keep matching; migration 0057 is the only place that changes the stored objects. Deterministic primary keys derived with `md5` from names inside applied migrations and seeds keep their values and are not re-keyed, because immutable financial tables reference them.
- Purchased product and rule snapshots and the ledger and audit rows that recorded the previous model code keep it: they describe what was sold at the time. Only the competition rule envelope tag is rewritten, because the Engine and API validate it on every read of an active competition.
- Secret-scanner fingerprints in `.gitleaksignore` have the form `commit:path:rule:line`, so the paths are the paths at those historical commits and cannot be renamed without invalidating the allowance.
- Dated reports, contracts and evidence logs were renamed in prose, but their recorded results, hashes, counts and dates are unchanged. Paths to external worktrees, logs and evidence folders in those reports are recorded identifiers: the folders on a developer machine may still carry the names they had when the evidence was produced. Their dated results do not become new verification evidence through the rename.
- Historical references to the earlier website domain and Pages project describe the earlier reported setup. They do not establish current external operation, and `propventuras.com` has no verified hosting, DNS, mailbox or Pages project.

Active repository skills and the standards rule use `prop-venturas-*` paths. Current plans use the same filename prefix. Historical Markdown navigation links to moved guidance are updated without rewriting recorded commands, identifiers or results.

## Before an authorized release

Review the complete rename and normal release checks. A host or Compose project created before the rename is not carried over: a different Compose project name prefixes new container, network and volume names, and the platform has no production installation to migrate. Existing development databases receive the database rename from migration 0057 and keep their data. Renaming an external resource (a Pages project, a DNS zone, a Grafana instance's stored dashboards) requires its own plan.

Metric exporters, alert rules and dashboard queries all use `prop_venturas_`. An authorized rollout must account for any older time series and external monitoring rules that still carry a previous prefix; changing source names alone does not migrate stored monitoring history. Require healthy monitoring targets, matching loaded rules and nonempty readiness/operational metric samples; no firing alerts alone is insufficient (see the [runbook](../../RUNBOOK.md)).

Configure the selected domain, email routing and provider callback/origin settings under explicit release authorization, then verify them independently. Local tests do not prove hosted operation. Commit, push, merge and deployment retain the existing review and authorization requirements in the [development workflow](development-workflow.md).

## Local verification of the first phase on 2026-10-25

The sections below record the first phase of the rename (display name, domain and metric prefix), which still kept the earlier storage, Compose, database and image-tag identifiers. They are historical results and are not evidence for the completed rename described above.

Validation ran on the uncommitted working tree based on `b1c6b02d7ea0b272e33c6533482b7638497724e5`; pre-existing work was preserved. These are local results, not hosted CI or production acceptance.

- Focused suites passed: Trader 546, Admin 143, Support 46, marketing 70, shared 179, config 224, mocked database factory 33, API 80, Engine metrics 5, Worker health 7, CI helper scripts 23, seed/tick harness 25 and import boundaries 7: **1,388 tests** across those commands.
- Frontend/UI and API/Engine/Worker typechecks passed, as did database and test-harness typechecks. All four frontend production builds and shared/config builds passed. Frontend/UI and shared lint checks passed.
- Browser checks passed 28 desktop/mobile and dark/light states across public authentication and marketing pages, plus asset loading and the then-present theme-key migration. No page errors or horizontal overflow were observed.
- Generated-fixture Compose configuration checks passed for both image-tag variable names of that phase and preserved the then-installed project, volume names and KYC path. Alert/dashboard references matched all 26 source metric definitions; Grafana's existing dashboard identity was preserved. No services or databases were started for those configuration checks.
- Forty baseline migration, historical contract, audit/benchmark and scanner-evidence files matched their saved bytes. Branch, HEAD and index remained unchanged; whitespace and changed script syntax checks passed.
- Documentation checks found no newly broken links. Eight affected Markdown files retain pre-existing formatting warnings; two existing missing documentation references remain. Vite emitted bundle-size warnings without build failures. Full repository CI, live database integration, hosted email/domain verification and deployment were not run.

## Commit scope and isolated verification

The authorized commit separates the rebrand from work that was already uncommitted before this session. Eleven mixed tracked files contain only their branding changes in the commit. Earlier finance/compliance changes and pre-existing untracked plans, prototype, legal notes and policy tests remain outside it, including branding edits within those untracked files. The earlier 1,388-test result above describes the full working tree, not the isolated commit candidate.

The isolated candidate passed **1,311 tests** across Trader (546), Admin (143), Support (46), marketing (70), shared (179), config (202) and database unit tests (125), plus **23 CI helper tests**. The selected frontend/backend/library typechecks, foundation/Engine builds and all four app production builds passed. No live database was used. Six new regression-test executions raise the pinned CI unit expectation from 2,713 to **2,719**; the integration expectation stays **1,367**. Those expectations preserve the existing shard, file-coverage and identity gates; they are not a claim that full hosted CI ran.

Commit preparation also repaired the image-tag template entry exposed by the isolated config test. This request authorizes the local commit/integration on `main`; no remote push or deployment is included.
