# Prop Venturas — official design system

This is the current visual authority for the standalone Prop Venturas prototype
and its Figma reconstruction handoff. It supersedes earlier green palette and
system-font guidance. [SOURCE-BRIEF.md](SOURCE-BRIEF.md) remains preserved
verbatim as the complete functional brief; its earlier brand styling is
overridden by this specification.

## Theme colors

| Semantic token          | Dark      | Light     | Public CSS variable |
| ----------------------- | --------- | --------- | ------------------- |
| Background              | `#090909` | `#FAFAFA` | `--background`      |
| Sidebar                 | `#111111` | `#FFFFFF` | `--sidebar`         |
| Card                    | `#171717` | `#F2F2F2` | `--card`            |
| Elevated surface        | `#202020` | `#FFFFFF` | `--surface`         |
| Primary text            | `#FFFFFF` | `#090909` | `--foreground`      |
| Secondary text          | `#A3A3A3` | `#666666` | `--muted`           |
| Border                  | `#292929` | `#E5E5E5` | `--border`          |
| Accent / primary action | `#D94A00` | `#D94A00` | `--accent`          |
| Accent hover            | `#F05A12` | `#B83E00` | `--accent-hover`    |

Compatibility aliases map `--bg` to background, `--text` to foreground and
`--brand` to accent. `--surface` means an elevated surface; ordinary content
cards use `--card`. Do not collapse sidebar, card and elevation into one layer.

Use orange for primary actions, selected highlights, brand details and chart
emphasis. The official 60/30/10 composition is dark mode: 60% deep black, 30% Signal
Orange and 10% white; light mode: 60% off-white, 30% Signal Orange and 10% deep
black. These are overall visual proportions, not a requirement to fill 30% of
every dashboard with orange. Concentrate orange in primary actions, highlights,
charts and brand elements; dense operational surfaces stay readable and neutral.

Keep semantic profit/success teal and loss/error rose. Warning and information
remain distinct from orange brand emphasis. A selected orange control never
proves profit, approval, settlement or trading eligibility. Pair status color
with a readable label and, where useful, an icon or sign.

## Action and label contrast

The default action fill is exactly `#D94A00`, with `#090909` text. Dark-theme
hover `#F05A12` keeps `#090909` text. Light-theme hover `#B83E00` uses `#FFFFFF`
text. Approximate contrast ratios for these pairings are 4.67:1, 5.86:1 and
5.63:1 respectively. White on the default orange is only about 4.26:1 and is
not the normal-size action-label pairing.

Small orange brand labels use `#F05A12` in dark mode and `#B83E00` in light
mode. The base accent token remains `#D94A00`. Focus rings, disabled states,
errors and selected controls must remain distinguishable in both modes.

## Typography

| Role                                   | Font          | Weight            |
| -------------------------------------- | ------------- | ----------------- |
| Brand and headings                     | Space Grotesk | 600–700; hero 700 |
| Body and explanatory copy              | Inter         | 400               |
| Navigation and buttons                 | Inter         | 500–600           |
| Balances, financial figures and tables | IBM Plex Mono | 400–600           |

Bundle official font assets locally with their licenses. Fonts must work
without runtime external requests. System fallbacks provide resilience only;
they are not the intended brand typography. Use tabular figures and preserve
exact financial strings outside chart geometry.

| Type role                    | Desktop size | Mobile size |
| ---------------------------- | ------------ | ----------- |
| Hero                         | 56–72px      | 32–40px     |
| Page heading                 | 30–36px      | 24–28px     |
| Section heading              | 22–26px      | 18–22px     |
| Body                         | 14–16px      | 14–16px     |
| Button                       | 14–16px      | 14px        |
| Balance / financial headline | 28–36px      | 22–28px     |
| Table                        | 12–14px      | 12–13px     |

The implementation uses 32px desktop balances, 26px mobile detail balances,
and 22px compact mobile summary balances. Welcome headings use 26px on
desktop and 22px on mobile. These stay within the official recommended ranges.

Choose within these ranges according to information density. Do not shrink
mobile financial tables below their range to fit a desktop grid; use a
labelled horizontal scroll region or a structured mobile layout.

## Layout and components

Retain the shared 8px layout rhythm, with 4px subdivisions for dense controls.
Use differentiated neutral surfaces, restrained borders and clear spacing.
Primary actions use orange sparingly; financial and emergency actions retain
their own semantic states and explicit confirmation treatments.

The three portals share foundations and components while preserving their
roles: Trader account context and execution states, Admin evidence and
privileged decisions, and Support conversations and permitted read context.
Dark/light modes, responsive layouts, keyboard focus and reduced motion remain
part of the component specification.

This specification changes presentation only. It grants no API, payment,
trading, database, authentication or publication authority. Every record and
financial value in the standalone prototype remains SAMPLE DATA.

## Figma handoff boundary

[FIGMA-HANDOFF.md](FIGMA-HANDOFF.md) describes editable reconstruction using
these variables, type styles and shared components. The deliverable is a
standalone clickable browser prototype plus a reconstruction package. It is
not a native `.fig` document and does not claim Figma nodes, Auto Layout frames
or hosted prototype connections have already been created.
