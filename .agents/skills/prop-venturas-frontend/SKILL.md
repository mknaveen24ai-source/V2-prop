---
name: prop-venturas-frontend
description: Build or review Prop Venturas Trader, Admin, Support or static marketing interfaces while preserving exact financial display and server mutation authority.
---

# prop-venturas-frontend

Deliver usable UI backed by actual contracts and source routes. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [06-frontend/trader-dashboard.md](../../../docs/06-frontend/trader-dashboard.md)
- [06-frontend/trading-terminal.md](../../../docs/06-frontend/trading-terminal.md)
- [06-frontend/marketing-website.md](../../../docs/06-frontend/marketing-website.md)

Authoritative source entry points:

- [apps/web/src/app/app.tsx](../../../apps/web/src/app/app.tsx)
- [apps/web/src/lib/](../../../apps/web/src/lib/)
- [apps/admin/src/app/app.tsx](../../../apps/admin/src/app/app.tsx)
- [apps/support/src/app/app.tsx](../../../apps/support/src/app/app.tsx)
- [apps/marketing/src/app.tsx](../../../apps/marketing/src/app.tsx)

## Invariants

- Use backend decimal strings for money/P&L/risk/eligibility text. Finite-number adaptation belongs only to canvas/chart coordinates.
- Financial mutations need confirmation, duplicate prevention, stable uncertain-retry keys, visible failure and authoritative refresh. Marketing has no operational API/realtime/secret dependency.

## Working procedure

1. Record branch/worktree/status and identify the exact application/route. Read its actual API contract and shared primitives.
2. Preserve session/ownership boundaries and loading/empty/error/pending states; prevent old requests/account selections from overwriting current state.
3. Verify theme, keyboard focus, reduced motion and responsive layouts. During documentation-only tasks keep static marketing source and hosting frozen; modify only explicitly allowed README/docs files.

## Validation

Run the owning app's test/typecheck commands when authorized, then rendered browser QA for the changed flow. Backend financial/database correctness requires its own tests; UI mocks do not prove it.

## Prohibited changes and common mistakes

No fabricated balances/stock/eligibility, numeric financial text, secret-bearing public vars, duplicate UI systems or unauthorized production website/deploy change.

Common mistakes: Turning null risk into zero; ACCEPTED shown as filled; chart totals driving exact text; a mailto draft described as a saved waitlist submission.

## Handoff

Report route/contract/component scope, user-visible change, interaction/theme/browser evidence and limitations without claiming backend deployment.
