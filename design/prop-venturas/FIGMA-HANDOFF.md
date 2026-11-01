# Prop Venturas — Figma handoff

This package is a browser prototype and reconstruction specification, not a
native Figma document. No `.fig` file, Figma nodes, editable Auto Layout frames,
or Figma-hosted prototype connections were created. The supplied HTML/CSS and
screen captures are visual references; the specifications below define how to
rebuild editable components without flattening the interface into images.

All customer records, metrics, chart points, statuses and times are **SAMPLE
DATA**. No screen is evidence of a live financial, security or trading outcome.

The [official design system](OFFICIAL-DESIGN-SYSTEM.md) is the current visual
authority. Its orange palette and three-font typography supersede the earlier
brand styling in the preserved original brief.

## File pages

1. `00 · Foundations` — variables, type scale, layout, icons, status semantics.
2. `01 · Components` — shared navigation, forms, tables, charts, dialogs, states.
3. `02 · Trader` — every Trader destination in SITEMAPS.md.
4. `03 · Admin` — every Admin destination in SITEMAPS.md.
5. `04 · Support` — every Support destination in SITEMAPS.md.
6. `05 · Responsive` — major journeys at mobile and tablet sizes.
7. `06 · Journeys` — the ten connected workflows in the prototype design studio.
8. `07 · States & Security` — error, empty, pending, uncertain, restricted and expired.
9. `08 · Developer Handoff` — contracts, role boundaries and source conflicts.

## Frame naming

`{Portal} / {Route title} / {Scenario} / {Width} / {Theme}`

Examples:

- `Trader / Challenges / Selected 25K · Window open / 1440 / Dark`
- `Trader / Invoice / Detected · Unconfirmed / 390 / Light`
- `Trader / Terminal / Request acknowledged · Fill unconfirmed / 1440 / Dark`
- `Admin / Challenge review / Hold · Settlement incomplete / 1280 / Light`
- `Admin / Break glass / Final confirmation / 1440 / Dark`
- `Support / Ticket / Internal note composer / 390 / Light`

Use frame widths **1440, 1280, 1024, 768, 390 and 320**. Desktop height starts at
1024; allow vertical scrolling rather than compressing records. Mobile height
starts at 844. Preserve real copy and long reference IDs in responsive variants.

## Variables

Create `Color` with `Dark` and `Light` modes. Use
[OFFICIAL-DESIGN-SYSTEM.md](OFFICIAL-DESIGN-SYSTEM.md) as the visual source of
truth and align machine-readable tokens to it. Bind every component to semantic variables, including
dialog overlays, chart geometry, selection, disabled controls and table borders.

| Semantic role        | Dark      | Light     |
| -------------------- | --------- | --------- |
| Background           | `#090909` | `#FAFAFA` |
| Sidebar              | `#111111` | `#FFFFFF` |
| Card                 | `#171717` | `#F2F2F2` |
| Elevated surface     | `#202020` | `#FFFFFF` |
| Primary text         | `#FFFFFF` | `#090909` |
| Secondary text       | `#A3A3A3` | `#666666` |
| Border               | `#292929` | `#E5E5E5` |
| Accent / action fill | `#D94A00` | `#D94A00` |
| Accent hover         | `#F05A12` | `#B83E00` |
| On default accent    | `#090909` | `#090909` |
| On hovered accent    | `#090909` | `#FFFFFF` |
| Small brand label    | `#F05A12` | `#B83E00` |
| Positive             | `#68D4BA` | `#14735E` |
| Negative             | `#FF9AAB` | `#B33250` |
| Warning              | `#EDC77E` | `#876013` |
| Informational        | `#A9C6FF` | `#315FA9` |

Orange denotes the product, selected context and primary actions.
Positive status/profit uses teal; negative uses rose. Pair every color with
text, an icon, a sign or another non-color cue.

Apply the official 60/30/10 composition: dark mode uses 60% deep black, 30%
Signal Orange and 10% white; light mode uses 60% off-white, 30% Signal Orange
and 10% deep black. These describe overall visual proportions. Do not fill 30%
of every dashboard with orange. Concentrate it in actions, highlights, charts
and brand details. Default orange actions use dark text (about 4.67:1);
dark-mode hover keeps dark text (about 5.86:1), while light-mode hover uses
white text (about 5.63:1). White on the default accent is about 4.26:1 and is
not the normal-size action-label treatment.

Public CSS tokens are `--background`, `--sidebar`, `--card`, `--surface`
(elevated), `--foreground`, `--accent` and `--accent-hover`. Compatibility
aliases `--bg`, `--text` and `--brand` point to their semantic equivalents.

Create `Space` values 4, 8, 12, 16, 20, 24, 32, 40 and 48px. Use 8px as the
primary layout rhythm and 4px for dense operational alignment. Radius variables:
5px badge, 7px input/button, 12px panel, 14px dialog. Borders are 1px.

## Type styles

Use **Space Grotesk** for headings and brand, weights 600–700 (hero 700);
**Inter** for body at 400 and navigation/buttons at 500–600; and
**IBM Plex Mono** for balances, financial figures and tables at 400–600.
Use official locally bundled assets with their font licenses. No runtime
external font request is required; system fallbacks are resilience only.

| Style           | Desktop size | Mobile size | Font                  |
| --------------- | ------------ | ----------- | --------------------- |
| Hero            | 56–72px      | 32–40px     | Space Grotesk 700     |
| Page heading    | 30–36px      | 24–28px     | Space Grotesk 600–700 |
| Section heading | 22–26px      | 18–22px     | Space Grotesk 600–700 |
| Body            | 14–16px      | 14–16px     | Inter 400             |
| Button          | 14–16px      | 14px        | Inter 500–600         |
| Balance         | 28–36px      | 22–28px     | IBM Plex Mono 400–600 |
| Table           | 12–14px      | 12–13px     | IBM Plex Mono 400–600 |

Compact mobile summary balances use 22px; mobile detail balances use 26px.
Welcome section headings use 26px desktop and 22px mobile.

Use tabular numerals for financial text. Exact financial strings must remain
visible outside charts. Keep mobile data legible through scrolling or a
structured mobile adaptation rather than shrinking it below the type scale.

## Auto Layout construction

- `Shell/Desktop`: horizontal Auto Layout; sidebar fixed 224px, workspace Fill.
  Header fixed minimum 76px; content vertical, Fill, padding 32px, gap 24px.
  At 1280, sidebar 202px and content padding 24px. Expanded and collapsed
  variants share the same navigation identity and accessible names.
- `Shell/Tablet`: hide persistent sidebar below 1024px; use a modal drawer.
  Content remains Fill with a minimum width of 0 so tables scroll internally.
- `Shell/Mobile`: vertical, 16px horizontal padding; 44px action targets; the
  account selector remains available. Keep the prototype role switch outside
  application shell components in Figma.
- `Panel`: vertical Auto Layout, Fill width, Hug height; 20px content padding,
  header horizontal with title Fill and actions Hug. Mobile padding 16px.
- `MetricStrip`: four Fill cells with dividers; mobile wraps to 2×2, then a single column below 360px. Each cell
  holds label, exact value and contextual caption; never give unknowns a zero.
- `Table`: vertical Auto Layout of header and rows; each column uses a shared
  width. Horizontal scroll container on narrow screens, with a labelled region.
  Do not shrink 8-column tables until the text is illegible.
- `TicketWorkspace`: information rail / conversation Fill / customer context;
  mobile stacks context and conversation in reading order. Keep internal notes
  as a distinct component variant, excluded from Trader conversation instances.
- `Terminal`: market rail / chart Fill / order rail, then account tabs below.
  Mobile retains the chart and opens order entry as a sheet; do not scale the
  entire desktop workspace into a phone frame.
- `Dialog`: centered, maximum 620px, viewport margins 16px. Separate header,
  scrollable content and action group. Mobile trading actions use bottom-sheet
  geometry; long privileged operations use a scrollable full-height treatment.

## Component library

Use these component names and variant axes. Bind text/content rather than
detaching instances to represent each screen.

| Component                                                                   | Properties / variants                                 |
| --------------------------------------------------------------------------- | ----------------------------------------------------- |
| `Navigation/Sidebar`                                                        | Portal, expanded/collapsed/mobile, active destination |
| `Navigation/Header`                                                         | Portal, selected account, notifications, theme        |
| `Navigation/Tabs`                                                           | Active item, scrollable                               |
| `Navigation/Pagination`                                                     | Current page, total pages, disabled edges             |
| `Account/Switcher`                                                          | Account, open/closed, stage, unavailable              |
| `Challenge/Tier`                                                            | 10K/25K/50K/100K/200K, selected, unavailable          |
| `Data/Metric`                                                               | Value, unavailable, positive/negative/neutral         |
| `Data/TableRow`                                                             | Default, hover, selected, restricted                  |
| `Data/Status`                                                               | Neutral, positive, negative, warning, info, brand     |
| `Data/Progress`                                                             | Active, target reached, held, unavailable             |
| `Data/Timeline`                                                             | Public, internal, audit, pending                      |
| `Chart/Equity`                                                              | Theme, account, accessible values                     |
| `Chart/PnL`                                                                 | Theme, period, positive/negative values               |
| `Chart/Candlestick`                                                         | Symbol, timeframe, connection state, order markers    |
| `Form/Input`                                                                | Default, focus, invalid, disabled, read-only          |
| `Form/Password`                                                             | Hidden/revealed, invalid, disabled                    |
| `Form/Select`                                                               | Closed/open, selected, disabled                       |
| `Form/Checkbox`                                                             | Unchecked, checked, disabled, error                   |
| `Form/UploadSlot`                                                           | Empty, selected, invalid, submitted, restricted       |
| `Action/Button`                                                             | Primary/secondary/ghost/danger; state; icon           |
| `Action/Confirmation`                                                       | Ordinary, privileged, financial, severe warning       |
| `Message/Ticket`                                                            | Customer, agent, internal note                        |
| `Feedback/Resource`                                                         | Loading, empty, error, restricted, uncertain, success |
| `Feedback/Invoice`                                                          | Creating, awaiting, detected, confirming, confirmed,  |
| provisioning, activated, expired, failed, manual review, network, uncertain |

Show hover, focus, selected, disabled, loading, success, warning, error, empty
and restricted variants in the component page. The browser studio provides a
reference gallery; it does not claim to have created native Figma variants.

## Prototype connections

Recreate the ten journeys in `#/studio/flows` as named Figma flows. Link role
handoffs to the relevant sample record. Use overlay interactions for rules,
trade detail, protection modification, payout confirmation and privileged
decisions. Use component state changes for tier selection, Buy/Sell, filters,
coupon feedback and invoice outcomes.

Use instant transitions for financial state changes; 120–180ms dissolve/slide
only where it clarifies navigation. Supply a reduced-motion variant. Never use
an animation to imply confirmed execution, settlement or approval.

## State and API handoff

- Payment detection is neither confirmation nor fulfillment.
- Order acknowledgement is neither a fill nor a successful position close.
- Profit target achievement is neither qualification nor approval nor funding.
- Subscription entitlement and trading/risk permissions are separate facts.
- Funded loss floor is static; no daily funded drawdown or funded profit target.
- Payout share and minimum are returned server facts; do not implement a
  conflicting share sequence from design copy.
- Server-checked UTC windows govern purchasing and renewal.
- KYC uses supported fields and document categories, with protected viewing.
- Support customer context follows actual read permissions, not a visual mock
  of Admin access. Customer-visible messages exclude internal notes.
- Privileged decisions require production permission checks, fresh auth,
  idempotency, revalidation, audit evidence and accurate uncertain outcomes.

Portal handoff files record inspected source contracts and unsupported details.
The existing React applications should consume their existing APIs and shared
UI package; the prototype is not a replacement runtime or backend specification.

## Delivery gates

Screenshots and the standalone prototype prove presentation and local sample
interactions only. Native Figma reconstruction, independent Antigravity review,
CTO acceptance, full production accessibility review, exact-head CI and any
deployment remain separate work. No current implementation plan is marked
complete by this design package.
