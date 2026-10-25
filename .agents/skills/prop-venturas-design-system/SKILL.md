---
name: prop-venturas-design-system
description: Work on Prop Venturas shared UI primitives, semantic tokens, brand, typography, themes, accessibility or responsive interface craft.
---

# prop-venturas-design-system

Keep visual and interaction consistency through existing shared components. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [06-frontend/design-system.md](../../../docs/06-frontend/design-system.md)
- [06-frontend/trader-dashboard.md](../../../docs/06-frontend/trader-dashboard.md)

Authoritative source entry points:

- [packages/ui/src/styles/globals.css](../../../packages/ui/src/styles/globals.css)
- [packages/ui/src/components/](../../../packages/ui/src/components/)
- [packages/ui/src/brand/prop-venturas-brand.tsx](../../../packages/ui/src/brand/prop-venturas-brand.tsx)
- [packages/ui/src/theme/theme-provider.tsx](../../../packages/ui/src/theme/theme-provider.tsx)
- [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md)

## Invariants

- Reuse shared exported primitives/tokens and Prop Venturas brand variants. Brand color and functional success color are distinct.
- Themes, labels, focus, reduced motion, touch areas, readable exact values and interaction states belong to the component contract. Licensing/attribution remains protected.

## Working procedure

1. Check task/worktree/status and inspect the existing component/token hierarchy before inventing a parallel one.
2. Make the smallest coherent authorized visual/interaction change across relevant states; preserve marketing theme isolation.
3. Evaluate actual rendered alignment, text wrapping, contrast, dialog focus and narrow layout; do not substitute screenshots for behavior evidence.

## Validation

Run relevant component/app checks and rendered light/dark, keyboard, reduced-motion and responsive QA when authorized. For documentation-only work check references/format without touching UI source.

## Prohibited changes and common mistakes

No unapproved dependency/component installation, notice/license change, branding invention, financial calculation or production appearance change during documentation-only tasks such as DOCS-002.

Common mistakes: Hard-coded theme colors bypassing tokens; small brand-green text with unreadable contrast; chart-only exact values; losing focus after dialog completion.

## Handoff

Report touched tokens/components, visual/interaction rationale, states and browser/contrast evidence, unverified accessibility limits and scope.
