# Prop Venturas Codex UI tooling

Installed on 2026-10-14 on `task/prop-venturas-ui-skills`, based on `origin/main` at `f0740d2`. User authorization permits Codex self-review and installation; this is not independent Antigravity review or CTO acceptance. Changes remain uncommitted.

## Use

Five repository skills are available: `web-design-guidelines` for read-only design/accessibility review; `redesign-existing-projects` for authorized improvements; `gpt-taste` for explicitly requested experimental marketing art direction; `image-to-code` for explicit image/reference workflows; `playwright-cli` for authorized browser verification. Use one primary design skill. Existing Prop Venturas skills and financial/security authority take precedence. Do not enable all design workflows together.

Open Codex with this worktree as its workspace. The files are under `.agents/skills`; new skills should be available on the next turn, with a refreshed/new workspace session if needed. Verify the five names through `/skills` in that session. Live IDE discovery is not proven by filesystem inspection.

From the repository root:

```bash
npm ci --prefix .agents/tools/playwright-cli --ignore-scripts --no-fund --no-audit
npm --prefix .agents/tools/playwright-cli run cli -- --version
npm --prefix .agents/tools/playwright-cli run cli -- --help
```

The local CLI is pinned to `0.1.22`, requires Node >=18 and was verified on Node `22.23.1`. Its exact Playwright dependencies are `1.64.0-alpha-1790635538000`; this upstream alpha version is isolated from application dependencies. The CLI script disables its update notifier. No global install or browser download occurred. Existing Chrome can be selected with `--browser=chrome`. Only use harmless public pages or isolated synthetic fixtures, never production credentials or authenticated personal profiles.

The separate npm package and lockfile under `.agents/tools/playwright-cli` are outside the pnpm application workspace. Existing `skills-lock.json`, `pnpm-lock.yaml`, package manifests, agent instructions and browser configuration were preserved. Do not use `npx skills update` or `playwright-cli install --skills` to overwrite these reviewed local adaptations.

## Provenance and local adaptations

[sources.json](sources.json) records exact upstream commits, original SKILL.md hashes, installed file hashes and source paths. The CLI lockfile records exact registry integrity values. Source snapshots, upstream comparisons and local patches are retained at `/home/prime24/prop-venturas-ui-skills-evidence`.

Those hashes describe the original installation. The later Prop Venturas rename changes local branding overrides without rewriting that historical evidence manifest; it is not a fresh installation verification.

Local adaptations scope all skills to authorized tasks, preserve exact financial evidence and existing tokens, require accessibility, and prohibit fabricated execution. GPT Taste's simulated Python output must never be represented as real execution. Image-to-Code's discovery is restricted to explicit workflows; image generation is optional within scope. Web Design Guidelines uses a reviewed local reference instead of fetching mutable upstream rules. Browser examples do not authorize credentials, uploads, weakening tests or broad session cleanup. Changes also normalize Markdown formatting. Taste's MIT and Playwright's Apache license notices are retained.

Optional Awesome Design and the default script-based Taste variant were not installed. No application implementation, UI redesign, image generation, commit, push, merge or deployment was performed.

## Rollback

Do not reset, clean or remove the worktree: it may acquire unrelated work. Use the external `manifest.json` to verify each current file's SHA-256 matches this installation before deleting only those listed files. Stop on any mismatch or additional content. Remove only empty task-created directories afterward. For CLI runtime rollback, remove only the task-created `.agents/tools/playwright-cli/node_modules` after confirming no later additions or active task sessions depend on it. This folder is ignored and contains the three locked runtime packages. No global package or shared browser installation needs removal. Preserve the task branch/worktree pending separate cleanup authorization.

## Review limits

Static skill inspection, exact npm CLI-source comparison, integrity verification and npm advisory audit are bounded checks, not a complete audit of the Playwright runtime. Upstream reference examples remain subordinate to the local scope rules. Source updates require another review. `/skills` discovery in the user's refreshed Codex session and independent post-installation review remain outstanding. No repository CI or application suite was needed for documentation and isolated tooling only.
