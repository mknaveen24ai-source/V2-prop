# Shared design system

**Status:** shared `@propfirm/ui` primitives, Tailwind 4.3.3 tokens, theme provider and Prop Venturas brand components exist. This source review is not a current accessibility certification.

## Tokens, components and brand

[Global styles](../../packages/ui/src/styles/globals.css) define semantic surfaces, text, borders, interactive and status colors with light/dark variables. [Components](../../packages/ui/src/components/) include buttons, fields, dialogs, menus/forms and feedback primitives; use their exported APIs before creating parallel components.

[Brand source](../../packages/ui/src/brand/prop-venturas-brand.tsx) provides mark, wordmark and lockup variants. Brand green is distinct from functional success. Use token foreground/surface combinations for text rather than applying logo green indiscriminately to small text.

[Theme provider](../../packages/ui/src/theme/theme-provider.tsx) manages application theme state. Marketing intentionally has a separate theme preference key. Do not couple one app's stored preference or CSS selector to another app without an explicit design change.

## Product interface rules

Reuse concentric radii, spacing, type hierarchy and focus styles through existing primitives. Include keyboard focus, dialog return focus, labels/validation, touch targets, reduced motion and loading/empty/error/pending states. Responsive tables and exact financial text must remain readable at narrow widths.

Charts may use numeric projection but display exact backend text independently. Do not hide the financial value behind a tooltip-only approximation. Action confirmation and uncertain-response retry must remain usable on keyboard/mobile layouts.

## Sources and validation

[UI manifest](../../packages/ui/package.json), [shared components config](../../packages/ui/components.json), [web components config](../../apps/web/components.json), [web components](../../apps/web/src/components/) and [marketing styles](../../apps/marketing/src/styles/marketing.css) define the actual integration.

Use component tests and rendered light/dark/responsive/keyboard/reduced-motion QA for affected interfaces. DOCS-001 changed no component, token, image or CSS. Preserve [third-party notices](../../THIRD_PARTY_NOTICES.md) and existing licensed asset attribution.

Related: [trader dashboard](trader-dashboard.md), [terminal](trading-terminal.md), [marketing](marketing-website.md).
