# Prop Venturas branding

The public product name is **Prop Venturas**. The founder selected **propventuras.com** for website and email addresses on 2026-10-25. Local source branding, public metadata and contact links use that name and domain. This source change does not establish domain registration, DNS, mailbox delivery, hosting or a production deployment.

Source symbols use `PropVenturas`, file and tool names use `prop-venturas`, and metric names use `prop_venturas_`. The existing `@propfirm/*` package scope remains unchanged.

## Compatibility and historical records

Some old names identify stored data or exact evidence and are retained deliberately:

- Purchased model codes such as `PIPZORA_ONE_STEP` and `PIPZORA_PULSE`, database functions such as `pipzora_risk_now`, and existing migration files/journal entries remain durable identifiers. Display branding does not rewrite account snapshots or migration history.
- Existing database names/roles, the Compose project name `pipzora`, private KYC paths such as `/var/lib/pipzora/kyc`, backup identity filenames such as `pipzora-backup.key`, and other persisted namespaces remain compatibility bindings. Changing a display name must not create replacement empty volumes or make existing documents, encrypted data or credentials inaccessible.
- Billing retry/idempotency storage keeps its `pipzora:billing` namespace. The marketing theme preference moves to `prop-venturas-marketing-theme` with a first-load read of the legacy key.
- The Graphify record remains `graphify-out/PIPZORA_PROVENANCE.json`; its filename is a compatibility detail. A brand rename does not refresh or validate its graph.
- Historical contracts, audit/tooling reports, secret-scanner commit/path fingerprints, benchmark manifests and external worktree/log/backup paths retain their original names. Their dated results do not become new verification evidence through this rename.
- Historical references to `pipzora.online` and the `pipzora-marketing` Pages project describe the earlier reported setup. They do not establish current external operation.

Active repository skills and the standards rule now use `prop-venturas-*` paths. Current plans use the same filename prefix. Historical Markdown navigation links to moved guidance are updated without rewriting recorded commands, identifiers or results.

## Before an authorized release

Review the complete rename and normal release checks. Preserve the existing Compose project, volume names, private storage mounts, database identities, legacy environment inputs and backup key mappings for an existing installation. Renaming an external resource requires its own migration and recovery plan.

Metric exporters, alert rules and dashboard queries move together from the old `pipzora_` metric prefix to `prop_venturas_`. An authorized rollout must coordinate those consumers and account for existing historical time series and external monitoring rules; changing source names alone does not migrate stored monitoring history.

Crossing the rename in either direction also requires both image-tag environment names to select the same release and a backup command compatible with the installed image. The [runbook](../../RUNBOOK.md) includes those transition steps. Require healthy monitoring targets, matching loaded rules and nonempty readiness/operational metric samples; no firing alerts alone is insufficient.

Configure the selected domain, email routing and provider callback/origin settings under explicit release authorization, then verify them independently. Local tests do not prove hosted operation. Commit, push, merge and deployment retain the existing review and authorization requirements in the [development workflow](development-workflow.md).

## Local verification on 2026-10-25

Validation ran on the uncommitted working tree based on `b1c6b02d7ea0b272e33c6533482b7638497724e5`; pre-existing work was preserved. These are local results, not hosted CI or production acceptance.

- Focused suites passed: Trader 546, Admin 143, Support 46, marketing 70, shared 179, config 224, mocked database factory 33, API 80, Engine metrics 5, Worker health 7, CI helper scripts 23, seed/tick harness 25 and import boundaries 7: **1,388 tests** across those commands.
- Frontend/UI and API/Engine/Worker typechecks passed, as did database and test-harness typechecks. All four frontend production builds and shared/config builds passed. Frontend/UI and shared lint checks passed.
- Browser checks passed 28 desktop/mobile and dark/light states across public authentication and marketing pages, plus asset loading and legacy theme migration. No page errors or horizontal overflow were observed.
- Generated-fixture Compose configuration checks passed for both image-tag variable names and preserved the installed project, volume names and KYC path. Alert/dashboard references matched all 26 source metric definitions; Grafana's existing dashboard identity was preserved. No services or databases were started for those configuration checks.
- Forty baseline migration, historical contract, audit/benchmark and scanner-evidence files matched their saved bytes. Branch, HEAD and index remained unchanged; whitespace and changed script syntax checks passed.
- Documentation checks found no newly broken links. Eight affected Markdown files retain pre-existing formatting warnings; two existing missing documentation references remain. Vite emitted bundle-size warnings without build failures. Full repository CI, live database integration, hosted email/domain verification and deployment were not run.

## Commit scope and isolated verification

The authorized commit separates the rebrand from work that was already uncommitted before this session. Eleven mixed tracked files contain only their branding changes in the commit. Earlier finance/compliance changes and pre-existing untracked plans, prototype, legal notes and policy tests remain outside it, including branding edits within those untracked files. The earlier 1,388-test result above describes the full working tree, not the isolated commit candidate.

The isolated candidate passed **1,311 tests** across Trader (546), Admin (143), Support (46), marketing (70), shared (179), config (202) and database unit tests (125), plus **23 CI helper tests**. The selected frontend/backend/library typechecks, foundation/Engine builds and all four app production builds passed. No live database was used. Six new regression-test executions raise the pinned CI unit expectation from 2,713 to **2,719**; the integration expectation stays **1,367**. Those expectations preserve the existing shard, file-coverage and identity gates; they are not a claim that full hosted CI ran.

Commit preparation also repaired the legacy image-tag template entry exposed by the isolated config test. This request authorizes the local commit/integration on `main`; no remote push or deployment is included.
