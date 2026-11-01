# Prop Venturas tooling usage guide

Run commands from `/home/prime24/prop firm`. This guide adds task selection, not business or publication authority. Prop Venturas CTO rules > approved project procedures > one selectively invoked ECC or Superpowers workflow. Do not follow automatic worktree/subagent/publication suggestions that conflict with the active task. Preserve AGENTS.md, Graphify policy and existing skills.

## Choose the smallest useful set

| Task                   | Tools                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| UI bug                 | Existing frontend skill and Playwright; add axe for accessibility                                            |
| Trading recovery       | Graphify/source verification, existing isolated Engine tests; Toxiproxy only in an approved task-owned stack |
| API contract           | Schemathesis against a verified disposable application schema, GET-only first                                |
| Security review        | Select relevant Gitleaks, Semgrep, OSV or Trivy checks                                                       |
| Component development  | Existing UI system and Storybook; Radix/TanStack only where justified                                        |
| Performance            | OpenTelemetry; local backend only after trace integration and capacity review                                |
| Architecture docs      | Source-verified Mermaid                                                                                      |
| TDD/planning/debugging | One relevant ECC or Superpowers skill; do not load duplicate orchestration policies                          |

Graphify remains the preferred code-navigation tool. Run its existing provenance check first; a mismatch requires local refresh with backend disabled or source fallback. Query budgets stay adaptive. This task found stale provenance and did not replace or duplicate Graphify.

## Tooling package and tests

```bash
pnpm --dir .agents/tools/devtools-001 install --frozen-lockfile --ignore-scripts
pnpm --dir .agents/tools/devtools-001 storybook
pnpm --dir .agents/tools/devtools-001 browser
pnpm --dir .agents/tools/devtools-001 storybook:build
pnpm --dir .agents/tools/devtools-001 smoke
python3 .agents/tools/devtools-001/toxiproxy-smoke.py
python3 .agents/tools/devtools-001/schemathesis-smoke.py
python3 .agents/tools/devtools-001/skill-discovery.py
```

Storybook binds `http://127.0.0.1:16006`. Browser tests expect it running and reuse Google Chrome. Reports/traces/screenshots go to ignored `output/devtools-001/`. The browser suite has four passing functional tests and one failing styled accessibility test (existing contrast 4.35:1 vs 4.5:1). It covers one existing shared dialog and synthetic Query/Table/Virtual fixtures, not registration/auth/checkout/terminal acceptance. Stop Storybook with Ctrl+C in its own terminal.

Reinstall pinned binaries with `python3 .agents/tools/devtools-001/install-binaries.py`. Existing binaries are preserved, not silently overwritten. Verify an existing binary's version/hash separately; the installer intentionally skips existing files. Create `output/devtools-001/python-tools` with `python3 -m venv`; use pip `download --only-binary=:all: --require-hashes -r .agents/tools/devtools-001/requirements.lock --dest output/devtools-001/wheels`, then `install --no-index --find-links output/devtools-001/wheels --require-hashes -r .agents/tools/devtools-001/requirements.lock`. Never replace system Python.

## Selected security checks

```bash
node .agents/tools/devtools-001/security.mjs gitleaks osv semgrep
node .agents/tools/devtools-001/security.mjs trivy syft scorecard
```

Choose names explicitly; no scanner automatically runs for every edit. Reports remain private and ignored. Trivy's command scans the existing local PostgreSQL image without starting or changing it; it is a deeper audit. Gitleaks scans history with redaction. Scorecard assesses three local checks only. Wrapper completion does not imply zero findings. Reruns regenerate the canonical report paths named by the manifest and the Gitleaks/Semgrep/Trivy metadata summaries; first overwritten scanner reports are retained in `output/devtools-001/original-scans/`. Invalid reports and missing executables replace both canonical output and metadata summaries with FAIL records. Negative regression check: `node --test .agents/tools/devtools-001/verification/security-evidence.test.mjs`. The existing mandatory CI is unchanged.

## On-demand local profiles

```bash
node .agents/tools/devtools-001/services.mjs observability start
node .agents/tools/devtools-001/services.mjs observability smoke
node .agents/tools/devtools-001/services.mjs observability logs
node .agents/tools/devtools-001/services.mjs observability stop
node .agents/tools/devtools-001/services.mjs analytics start
node .agents/tools/devtools-001/services.mjs analytics smoke
node .agents/tools/devtools-001/services.mjs analytics logs
node .agents/tools/devtools-001/services.mjs analytics stop
node .agents/tools/devtools-001/services.mjs support status
```

Observability here means Kuma and a synthetic HTTP endpoint, not SigNoz. Kuma is loopback port 13001; Umami is 13002; prepared Chatwoot would be 13003. DBs have no published ports. Named volumes retain task-only state; no boot/login services or restart policies start these automatically. Resource gates require profile budgets plus 3072 MiB workstation reserve. Support runtime was blocked. SigNoz casting is preparation only and cannot be started by this wrapper.

Fixture env files `services.env` and `chatwoot.env` in ignored `output/devtools-001/` are required. They are private, generated task credentials and must not be committed or copied from real environments. This is a partial setup, not a turnkey installation on another host; recreate local secrets and inspect profiles before starting elsewhere. Chatwoot additionally needs its documented task-only DB preparation before application startup; that step has NOT run. Its healthchecks/runtime are unverified. Do not infer a successful conversation from Compose syntax validation.

Kuma setup scripts are first-install helpers (`kuma-setup.mjs`, then `kuma-account.mjs`); do not rerun account creation against an initialized store. `kuma-monitor.mjs` reuses its private saved synthetic session and asserts an Up/200 heartbeat. Umami smoke creates synthetic websites/events and asserts persisted pageview/conversion counts only in its task database. It is state-mutating and must never target an existing Prop Venturas/customer store. The default Umami password was rotated into private `umami-account.json`. No tracking code was added to Prop Venturas.

For failed startup: inspect the specific profile's status/logs, correct only task configuration, stop it and retry under the resource gate. To recreate this task's Docker network, use `docker compose -f .agents/tools/devtools-001/services/compose.yaml --profile analytics --profile observability down` **without `-v`**, then start one profile. This retains data. Never prune images/volumes or stop unrelated Compose projects. Task bridge networks permit outbound traffic; they are not network sandboxes.

## Proposed future integration boundaries

Umami: development-only public synthetic pageviews/events first. A future application change needs an explicit route/event allowlist and consent/privacy design. Exclude credentials, KYC, payment details, trading secrets and Admin sessions. No analytics event may authorize account or financial state.

Chatwoot: separate conversation system with its own users/storage. Prop Venturas's existing Support workspace owns platform authentication, ticket authorization and private customer access. Chatwoot offers broader conversation-channel tooling, while Prop Venturas's existing tickets and permissions remain in place. No feature-parity claim or replacement is made; widgets, email/social channels and identity linking need a separate reviewed integration.

OpenTelemetry: add an attribute allowlist and correlation propagation before touching backend entry points. Synthetic in-memory export is the only current proof; API→Engine→DB→Worker and settlement spans are pending. SigNoz needs reviewed Foundry generation, digest pins, loopback ports and bounded storage/retention before running.

## Review and rollback

See [installation report](PROP-VENTURAS-23-TOOLS-INSTALLATION-REPORT.md) for exact remaining gaps and rollback. Reviewable files are uncommitted. Independent local review is not Antigravity or CTO approval. No staging/commit/push/merge/production deployment is authorized by this guide.

## CTO acceptance correction — 2026-10-19

ECC and Superpowers skills remain installed and discoverable. The original Antigravity review found a configuration discrepancy: ECC SessionStart was preauthorized with a trusted hash despite the earlier documentation. Only that hook is now explicitly disabled; stale automatic trust was removed. An owner-private exact configuration backup was retained. TOML parsing and structural comparison confirm unrelated plugins, permissions and MCP settings unchanged. A newly started disposable Codex app-server reports the ECC hook disabled and untrusted. Discovery proves availability, not all six ECC workflows. Graphify remains unchanged; stale provenance requires source fallback.

SigNoz and Chatwoot are **DEFERRED_BY_FOUNDER**, rather than active installation failures. No further installation, startup, additional RAM allocation or application integration is authorized by this correction. Neither is a prerequisite for lightweight tooling delivery. Existing task-owned configurations and evidence are preserved. Historical resource-gate results remain historical evidence. Uptime Kuma and Umami stay stopped by default.

The axe-core contrast assertion remains a real failing test. Security scanner findings remain scoped findings, not security certification. Full application integrations remain pending. No production deployment occurred. Original review acceptance does not cover these changed files; narrow Antigravity delta review is pending. Current status: **CORRECTIONS_REQUIRED** until that verdict is available.

The original 42-file implementation allowlist remains fixed in `output/devtools-001/changed-files.json`; its prior hashes are preserved in `changed-files-before-acceptance-corrections.json`. The independent `PROP-VENTURAS-DEVTOOLS-001-ANTIGRAVITY-REVIEW.md` is separate, historical evidence and is not part of that allowlist. Its old hook remediation and blanket Git-clean rollback recommendation are superseded by this correction; do not execute them.

Rollback requires a separately reviewed exact-path plan: compare current hashes against the 42-file manifest, copy each approved file and all untracked/ignored evidence to an owner-private preservation location, verify copied hashes, then remove only individually approved files whose current hashes still match. Stop on any mismatch. Retain private evidence, named stores, images and configurations unless separately authorized. Never use blanket Git clean, reset, stash, recursive directory deletion or full-config restore over later changes. No rollback removal is performed here. No staging, commit, push, merge or deployment is authorized.
