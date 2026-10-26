# PROP-VENTURAS-DEVTOOLS-001 installation report

**CORRECTIONS_REQUIRED — ANTIGRAVITY DELTA REVIEW PENDING** — 2026-10-19. This is a partial tooling implementation, not acceptance of the complete integration program.

Primary checkout `/home/prime24/prop firm`, branch `main`, HEAD `df8f2f90a797020fc84d9bb9f79019478e6b85b8`. Baseline clean, index empty. Existing email worktree preserved; no application worktree created. Remote-main freshness was not inferred from local HEAD. No commit, push, merge, deployment, kernel/system upgrade, production/customer DB access or public-service scan occurred.

## Results

{'INTEGRATION_PENDING': 8, 'INSTALLED_VERIFIED': 12, 'DEFERRED_BY_FOUNDER': 2, 'ALREADY_PRESENT_VERIFIED': 1}

All 23 requested tools have exactly one manifest entry. See [matrix](PROP-VENTURAS-TOOLING-COMPATIBILITY-MATRIX.md) and [machine manifest](PROP-VENTURAS-23-TOOLS-VERIFICATION-MANIFEST.json). INSTALLED_VERIFIED means the stated smoke scope worked, not that all broader Prop Venturas integration is accepted.

- Application `pnpm build`: 13 successful tasks, 4 cached; existing chunk-size warnings. No application source/root dependency/lockfile changes.
- Tooling Storybook: static build and loopback runtime succeeded; existing Button/Dialog reused. Four functional Playwright tests passed; one styled axe contrast test failed (existing description 4.35:1 vs required 4.5:1). Existing Chrome reused; no new browser downloaded.
- Synthetic library smoke: Query reuse/invalidation/error and empty-attribute OpenTelemetry export assertions passed.
- Toxiproxy: four synthetic forwarding/delay/disconnection/restoration checks passed. No claim of durable financial recovery.
- Schemathesis: synthetic GET fixture, 9 generated cases passed, 8 skipped; examples phase had no examples. No sensitive stateful generation.
- Mermaid: four SVGs rendered. Source mapping in tooling README.
- Kuma: synthetic monitor Up / HTTP 200, task SQLite and screenshot.
- Umami: synthetic pageview and conversion persisted in its own DB, default admin password rotated. No analytics inserted into Prop Venturas.
- Native Codex plugin and skill discovery succeeded with no discovery errors. ECC MCP disabled and automatic SessionStart hook explicitly disabled; no legacy sync. Full six-capability ECC workflow verification remains pending.
- Scanner execution succeeded; findings remain review items, not a security-clean attestation. Details in [security review](PROP-VENTURAS-TOOLING-SECURITY-REVIEW.md).

## Host and preservation

Fedora 44 x86_64, 12 CPUs, approximately 14.8 GiB RAM, initially about 6.1 GiB available; 348 GiB disk free at baseline. Node 22.23.1, pnpm 11.24.0, Python 3.14.8, Codex CLI 0.150.1, Docker client/server 29.8.2, Podman 5.8.7. Existing Docker infrastructure retained. Recovery kernel `7.2.8-200.fc44.x86_64` present; no kernel package mutation. Exact snapshots/resources are in ignored `output/devtools-001/` with owner-only directory access.

Baseline config hashes/backups: `output/devtools-001/baseline-configs.json`, `backups/`; preservation comparisons: `preservation.json`. Root AGENTS, rules, CI workflow, package manifests, workspace and lockfile preserved. Global Codex changes are additive native plugin registrations/marketplaces and the ECC bundled MCP disable setting. Existing permission/model/MCP configuration is preserved; no new unrestricted agent privileges granted. Existing Graphify 0.9.92 preserved, no extra copy. Provenance check was stale (HEAD, graph and source hashes), so source fallback used; no stale graph treated as current proof.

## Explicit remaining work

SigNoz: DEFERRED_BY_FOUNDER; historical resource/runtime block and reviewed Foundry render prerequisite. Casting file is preparation only; no component stack installed or trace/metric/log claimed. Chatwoot: DEFERRED_BY_FOUNDER; historically syntax-validated pinned profile, but resource gate refused startup; image not installed and conversation not demonstrated. Both require a 4 GiB service budget plus a 3 GiB active-workstation reserve. This reserve is this task's local safety budget, not an upstream requirement. Current measured gate details are in `resource-gates.json` and `chatwoot-resource-gate.log`.

Application integration remains pending: eight authenticated application browser journeys, seven accessibility surfaces, isolated email outbox, actual Schemathesis Prop Venturas schema run, real Redis/PostgreSQL/mock-feed fail-closed/durable recovery, real trader Query read and Admin server-authoritative Table flow, correlated backend instrumentation, ECC six-capability behavior samples. No fixtures or schemas are presented as implemented application behavior. No route/visual-regression acceptance claim is made from the build alone.

## Changed files and delivery

Exact reviewable source/report list and hashes: `output/devtools-001/changed-files.json`. Third-party packages/build outputs/binaries/private fixture credentials/reports remain ignored. Python wheel lock and binary lock support reproducible local reinstalls; source changes are confined to `.agents/tools/devtools-001/` plus the four requested reports and JSON manifest. Native plugin cache locations are listed per tool; they are managed copies, not new Prop Venturas worktrees.

Mandatory CI contract unchanged; no new mandatory scanner jobs. Full applicable mandatory CI has NOT been run for Git delivery. Required independent Antigravity review/CTO acceptance remains a separate publication gate. The original Antigravity report is historical independent review evidence; it does not accept this delta or confer CTO approval.

Recommended lightweight-delivery sequence: independent read-only Antigravity delta review; CTO acceptance; authorize exact delivery; run complete applicable CI; only then separately authorize staging/commit/push. No production deployment.

## Rollback

Stop task profiles with usage-guide commands, retaining named volumes. Remove only reviewed task source/report files after preserving this evidence. Do not clean/reset/stash unrelated work. Native plugins may be removed with `codex plugin remove ecc@ecc` and `codex plugin remove superpowers@superpowers-dev`; remove only task-added marketplace entries and the task-added ECC MCP setting after comparing current config to backup. Never overwrite the full Codex config from backup over subsequent user changes. Private evidence, fixture stores and images are retained for review; no blanket image/volume prune or existing database delete.

## Final review and cleanup

Independent local read-only review found two P2 evidence-integrity issues, both corrected and cleared in focused recheck. Six native response-validation cases and three scanner failure-path regression tests passed. All six scanner wrappers reran with canonical evidence paths; Gitleaks retained the findings exit. This remains separate from Antigravity review/CTO acceptance. All task containers and Storybook are stopped; task-owned named stores, image caches and private evidence remain for review. No existing container was stopped.

## CTO acceptance correction — 2026-10-19

ECC and Superpowers skills remain installed and discoverable. The original Antigravity review found a configuration discrepancy: ECC SessionStart was preauthorized with a trusted hash despite the earlier documentation. Only that hook is now explicitly disabled; stale automatic trust was removed. An owner-private exact configuration backup was retained. TOML parsing and structural comparison confirm unrelated plugins, permissions and MCP settings unchanged. A newly started disposable Codex app-server reports the ECC hook disabled and untrusted. Discovery proves availability, not all six ECC workflows. Graphify remains unchanged; stale provenance requires source fallback.

SigNoz and Chatwoot are **DEFERRED_BY_FOUNDER**, rather than active installation failures. No further installation, startup, additional RAM allocation or application integration is authorized by this correction. Neither is a prerequisite for lightweight tooling delivery. Existing task-owned configurations and evidence are preserved. Historical resource-gate results remain historical evidence. Uptime Kuma and Umami stay stopped by default.

The axe-core contrast assertion remains a real failing test. Security scanner findings remain scoped findings, not security certification. Full application integrations remain pending. No production deployment occurred. Original review acceptance does not cover these changed files; narrow Antigravity delta review is pending. Current status: **CORRECTIONS_REQUIRED** until that verdict is available.

The original 42-file implementation allowlist remains fixed in `output/devtools-001/changed-files.json`; its prior hashes are preserved in `changed-files-before-acceptance-corrections.json`. The independent `PROP-VENTURAS-DEVTOOLS-001-ANTIGRAVITY-REVIEW.md` is separate, historical evidence and is not part of that allowlist. Its old hook remediation and blanket Git-clean rollback recommendation are superseded by this correction; do not execute them.

Rollback requires a separately reviewed exact-path plan: compare current hashes against the 42-file manifest, copy each approved file and all untracked/ignored evidence to an owner-private preservation location, verify copied hashes, then remove only individually approved files whose current hashes still match. Stop on any mismatch. Retain private evidence, named stores, images and configurations unless separately authorized. Never use blanket Git clean, reset, stash, recursive directory deletion or full-config restore over later changes. No rollback removal is performed here. No staging, commit, push, merge or deployment is authorized.
