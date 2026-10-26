# PROP-VENTURAS-TRADER-SIDEBAR-001 — Antigravity read-only review request

## Review mode

**STRICT READ-ONLY.** Do not edit files, install dependencies, start mutable backend services, stage, commit, push, fetch, pull, open a PR, merge, deploy, or alter Git/worktree state.

Review the unstaged local delta on `main` at HEAD `58552d2639490881496477d6d5e2e667b0e81571`. Local `main` was already three commits ahead of its configured tracking ref. The unrelated pre-existing untracked file `PROP-VENTURAS-DEVTOOLS-001-ANTIGRAVITY-REVIEW.md` is outside this task and must remain untouched.

Independent approval is required before any local commit. This request is not approval and does not authorize publication.

## Intended behavior

- Desktop navigation is fully collapsed by default: its grid track is `0`, it has no border/gutter, and the rail is `inert` plus `aria-hidden`.
- The header menu button remains visible at every width. On desktop it toggles the zero/256 px grid column without remounting the main route subtree.
- Below `64rem`, the same trigger opens the existing Radix Sheet as a left-side modal drawer.
- The drawer closes through its close button, Escape, backdrop click, breakpoint transition, or navigation selection. Radix retains focus containment/background isolation and focus return.
- Existing navigation labels, order, links, current-route semantics, themes, trader authorization boundary, and backend behavior are unchanged.
- Sidebar state is local to `AppShell`; no new dependency or global state store was added.

## Exact task files

1. `apps/web/src/components/app-shell.tsx`
2. `apps/web/src/test/analytics-route.test.tsx`
3. `apps/web/src/test/app-shell-sidebar.test.tsx` (new)
4. `apps/web/src/test/challenge-commerce.test.tsx`
5. `apps/web/src/test/match-media.ts` (new)
6. `apps/web/src/test/shell.test.tsx`
7. `apps/web/src/test/trade-history-route.test.tsx`
8. `apps/web/src/test/trader-dashboard.test.tsx`
9. `apps/web/src/test/trading-terminal.test.tsx`
10. `packages/ui/src/components/sheet.tsx`
11. `packages/ui/src/styles/globals.css`
12. `scripts/ci/tests.mjs`
13. `scripts/ci/verification.test.mjs`
14. `PROP-VENTURAS-TRADER-SIDEBAR-001-ANTIGRAVITY-REVIEW.md` (this request)

Ignored browser artifacts are under `output/prop-venturas-trader-sidebar-001/browser-qa/`; they are supporting local evidence, not source and not proof of deployment.

## Local implementation evidence

Evidence was produced locally on 2026-10-20 (Asia/Kolkata). Re-run it read-only if useful; do not equate it with independent approval or production behavior.

- Web Vitest: `33` files, `539/539` tests passed.
- Focused affected routes: `7` files, `258/258` tests passed.
- CI verifier: `node --test scripts/ci/verification.test.mjs` passed `5/5`.
- CI count reconciliation: web `534 -> 539`; unit aggregate `2251 -> 2256`; integration remains `1252`.
- TypeScript: `@propfirm/ui` and `@propfirm/web` typechecks passed.
- ESLint: `@propfirm/ui` and `@propfirm/web` lint passed with zero warnings.
- Changed-file Prettier check and `git diff --check` passed.
- Web production build passed. Vite retained its non-fatal large-chunk advisory; no dependency or chunking change is in scope.
- Browser QA used the already-installed Playwright `1.64.1` runner with the already-cached local Chromium executable; nothing was downloaded or installed.
- Viewports `375x844`, `768x1024`, `1280x900`, and `1920x1080` had document scroll width equal to viewport width in the tested dark/open and light/closed states.
- Desktop closed/open measurements were `0/256` px. Main content measured `1280 -> 1024` px and `1920 -> 1664` px when opened.
- Mobile/tablet drawers measured `330` and `352` px at `x=0`; Escape, backdrop, close-button, link-selection, focus restoration, and last-link reachability were exercised.
- Scoped Axe checks of the open desktop navigation and mobile dialog returned no WCAG 2 A/AA, 2.1 AA, or 2.2 AA violations.
- Reduced-motion emulation replaced directional movement with a `120ms` opacity-only fade.
- Terminal chart bounding boxes adapted from `718 -> 462` px at 1280 and `1270 -> 1102` px at 1920 while remaining 480 px high. The typed volume `1.25000000` survived open and close, and no new page error was observed.
- React regression evidence also confirmed a single realtime socket instance across desktop toggles.

## Required independent review

Inspect the actual diff and report findings by severity with exact file and line references. At minimum verify:

1. Default-zero desktop layout, no hidden gutter, and main/chart/table reflow.
2. One truthful trigger with correct name, `aria-expanded`, `aria-controls`, native keyboard behavior, and visible focus.
3. Hidden desktop navigation is not reachable by keyboard or assistive technology.
4. Radix Sheet title, focus trap, return focus, Escape/outside/close/link dismissal, backdrop, and background isolation.
5. Breakpoint transitions cannot leave either navigation mode stuck open or inaccessible.
6. Existing route order/links/current-route semantics and authenticated trader boundary are preserved.
7. Dark trader token scope and light mode are unchanged; no hard-coded replacement palette was introduced.
8. Reduced-motion selectors have sufficient specificity for both left and right sheets.
9. Main route children, terminal inputs, chart instance, polling, and realtime state do not remount on sidebar toggles.
10. Shared Sheet changes do not regress the existing right-side public Sheet.
11. Tests exercise behavior rather than merely source strings, and the CI count delta is exactly five.
12. The changed-file list above matches the task delta and the unrelated DEVTOOLS handoff remains untouched.

Return one of:

- `APPROVE — PROP-VENTURAS-TRADER-SIDEBAR-001`
- `BLOCK — PROP-VENTURAS-TRADER-SIDEBAR-001` followed by actionable findings

No commit is authorized in this review.
