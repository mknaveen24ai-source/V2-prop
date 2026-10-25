---
name: prop-venturas-testing
description: Plan and run bounded Prop Venturas validation with precise evidence for documentation, UI, API, financial persistence or Engine recovery changes.
---

# prop-venturas-testing

Choose checks that prove the changed boundary and label missing evidence honestly. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [03-development/testing-guide.md](../../../docs/03-development/testing-guide.md)
- [11-roadmap/current-state.md](../../../docs/11-roadmap/current-state.md)

Authoritative source entry points:

- [package.json](../../../package.json)
- [.github/workflows/ci.yml](../../../.github/workflows/ci.yml)
- [tests/boundaries/](../../../tests/boundaries/)
- [tests/integration/](../../../tests/integration/)
- [packages/database/src/test-utils/](../../../packages/database/src/test-utils/)

## Invariants

- Coverage presence, mocked pass, full gates, CI, deployment and production proof are different evidence levels.
- Do not repair unrelated baseline failures during a bounded task. Preserve original work/index and include untracked files in scope/whitespace checks.

## Working procedure

1. Verify current scope/SHA/worktree and installed tools/dependencies. For strict read-only audits do not run mutating tests/services/migrations.
2. Select focused policy/controller/UI checks, then real isolated DB tests when durable/concurrency effects require them.
3. Record exact command, environment, result and limits. Run mandatory gates once; repeat only for new changes/failures/unresolved concerns.

## Validation

Use actual manifest scripts. Docs need links/source paths/frontmatter/secret/scope/hash checks; .prettierignore ignores docs, so explicitly override it for docs checks. Integration requires isolated test DB safeguards; no dependency installation solely for docs validation.

## Prohibited changes and common mistakes

No production/shared DB tests, automatic whole-tree formatting, invented PASS counts or testing that changes protected files. No unauthorized Git/deploy.

Common mistakes: git diff omits untracked additions; stale dist exports cause false feature errors; format:check skips docs; source/unit proof reported as live recovery.

## Handoff

List commands/results, source versus runtime evidence, baseline/new failures, NOT RUN/NOT VERIFIED gates, complete scope and final verdict.
