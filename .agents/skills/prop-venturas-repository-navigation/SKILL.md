---
name: prop-venturas-repository-navigation
description: Locate Prop Venturas source, contracts, documentation and task ownership before repository work or a bounded read-only audit.
---

# prop-venturas-repository-navigation

Find the smallest source-backed scope and preserve existing work before editing. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [00-START-HERE.md](../../../docs/00-START-HERE.md)
- [02-architecture/monorepo-structure.md](../../../docs/02-architecture/monorepo-structure.md)
- [03-development/development-workflow.md](../../../docs/03-development/development-workflow.md)

Authoritative source entry points:

- [pnpm-workspace.yaml](../../../pnpm-workspace.yaml)
- [package.json](../../../package.json)
- [apps/api/src/app.module.ts](../../../apps/api/src/app.module.ts)

## Invariants

- Source and captured durable contracts explain implementation; old prose or public marketing does not prove deployment.
- Current sales and historical purchased rules are distinct. Work already present in another worktree must not be rebuilt or overwritten.

## Working procedure

1. Record root, branch/HEAD, remotes, index, status and all worktrees. Read applicable instructions and the exact task allowlist.
2. Use rg/rg --files to locate the owning application/module, then trace contracts, policy, persistence and tests. Inspect untracked files as well as tracked changes.
3. Use the task-specified worktree and base without discarding local preservation ancestry. DOCS-002 uses clean local main, forbids fetch/pull/merge during implementation, and requires stopping if its requested branch/path exists. Do not substitute an older remote base.

## Validation

Use read-only git status --short, git diff --name-status, git diff --check and git ls-files --others --exclude-standard. Source review alone is not a test result.

## Prohibited changes and common mistakes

Do not stash, reset, discard, force-clean or broadly stage unrelated work. Do not expand a named task or touch production.

Common mistakes: Guessing module names; reading stale branch docs as current truth; missing untracked files; treating a source folder as a released service.

## Handoff

Report task, inspected SHA/worktree, owner/source paths, scope/status, unresolved evidence and next authorized action.
