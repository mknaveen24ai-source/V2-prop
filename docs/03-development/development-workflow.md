# Development, review and Git workflow

**Current P0-BR-002 status:** implement/test/document on synchronized local `main`, then leave all changes unstaged and uncommitted for Antigravity independent review and CTO approval. No commit, push, merge, deployment or production change is authorized. The [implementation report](../10-reference/p0-br-002-implementation-report.md) records the exact manifest, local database effects, checks and blockers. After acceptance, recheck branch/remote HEAD and stage only the explicitly approved paths; pushing main also requires authorization for any triggered deployment.

## Previous DOCS-002 workflow (historical)

The following sections retain the earlier documentation-only task's boundaries and delivery instructions; they do not restrict the separately authorized P0-BR-002 implementation.

## Begin and preserve work

Record root, branch/HEAD/remotes, index, tracked/untracked status, worktrees and recent commits before changing anything. Preserve existing work and the requested base ancestry. A skill never authorizes fetching, switching branches, editing source or publishing when the task forbids it.

For DOCS-002, the clean local main base is `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`; its tracked tree matches recorded `origin/main` but it retains extra local preservation ancestry. The implementation worktree is `/home/prime24/prop-venturas-docs-002`, branch `task/docs-002-rebuild-delivery`. The original `/home/prime24/prop firm` worktree must remain unchanged. No fetch, pull or merge is part of implementation.

Allowed modifications: `README.md`, `docs/**/*.md`, `.agents/skills/**/SKILL.md`, `.agents/rules/*.md` and `apps/marketing/README.md`. Application/test/schema/migration/config/asset changes, dependencies, secrets, live services and hosting changes are outside this task. Preserve protected notices, the DOCX audit and same-origin guide, marketing compatibility paths and the blocked P2-006 archive.

Never stash/reset/force-clean/discard unrelated work, overwrite an existing task destination, force-push or remove an unmerged branch. A pre-existing requested branch/path requires inspection and stopping under the DOCS-002 brief. Read source and immutable purchased contracts before changing claims; the current catalog never rewrites history.

## Review and release freeze

Local implementation → read-only Antigravity post-review → CTO acceptance → explicit authorization for the intended Git actions. Do not stage, commit, push, create a PR, merge, deploy or alter DNS/Cloudflare merely because verification passes.

The founder reported removing website hosting while retaining the domain of the earlier brand; the Prop Venturas domain is `propventuras.com`. This is external user-reported context; present Pages/DNS/Git integration state is unverified. A later branch push may trigger connected CI/previews; main publication may trigger builds/deployments if integrations remain. Verify those external settings only under separately authorized scope. Documentation-only changes are not a deployment waiver.

## Future Git actions — do not execute now

After review/acceptance and explicit action authorization, inspect the task tree and the complete approved manifest in the [DOCS-002 report](../10-reference/docs-002-implementation-report.md):

```bash
cd /home/prime24/prop-venturas-docs-002
git branch --show-current
git rev-parse HEAD
git status --short
git diff --name-status
git diff --check
git ls-files --others --exclude-standard
```

Stage only the exact approved Markdown paths, including approved deletions, after comparing the manifest and hashes with the accepted result. Inspect `git diff --cached --name-status` and `git diff --cached --check`; stop on divergence or unexpected paths. Do not use a whole-tree staging command.

The proposed commit and task push, only when explicitly authorized, are:

```bash
git commit -m "docs: consolidate source-accurate Prop Venturas docs and Plisio integration (DOCS-002)"
git push -u origin task/docs-002-rebuild-delivery
```

A task push is separate from permission to merge. Check configured automation/preview effects before publishing. A future PR description must explain the final documentation scope, baseline, full migration/deletion matrix, compatibility/preservation checks, executed results and unverified production facts. Never paste secrets or historical PASS counts as current results.

## Future main merge and cleanup

Main merge requires separate founder authorization after acceptance and review of actual CI/preview/release gates. Verify original main remains clean, reviewed commits/manifests match, and no conflict or unexpected source path appears. Do not drop local preservation commits to simplify ancestry. Production deployment needs its own authorization.

Worktree/branch cleanup requires its own scope and clean/merged evidence. Never delete uncommitted DOCS-002 work or convert blocked P2-006 source snapshots into active code. Keep financial/purchased/provider history through any approved Git delivery.

Related: [testing](testing-guide.md), [agent skills](agent-skills.md), [deployment](../08-infrastructure/deployment-overview.md).
