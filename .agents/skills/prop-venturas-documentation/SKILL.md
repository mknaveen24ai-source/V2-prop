---
name: prop-venturas-documentation
description: Rebuild or maintain source-grounded Prop Venturas Markdown documentation, agent skills, historical migration records and navigation within a documentation allowlist.
---

# prop-venturas-documentation

Create accurate navigable docs while preserving source, operational references and historical knowledge. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [00-START-HERE.md](../../../docs/00-START-HERE.md)
- [10-reference/documentation-inventory.md](../../../docs/10-reference/documentation-inventory.md)
- [10-reference/historical-design-notes.md](../../../docs/10-reference/historical-design-notes.md)

Authoritative source entry points:

- [package.json](../../../package.json)
- [packages/shared/src/challenge-products/index.ts](../../../packages/shared/src/challenge-products/index.ts)
- [packages/database/src/migrations/](../../../packages/database/src/migrations/)
- [apps/marketing/src/test/static-contracts.test.ts](../../../apps/marketing/src/test/static-contracts.test.ts)

## Invariants

- Source/purchased durable contracts are implementation authority; source presence does not prove deployment. Current P0-BR-002 development policy uses 35% across One-Step accounts and Universal PAID-count trader shares of 60/70/80/90/100% (D-06; the 50% first tier in the P0-BR-002 report was superseded) with a 2% original-funded-size gross minimum. Earlier reports are dated historical evidence.
- PV-ROLLING-MODEL-002 ([specification](../../../docs/engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md) §23 and §28, DECISIONS D-73 to D-78, [policy page](../../../docs/01-product/rolling-model-policy.md)) is implemented in source and locally tested per phase; Phase 11 replaced the current-policy documents and marked superseded text historical. Label each claim with its evidence kind (implemented in source, locally tested with a report path, gated, NOT VERIFIED); never write production readiness, live provider merchant operation, outgoing payout-rail operation, legal approval or an unrun test as fact. Gated items stay gated: FD-2, FD-3, FD-4, D18 values (unset), D10 values (Admin-configured, none invented). Wording authority is spec §23 W1–W11; add the W10 notice to historical records and never rewrite their evidence. Tag a statement `[RV-FINAL]` when it depends on work still landing, so the coordinator resolves it.
- Inventory before deletion, write/verify replacements before removing originals, and keep unchanged non-doc callers compatible. Protected legal/audit/operational files remain unchanged.

## Working procedure

1. Verify fresh intended base, task branch/worktree/status and complete tracked/untracked allowlist. Read exact user scope.
2. Trace actual source/controllers/manifests/migrations/tests for claims. Migrate still-relevant unique history and record old-to-new destinations and dependency checks.
3. Validate source/relative links, contradictory rules, placeholders, metadata, secrets, formatting and protected/source hashes before review handoff.

## Validation

Use git diff --check plus untracked Markdown checks, installed Prettier with an explicit docs allowlist and ignore override, and skill metadata validator if installed. Do not install dependencies or run unrelated app suites merely for docs.

## Prohibited changes and common mistakes

No code/test/config/env/license/binary modification, unsupported MDX/agent config, blanket docs deletion or unauthorized staging/publication/deploy.

Common mistakes: Old prose above code; missing test-read compatibility table; Markdown-only diff mistaken for no production trigger; historical test counts described as a current pass.

## Handoff

Report base/worktree, full created/updated/deleted inventory and migration matrix, source/business rules, checks/limits, preservation evidence and review-only next action.
