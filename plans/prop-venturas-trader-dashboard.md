# Prop Venturas trader dashboard blueprint

Created: 2026-10-23 (Asia/Kolkata). Status: planning only; all implementation steps pending.

**Objective:** improve the existing trader dashboard's overall layout and usability, making selected-account context, challenge progress, risk and the next useful navigation action easier to find. The user confirmed **Trader dashboard** and **Overall layout and usability**. This plan does not authorize implementation or publication.

## Baseline and research evidence

- Checkout: `/home/prime24/prop firm`, branch `main`, inspected HEAD `0a954517c70b756c610b42e42b15543b2436e2d1`.
- Tracked worktree and index were clean during research; pre-existing untracked `.ecc/benchmarks/2026-10-23T06-07-06Z-local-feedback/` is unrelated and must be preserved.
- Git and GitHub CLI are available; CLI authentication succeeded. `origin` is `git@github.com:mknaveen24ai-source/V2-prop.git`; the local default-branch reference is `origin/main`. Advertised remote HEAD and current CI were not refreshed or verified.
- Discovery complexity: a localized frontend feature with several independently reviewable slices; a focused Graphify budget of about 4,000 would suffice if fresh. The prescribed provenance check returned `STALE OR DIFFERENT GRAPH: head, source_sha256, exclusion_sha256`. Direct source inspection was used; no graph refresh or hosted analysis occurred.
- Existing screen: `/app` in [app routing](../apps/web/src/app/app.tsx), loaded by [TraderShellRoute](../apps/web/src/routes/trader-shell-route.tsx), rendered by [TraderDashboard](../apps/web/src/components/trader-dashboard.tsx). This is improvement of an implemented screen.
- Existing dashboard has count summaries, selected challenge/phase progress, account context, target gauge, nullable risk buffers, qualification progress, challenge selection, loading/empty/error/retry states and support links. Analytics and trade history already have separate routes. The component currently duplicates public account/equity/size context across multiple cards; improving that hierarchy is a design opportunity, not a reproduced runtime defect.
- Data comes through [trader-api.ts](../apps/web/src/lib/trader-api.ts) and [api-client.ts](../apps/web/src/lib/api-client.ts): current trader, challenge list and selected challenge detail. No new API, finance calculation, automatic polling or chart library is needed for this scope.
- Existing [app.css](../apps/web/src/styles/app.css) scopes the authenticated trader dark palette through `data-prop-venturas-theme-scope="trader"`. Imported [workspace.css](../packages/ui/src/styles/workspace.css) also serves Admin and gates many rules on `.workspace-ui`; adding that class or editing that shared stylesheet is not a harmless dashboard change.
- [FIX_PROGRESS.md](../FIX_PROGRESS.md) and [DECISIONS.md](../DECISIONS.md) describe a separate unfinished fix program. This blueprint does not advance its phases, resolve its findings or inherit its historical Git authorization. Its recorded GitHub billing problem is historical context, not a live CI check.
- Research was source-only. No dashboard tests, browser flows, services, database operations or production checks were run while producing this plan.

## Authority and execution boundaries

Before each step read [AGENTS.md](../AGENTS.md), [Prop Venturas standards](../.agents/rules/prop-venturas-standards.md), [documentation entry](../docs/00-START-HERE.md), [frontend skill](../.agents/skills/prop-venturas-frontend/SKILL.md), [design-system skill](../.agents/skills/prop-venturas-design-system/SKILL.md) and [testing skill](../.agents/skills/prop-venturas-testing/SKILL.md). Check any newer nested `AGENTS.md` instructions and use the [Graphify skill](../.agents/skills/graphify/SKILL.md) with provenance verification or source fallback. Inspect actual implementations when documentation disagrees.

- Work on local `main` by default; recheck root, branch, HEAD, worktrees, index and all tracked/untracked changes. Never switch branches, create worktrees, discard user work or install dependencies merely to follow this plan. A changed HEAD requires a fresh source comparison, not a reset to this baseline.
- Scope is the authenticated `/app` dashboard. Admin, Support, public/marketing pages, terminal behavior, commerce, API/Engine/Worker logic, database schema/history, shared theme tokens, dependencies and protected notices are excluded.
- Backend decimal strings and server booleans remain authority for financial text, risk, qualification and eligibility. Use [decimal-display.ts](../apps/web/src/lib/decimal-display.ts). Existing SVG projection in [ChallengeTargetGauge](../apps/web/src/components/challenge-target-gauge.tsx) is display-only; never derive financial text or target status from its numeric ratio.
- Missing progress, nullable metrics and unavailable services remain visibly unavailable. Never invent zero balances, safe-risk statuses, charts, readiness, eligibility or account history. Preserve purchased rule values, unlimited/dated duration variants, qualification variants and legacy display compatibility.
- Preserve credentialed fetch, CSRF/session behavior, ownership checks and the distinction between session 401 redirect and data-resource 401 error. Read-only dashboard navigation does not place trades, reset challenges or request payouts.
- Preserve desktop sidebar default closed/zero width, mobile Sheet keyboard behavior, navigation order and terminal subtree/socket continuity. Dashboard work should not edit the shared shell.
- Each step is one PR-sized **review unit**, not permission to create a branch, commit, push or PR. Finish scoped local work, obtain read-only Antigravity review and CTO acceptance, then use only separately authorized Git actions and exact accepted path/hash manifests. This blueprint's review is not that independent implementation review. Deployment needs explicit authorization.
- Memory folders are not changed by this plan. Registration is the repository-local [plan index](README.md).

## Proposed screen direction

The user is a trader opening the workspace to identify the selected challenge, understand progress and reported risk, then choose where to go next. The focal element is the selected challenge and its server-reported status; account counts become secondary context.

- Domain: challenge attempt, phase, public account ID, equity target, loss buffer, qualification requirement, completion hold.
- Color world: existing charcoal canvas, dark neutral panels, platinum text, restrained Prop Venturas green, semantic amber and destructive red. Retain the existing light theme and font families; do not add fonts or recolor the product.
- Signature: selected-account context and target progress lead directly into its exact risk buffers and completion holds. Public ID, phase and status stay associated with all details.
- Avoid equal-weight count tiles dominating the account story; repeated financial identity blocks; and decorative performance graphs unsupported by the dashboard contract. Consolidate identity, put risk near progress, and link to existing analytics/history screens.
- Use existing Card, Button, Badge, Alert, Empty, Skeleton and Sheet conventions. Start from the existing 4px spacing rhythm, compact 16–20px content padding, clear label/value hierarchy and tabular numeric text; confirm actual rendered fit in Step 1.

Proposed reading order:

```text
Dashboard title / compact count summary / existing account selector
Selected challenge identity, status, phase and target progress
Reported loss buffers, consistency and completion holds
Qualification requirements / account facts
Challenge collection / links to existing tools and support
```

At narrow widths the same DOM reading order becomes a single column. Use semantic status text as well as color. Long exact values and account identifiers must remain readable. Do not hide failure/hold information in collapsed sections or tooltips. Step 1 records the final component contract and representative browser layout before costly visual changes.

## Dependency graph and ownership

```mermaid
flowchart TD
  S1[1. Component seams and screen contract]
  S2[2. Challenge progress and risk hierarchy]
  S3[3. Account facts and challenge navigation]
  S4[4. Responsive dashboard composition]
  S5[5. Refresh and resource-state behavior]
  S6[6. Regression evidence and review handoff]
  S1 --> S2
  S1 --> S3
  S2 --> S4
  S3 --> S4
  S4 --> S5
  S5 --> S6
```

Only Steps 2 and 3 are parallel. Step 1 must freeze their props/helpers and wire the extracted components into the existing screen first. Workers share one filesystem: use disjoint explicit files, not branch switching. Step 4 alone integrates layout/CSS; Step 5 alone owns route loading. A single coordinator reconciles CI test counts serially for every review unit that changes the test inventory; parallel workers never edit that declaration. Step 6 audits the final count. Dependencies complete means local verification and integration into the working tree are recorded, not that a PR has been merged.

**Per-unit CI handoff:** `scripts/ci/tests.mjs` enforces exact test totals, including both the Web suite declaration and a unit aggregate assertion; `scripts/ci/verification.test.mjs` also asserts the unit aggregate. The inspected declarations are Web 541, unit aggregate 2385, integration aggregate 1307 and 24 shard records. Whenever a unit adds/removes cases, the coordinator measures the full Web suite for that candidate tree, reconciles the Web declaration and all affected unit aggregate assertions in both files, runs `node --test scripts/ci/*.test.mjs`, and includes both paths in that unit's accepted manifest and rollback. Preserve integration totals and shard topology unless an independently justified scope change requires them. This is required before treating a unit as independently deliverable; Step 6 cannot repair an earlier unit's broken CI after publication. For Steps 2/3, integrate and reconcile one candidate at a time; if both workers' unaccepted changes are present, report only combined-tree evidence until a genuinely isolated candidate is available. Do not manufacture separate-PR proof from combined files or alter other agents' work to isolate it.

| Step | Tier                        | File ownership                                                                                                                                | Depends on |
| ---- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1    | strongest                   | Existing dashboard plus proposed `components/dashboard/` seams, baseline tests and screen-contract document                                   | none       |
| 2    | default                     | Challenge/progress/risk/qualification modules and their own test file                                                                         | 1          |
| 3    | default                     | Account/challenge-collection modules and their own test file                                                                                  | 1          |
| 4    | default                     | Dashboard composition, app-local dashboard CSS and existing integration tests                                                                 | 2, 3       |
| 5    | strongest                   | TraderShellRoute, dashboard resource controls and route-state tests                                                                           | 4          |
| 6    | default; strongest reviewer | Verification report, source documentation and final CI-count audit; coordinator owns count/aggregate edits in both CI script files throughout | 5          |

The following new filenames are proposals, not files that exist at the inspected HEAD. All are under `apps/web/src/` unless explicitly prefixed otherwise.

## Step 1 — Establish the screen contract and safe component seams

**Status:** pending. **Tier:** strongest. **Dependencies:** none.

**Cold-start context:** `/app` is a React/Vite screen. `routes/trader-shell-route.tsx` owns session/list/detail resources and selected challenge ID; `components/trader-dashboard.tsx` combines presentation, resource states and internal sections. Existing tests are `test/trader-dashboard.test.tsx`. Public ID, equity, size and target appear in several places. Preserve exact display and all states while preparing two disjoint improvement streams; no backend change is required.

**Tasks and scope:**

1. Revalidate baseline/instructions; inspect the listed source, `components/account-selector.tsx`, target gauge, `lib/trader-api.ts` and existing tests. Capture representative current browser layouts only in an authorized local fixture environment; label fixture evidence.
2. Add `plans/trader-dashboard/screen-contract.md`: field-to-panel mapping, state matrix, responsive reading order, selected-account identity, accessible action semantics and explicit exclusions. Mark optional server fields and preserve canonical qualification versus legacy presentation.
3. Extract only the planned changing areas into proposed `components/dashboard/challenge-progress.tsx` (challenge overview, risk and qualification) and `components/dashboard/account-context.tsx` (account facts and challenge collection). Export account facts and challenge collection separately: the collection accepts list/selection/callback props without requiring a loaded detail, so it still renders when details fail or load. Move truly shared display helpers into `components/dashboard/dashboard-primitives.tsx`; keep resource UI in the existing entry component. Freeze exported props so parallel work needs no common helper edits.
4. Wire the extracted components into the existing screen immediately, preserving rendered behavior, IDs (`challenges`, `accounts`, `risk-summary`, `qualification`) and callbacks. Keep `TraderDashboard`, `DashboardSkeleton`, `SessionErrorState` and `DashboardResource` imports compatible. Do not create an alternative API/state stack.
5. Establish separate `test/dashboard-progress.test.tsx` and `test/dashboard-account-context.test.tsx` ownership. Use existing fixture patterns; freeze shared fixture interfaces if extraction is necessary. Retain existing dashboard integration coverage.

**Verification:** from repository root, run the actual web scripts against `src/test/trader-dashboard.test.tsx` and any new focused test files, then `pnpm --filter @propfirm/web typecheck` and `pnpm --filter @propfirm/web lint`. Check exact values, null progress, both qualification variants and existing anchors. Apply the per-unit CI handoff if test inventory changes. Do not call the mechanical extraction a new runtime fix.

**Exit:** existing behavior passes its focused checks; extracted components render through the real dashboard; screen contract records props, states and separate ownership. Record commands/results and any pre-existing failure before Steps 2/3.

**Rollback:** restore only this step's exact recorded edits after inspecting later/unrelated work; return the dashboard to the original in-file composition. Never use broad checkout/reset. If later steps depend on these seams, undo dependent changes first. No persisted data changes exist.

## Step 2 — Clarify selected challenge, progress and risk

**Status:** pending. **Tier:** default. **Dependencies:** Step 1. May run alongside Step 3.

**Cold-start context:** `components/dashboard/challenge-progress.tsx` is extracted and wired by Step 1. It receives the existing parsed `TraderChallengeDetail`, with nullable `progressSummary`, exact target/risk strings, qualification variants and server completion eligibility. `components/challenge-target-gauge.tsx` already renders an SVG with exact captions. Read the Step 1 screen contract and `lib/trader-api.ts`; risk/target indicators must not calculate backend decisions.

**Tasks and scope:**

1. Make challenge identity, phase and reported lifecycle status lead the section. Put target progress and risk context within the agreed reading order; reduce repeated labels without losing information.
2. Keep current/target equity and realized/required profit in exact formatted text. The server `target.reached` flag compares current equity against target equity, while the decorative gauge ratio compares realized profit against required profit. Preserve those distinct meanings; gauge fullness cannot determine the status label. Retain the existing display-only coordinate conversion; no new gauge math is needed.
3. Make daily loss and maximum drawdown buffers, supplied references/floors, consistency, warnings and completion holds legible. Keep null/unavailable states explicit and model-specific qualification/scalping compatibility intact.
4. Preserve server `eligibleForAdminReview`; “target reached” must not imply “challenge passed,” “trading allowed” or “review eligible.” Keep current/required qualification counts and precision requirements visible where supplied.
5. Own only `components/dashboard/challenge-progress.tsx` and `test/dashboard-progress.test.tsx`. Compose existing primitives/tokens/utilities. Ask the coordinator to queue shared styling/interface changes for Step 4; do not edit shared files during parallel work.

**Verification:** `pnpm --filter @propfirm/web test src/test/dashboard-progress.test.tsx src/test/decimal-display.test.ts`, followed by web typecheck. Cover exact long/negative/zero decimals, missing risk/progress, target reached with holds, deliberately divergent equity-target/realized-profit-gauge cases, canonical and legacy variants, and statuses without relying on color. Coordinator applies the per-unit CI handoff before independent delivery.

**Exit:** all supplied progress/risk/hold facts remain accessible; no financial coercion or derived eligibility text; focused tests pass and the Step 1 prop contract remains unchanged.

**Rollback:** restore this step's two files to the Step 1 state; no Step 3 files or shared helpers are touched. Recheck the original dashboard integration tests.

## Step 3 — Simplify account facts and challenge navigation

**Status:** pending. **Tier:** default. **Dependencies:** Step 1. May run alongside Step 2.

**Cold-start context:** `components/dashboard/account-context.tsx` is extracted and wired. Current challenge selection is a local challenge ID owned by TraderShellRoute. The shell's `AccountSelector` and the collection both update it. Summary account counts come from `/me`, not from the challenge list. There is no established cross-route selected-account persistence contract in this plan.

**Tasks and scope:**

1. Organize account facts without repeating the selected challenge's primary identity/financial headline. Preserve public ID, account size, started date, account status and unlimited-duration versus deadline messaging. Do not label account size as balance.
2. Make current context obvious in the challenge collection and expose clear keyboard-accessible selection actions for other challenges. Keep collection visibility while selected details fail or load so another context remains reachable.
3. Handle many accounts, long IDs, pending account assignment and lifecycle status labels. Keep `/me` counts independent of collection length; do not add pagination/search unless the verified list contract and observed usability justify a separately recorded plan change.
4. Preserve the existing selector and callbacks. Do not add query parameters, localStorage account persistence, new subscriptions or account-scoped analytics links that the destination does not support.
5. Own only `components/dashboard/account-context.tsx` and `test/dashboard-account-context.test.tsx`. Shared helpers/CSS/route files are frozen until serial integration.

**Verification:** `pnpm --filter @propfirm/web test src/test/dashboard-account-context.test.tsx`, then web typecheck. Cover empty/multiple/long-ID/pending-ID cases, selected context semantics, keyboard action, callback challenge ID and both duration variants. Coordinator applies the per-unit CI handoff before independent delivery.

**Exit:** selected identity is unambiguous, all supported account facts remain available, and collection actions retain their original data contract. No overlap with Step 2's file manifest.

**Rollback:** restore this step's two files to Step 1 versions, leaving progress/risk files untouched; verify the composed dashboard again.

## Step 4 — Integrate hierarchy, responsive layout and tool navigation

**Status:** pending. **Tier:** default. **Dependencies:** Steps 2 and 3, integrated and checked.

**Cold-start context:** `components/trader-dashboard.tsx` is the public presentation entry, with extracted progress/account modules. `styles/app.css` contains dashboard-specific and unrelated public/terminal styles; shared `workspace.css` serves Admin. Existing `AppShell` already implements the collapsed desktop sidebar and mobile Sheet. This step integrates layout without changing shared shell or global palette behavior.

**Tasks and scope:**

1. Change `components/trader-dashboard.tsx` to the agreed reading order: compact global counts, selected-account progress/risk, qualification/account facts, then collection and secondary navigation. Preserve title/heading hierarchy, existing anchors and account selector behavior.
2. Add proposed `styles/trader-dashboard.css`, imported from `styles/app.css`, or narrowly extend existing dashboard rules. Keep all new selectors rooted in `.dashboard-canvas` and reuse semantic tokens; document the chosen approach in the screen contract. Do not edit shared workspace/global CSS or attach `.workspace-ui` to the trader shell.
3. Keep loading, empty and error layout consistent with success. Preserve readable risk/hold information at mobile widths, 200% zoom, both themes, reduced motion and long exact values. Use existing typography and spacing conventions.
4. Provide useful links to existing `/app/trading`, `/app/analytics`, `/app/trade-history` and support screens where appropriate. Describe them as navigation, without suggesting selected-account state carries across routes. No embedded performance chart or new data fetch belongs here.
5. Extend `test/trader-dashboard.test.tsx` with behavioral navigation/landmark checks only when needed. Use browser evidence for layout; do not create DOM snapshots that merely mirror JSX.

**Verification:** run dashboard/progress/account tests plus `src/test/trader-dark-theme.test.tsx`, `src/test/app-shell-sidebar.test.tsx` and `src/test/shell.test.tsx`; run web lint/typecheck/build. Browser-check 320, 375, 768, 1023, 1024, 1280 and 1920px widths in dark/light, keyboard selection and visible focus, reduced motion, 200% zoom, zero horizontal overflow and long values. Verify shared shell behavior remains intact. Coordinator applies the per-unit CI handoff if cases change.

**Exit:** hierarchy is visible in actual rendered evidence, every action reaches an existing target, values and identifiers remain readable, and unrelated app styling is unaffected. Fixture screenshots prove presentation only.

**Rollback:** restore the exact composition/CSS/import/test changes from this step; keep Steps 2/3's independently usable modules. Remove only the newly created dashboard stylesheet if no remaining reference needs it.

## Step 5 — Make refresh and asynchronous state transitions trustworthy

**Status:** pending. **Tier:** strongest. **Dependencies:** Step 4.

**Cold-start context:** `routes/trader-shell-route.tsx` currently fetches `/me`, the challenge list and selected detail using effects, independent retry counters and `active` guards. Selection persists through list reload if still present. A `/me` 401 redirects to login; list/detail 401 is visible resource failure. Success currently has no manual refresh action. The redesigned dashboard must never associate old account detail with a new selection.

**Tasks and scope:**

1. Add an explicit read-only refresh control using existing fetch wrappers and server responses. Reload session summary and challenge list, then the authoritative selected detail after selection reconciliation. Keep independent failure retries. Do not add periodic polling, fake freshness timestamps or a new query library.
2. Preserve valid selection; choose the first available challenge only when the old ID disappears, and handle a newly empty list. Clear/suppress previous detail before showing a changed selection. Guard both success and failure against out-of-order requests, stale list results, rapid refresh and unmount.
3. Disable/coalesce refresh while its operation is pending so one activation does not trigger a request storm. Preserve current 401 distinctions and visible service errors; do not mask failure with stale success or zero values. Keep the refresh control mounted or deliberately restore usable focus when session reloading replaces content with a skeleton; announce completion/failure through an accessible status message. Any API wrapper change needs an explicit justified manifest addition, not an assumed refactor.
4. Prefer improving existing effects/guards over generic resource infrastructure. Own `routes/trader-shell-route.tsx`, `components/trader-dashboard.tsx` refresh props/control, and proposed `test/trader-dashboard-resource-state.test.tsx`; update existing integration expectations only where behavior changes.
5. Test asynchronous behavior with controlled deferred responses: select A then B while A completes late; list removal; empty list; retry after failed refresh; independent 401/503/network errors; repeated refresh; unmount. Verify rendered identity and detail always agree, and keyboard refresh retains/restores usable focus with completion/failure announcements.

**Verification:** `pnpm --filter @propfirm/web test src/test/trader-dashboard-resource-state.test.tsx src/test/trader-dashboard.test.tsx src/test/api-client.test.ts`, then web lint/typecheck/build. Use deterministic deferred promises; passing a mocked test is not live API proof. Coordinator applies the per-unit CI handoff before independent delivery.

**Exit:** manual refresh retrieves actual supported resources, stale responses cannot overwrite current identity/detail, all failure/retry paths remain actionable, and measured request expectations show no unintended polling/duplicate refresh fanout.

**Rollback:** restore the exact route/control/tests from this step to Step 4; remove the refresh control with its props as one unit. Keep existing retry behavior intact and do not alter backend data.

## Step 6 — Reconcile verification and prepare independent review

**Status:** pending. **Tier:** default executor; strongest adversarial reviewer. **Dependencies:** Step 5.

**Cold-start context:** scope is frontend-only `/app`. Tests live in `apps/web/src/test`; actual scripts are in `apps/web/package.json`. `scripts/ci/tests.mjs` currently declares Web **541** tests across **2** shards and unit aggregate **2385**; `scripts/ci/verification.test.mjs` also asserts that aggregate. These are source baselines, not pass results. The root CI verifier checks artifact coverage/counts. No `test:e2e` script is established; use existing browser tooling rather than inventing one. Re-read manifests/configs because they may drift before execution.

**Tasks and scope:**

1. Run the focused changed-boundary tests first. Once stable, run the full web suite once, lint/typecheck/build, boundary tests and the CI verifier commands below. Audit the per-unit count reconciliations against fresh final output; reconcile suite and aggregate assertions in `scripts/ci/tests.mjs` and `scripts/ci/verification.test.mjs` only if further observed added/removed cases require it. Preserve unrelated integration/shard counts. Never lower expected counts to hide missing tests; do not modify CI workflow/gates to obtain green status.
2. Repeat the full browser matrix across initial loading, zero challenges, multiple contexts, missing progress, holds, error/retry, expired session and rapid switching. Check theme scope cleanup, sidebar/mobile keyboard behavior, and terminal input/socket continuity using the existing dedicated regression tests plus an authorized fixture browser environment. Do not place trades or require Engine readiness for dashboard UI proof.
3. Update [trader documentation](../docs/06-frontend/trader-dashboard.md) for the final implemented behavior and add proposed `plans/trader-dashboard/verification.md` with commands, fixture/live distinctions, screenshots, baseline failures, exact file/hash manifest and pending review/Git boundaries. Do not write test results into this blueprint before execution.
4. Obtain a read-only adversarial code review for wrong-account data, financial coercion, null-to-zero substitutions, missing states, shared-style leakage and scope creep. Fix material findings and rerun affected checks. Then hand off the concrete diff to independent Antigravity review and CTO acceptance; those approvals remain separate and must be recorded truthfully.
5. Finish with all changes unstaged/uncommitted unless separately authorized. Git availability does not authorize PR publication. If publication is later authorized, verify the accepted manifest and exact current HEAD, stage only accepted paths, reconcile exact-head mandatory CI/artifacts, and report any billing/runtime blockage. Do not merge or deploy without the corresponding authorization.

**Verification commands (future execution; not run for this blueprint):**

```bash
pnpm --filter @propfirm/web test
pnpm --filter @propfirm/web lint
pnpm --filter @propfirm/web typecheck
pnpm --filter @propfirm/web build
pnpm exec vitest run tests/boundaries
node --test scripts/ci/*.test.mjs
git diff --check
```

Run `pnpm exec prettier --check` against the explicit changed source/plan paths, including untracked files. For documentation ignored by `.prettierignore`, use `pnpm exec prettier --ignore-path /dev/null --check` with the explicit Markdown paths. Link-check new relative links and inspect untracked additions; `git diff --check` alone omits them. If a shared UI change is newly authorized, add that package's checks and affected-app regression coverage before acceptance. No database tests or broad platform repair is needed for the proposed frontend scope.

**Exit:** measured focused/full web/build/lint/type/boundary/CI-verifier results are recorded; responsive/accessibility/theme evidence and its limits are explicit; adversarial findings are resolved; independent Antigravity/CTO status is explicit. The implementation is ready for review only when that evidence exists. Production readiness and exact-head remote CI remain unverified until separately performed.

**Rollback:** report-only work can be withdrawn independently. Revert the coordinator's suite/aggregate edits in both CI files together with the tests they count; do not claim the suite passes after changing only declarations. Apply that same rule to each earlier unit's rollback. An implementation rollback proceeds Step 5 → Step 4 → Steps 2/3 → Step 1, limited to accepted task files. A published revert requires its own authorized review/Git workflow.

## Resume and plan mutation protocol

At each session start, read this plan, the screen contract (once created), the latest verification report and actual diffs. Recheck root/HEAD/worktrees/status and graph provenance. Never infer completion from a previous agent's prose or a historical test total. Log each completed review unit with its exact files, verification and remaining conditions; keep pending steps pending.

For a split, insertion, reorder, skip or abandoned approach: record the date/reason/source evidence and affected step IDs here; update dependency edges, file ownership, verification and rollback. Re-review any changed financial/state boundary or parallel schedule. A skipped step needs evidence its output already exists and is compatible. Scope requiring new API/DB behavior, shared token changes, persistent account selection, dependencies or unrelated fix-program work must be separated and receive task authorization before dependent implementation. Never silently expand this dashboard plan.

| Date       | Mutation                    | Reason / evidence                                                                                                                                                                        |
| ---------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-10-23 | Initial six-step plan       | User selected trader dashboard and overall layout/usability; current source inspected at the recorded HEAD.                                                                              |
| 2026-10-23 | Planning-review corrections | Added per-unit coordinator reconciliation of suite and aggregate CI declarations, independent collection exports, explicit equity/gauge distinction and refresh focus/status acceptance. |

## Blueprint review record

Adversarial planning review: **PASS**, 2026-10-23, read-only strongest-tier reviewer (`gpt-6-astra`). The initial CI-count lifecycle blocker was corrected and re-reviewed: every independently delivered unit now reconciles suite and aggregate assertions through one coordinator. Smaller corrections cover independently renderable challenge collection exports, equity-based target status versus realized-profit gauge coordinates, and refresh focus/status feedback. No remaining concrete planning blocker was reported.

This is a plan-quality check, distinct from Antigravity implementation review, CTO acceptance and runtime validation. No application tests or browser checks were executed for this blueprint; all six implementation steps remain pending.
