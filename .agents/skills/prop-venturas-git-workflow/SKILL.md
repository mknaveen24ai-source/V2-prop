---
name: prop-venturas-git-workflow
description: Perform explicitly authorized exact Prop Venturas commit, task-branch push, draft PR, main merge or worktree cleanup while preserving reviewed scope and production gates.
---

# prop-venturas-git-workflow

Deliver the accepted tree without overwriting work or conflating task publication with production release. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [03-development/development-workflow.md](../../../docs/03-development/development-workflow.md)
- [10-reference/docs-002-implementation-report.md](../../../docs/10-reference/docs-002-implementation-report.md)
- [08-infrastructure/deployment-overview.md](../../../docs/08-infrastructure/deployment-overview.md)

Authoritative source entry points:

- [.github/workflows/ci.yml](../../../.github/workflows/ci.yml)
- [apps/marketing/README.md](../../../apps/marketing/README.md)

## Invariants

- Authorization is action-specific and persists across the session. Read-only preflight is allowed; a skill never grants commit/push/merge/deploy permission.
- Preserve exact reviewed files/commits, index and all worktrees. DOCS-002 stays unstaged/uncommitted until Antigravity post-review, CTO acceptance and subsequent action authorization; preserve the clean local main base and its extra consolidated ancestry.

## Working procedure

1. Record root, current branch/HEAD/remotes, index, tracked/untracked status, worktrees and fetched intended base. Compare actual inventory/commits with acceptance.
2. For authorized delivery stage only explicit reviewed paths and inspect staged diff/check. Use literal body files for multiline PR text.
3. Task-branch preview behavior must be verified before an authorized push. Main merge/production needs the separate founder release statement; cleanup needs merged/clean proof and its own permission.

## Validation

Run git diff --check, git diff --cached --check, complete tracked/untracked scope and protected/source exclusions. Verify local/tracking/advertised SHA equality after an authorized normal push and inspect exact PR/merge commits.

## Prohibited changes and common mistakes

No broad staging, stash/reset/force-clean/force-push/history rewrite, dirty main merge, unreviewed conflict resolution, unmerged branch deletion or unauthorized production action.

Common mistakes: git diff treated as complete new-file inventory; permission to push assumed to include merge; guessed main worktree path; docs-only main merge assumed to avoid Pages build.

## Handoff

Report action authorization, branch/base/reviewed and delivered SHA, exact files/commits, preservation and verification results, publication/deployment state and next authorized action.
