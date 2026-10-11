# Development, review and Git workflow

**Status:** repository workflow for bounded work. DOCS-001 is documentation-only, on an isolated worktree, with implementation left unstaged/uncommitted. Nothing below authorizes publication.

## Begin and preserve work

Record repository root, branch/HEAD, remote, index, tracked/untracked status, worktrees and recent commits. Read applicable agent instructions, inspect existing implementation and preserve user-owned changes. Never stash, reset, discard, overwrite or force-clean unrelated work.

For DOCS-001 the authorized allowlist is root README, docs Markdown, marketing README, repository SKILL.md files and the verified workspace rule. Application code, tests, schemas/migrations, manifests, lockfile, deployment files, environment templates, legal notices and the DOCX audit are protected from changes.

Use an isolated branch/worktree when the task requires it. DOCS-001 was created from freshly fetched origin/main after confirming its requested branch/path did not exist. A pre-existing requested destination requires inspection and user guidance, not replacement.

Implement a scoped concrete result → read-only Antigravity review → CTO acceptance → separately authorized Git actions. Source is implementation authority; historical purchased contracts remain immutable. Validation must match risk and report missing evidence.

## DOCS-001 future commit and task-branch push

**DO NOT EXECUTE NOW.** After Antigravity PASS, CTO acceptance and explicit authorization for the intended actions:

```bash
cd /home/prime24/pipzora-docs-rebuild
git branch --show-current
git rev-parse HEAD
git status --short
git diff --check
git diff --name-status
git ls-files --others --exclude-standard
```

Compare the complete inventory, including untracked files, with the approved [implementation report](../10-reference/docs-001-implementation-report.md). Revalidate protected/non-documentation exclusions. Stage only the exact approved paths, including individual deletions:

```bash
git add -- <exact-approved-document-path-1> <exact-approved-document-path-2>
git diff --cached --name-status
git diff --cached --check
git status --short
git commit -m "docs: rebuild PIPZORA documentation and agent skills"
git push -u origin task/docs-001-complete-rebuild
```

Replace the placeholders with the reviewed complete file list. Do not stage broad `.agents` or repository content that may have changed since review. Stop if staged files/commits differ from acceptance.

Before task-branch push, verify whether Cloudflare previews are enabled and whether the founder permits them. Branch-push authorization is separate from main merge/production authorization.

## Optional draft PR

Only with PR authorization, write a literal body to a temporary file, then use `--body-file`:

```bash
cat > /tmp/pipzora-docs-001-pr-body.md <<'PR_BODY'
Documentation-only rebuild grounded in the reviewed main base.
Includes navigation, historical migration mapping and 13 agent skills.
Application code and protected records are unchanged.
Production deployment is not authorized. Keep this PR in draft and unmerged.
PR_BODY
gh pr create --draft --base main --head task/docs-001-complete-rebuild \
  --title "DOCS-001: Rebuild PIPZORA documentation and skills" \
  --body-file /tmp/pipzora-docs-001-pr-body.md
```

If gh is unavailable, use the repository's GitHub “New pull request” page, choose base main/head task branch, paste the accepted description and select draft. Do not automatically mark ready.

## Future main merge and production build

**SEPARATE FOUNDER AUTHORIZATION REQUIRED. DO NOT EXECUTE NOW.** The required explicit release statement is `APPROVE DOCS-001 MERGE TO MAIN AND PRODUCTION BUILD`.

Confirm Antigravity PASS, CTO acceptance, exact PR/commit/file inventory, no unexpected commits, fetched current main, release window and authorized build. Re-review changes needed to accommodate a newer main.

Preferred approved PR workflow:

```bash
gh pr ready <PR_NUMBER>
gh pr merge <PR_NUMBER> --merge
```

Confirm the merged SHA and monitor the actual Cloudflare production build/site under that release authorization.

If the PR workflow is unavailable and local merge/push is explicitly authorized, find the actual main worktree:

```bash
git worktree list
MAIN_WORKTREE="<VERIFIED_ABSOLUTE_MAIN_WORKTREE_PATH>"
git -C "$MAIN_WORKTREE" status --short
git -C "$MAIN_WORKTREE" branch --show-current
git -C "$MAIN_WORKTREE" fetch origin main
git -C "$MAIN_WORKTREE" merge --ff-only origin/main
git -C "$MAIN_WORKTREE" merge --no-ff task/docs-001-complete-rebuild
git -C "$MAIN_WORKTREE" push origin main
```

Before the fetch/merge commands, stop if main is dirty or the verified branch is not main. Stop for conflicts, unexpected commits or divergence. No force push, history rewrite, automatic conflict resolution or production deployment is authorized by a documentation task.

## Cleanup after verified merge

Only after merge verification and explicit cleanup permission, from a different worktree:

```bash
git worktree list
git worktree remove <VERIFIED_CLEAN_DOCS_WORKTREE_PATH>
git branch -d task/docs-001-complete-rebuild
```

Delete the remote task branch only with separate permission and verified merged status:

```bash
git push origin --delete task/docs-001-complete-rebuild
```

Never force-remove a dirty/unmerged worktree or delete the original P2-006 work.

Related: [testing](testing-guide.md), [agent skills](agent-skills.md), [deployment freeze](../08-infrastructure/deployment-overview.md).
