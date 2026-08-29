version: "alpha"
name: "PropFirm V2 — Minimalism & Swiss Style"
description: "Swiss-inspired design system for the PropFirm V2 landing page, trader terminal, trader dashboards, SUPER_ADMIN portal, and support workspace."
colors:
primary: "#000000"
secondary: "#FFFFFF"
tertiary: "#F5F1E8"
neutral: "#808080"
surface: "#B38B6D"

typography:
h1:
fontFamily: sans-serif
fontSize: 2.25rem
fontWeight: 700
body-md:
fontFamily: sans-serif
fontSize: 1rem
fontWeight: 400
label-caps:
fontFamily: sans-serif
fontSize: 0.75rem
fontWeight: 500

rounded:
sm: 2px
md: 4px
lg: 8px

spacing:
sm: 2.0rem
md: 4.0rem
lg: 8.0rem

17 — Design System

Project: PropFirm V2
Design direction: Minimalism + Swiss Style
Applies to: Landing page, Trader Portal, Trading Terminal, SUPER_ADMIN Portal, Support Workspace
Light / Dark: Full support
Density: 3/10 marketing, 7/10 trading/admin operational surfaces
Variance: 2/10 — structured
Motion: 4/10 — subtle

1. Design Intent

PropFirm V2 uses a Swiss-inspired design system built around:

Grid
Typography
Hierarchy
Restraint
Function
Contrast
Consistency

The interface should feel engineered rather than decorated.

The system should not imitate generic fintech dashboards with glowing cards, heavy glassmorphism, oversized gradients, or random rounded components.

The visual language is:

Clean
Geometric
Functional
Grid-based
Editorial
Precise
Professional
Quiet
High-contrast

The landing page may be spacious and expressive.

The trading terminal, SUPER_ADMIN portal, and support workspace must remain operationally dense while still following the same grid and typographic logic.

2. Swiss Design Philosophy

The Swiss approach is not minimalism for its own sake.

It treats layout as a system.

Primary ideas:

mathematical grid;

consistent alignment;

clear type hierarchy;

restrained color;

objective visual order;

asymmetry within structure;

strong negative space;

content before decoration.

For PropFirm V2:

The grid is the visual API.

Every screen should look intentionally constructed, not randomly arranged.

3. Core Style

Style:

Minimal
Swiss
Editorial
Geometric
Functional
Technical

Keywords:

clean
simple
spacious
structured
precise
high contrast
sans-serif
grid-based
asymmetric
data-first
essential

Era reference: 1950s Swiss / International Typographic Style

The product should borrow the system logic of the movement, not imitate vintage posters literally.

4. Visual Rules

Always prefer:

structure over decoration;

typography over illustration;

spacing over empty ornament;

borders over heavy shadow;

real product data over fake visuals;

one strong visual idea per section;

asymmetry over generic equal-card grids.

Avoid:

visual noise;

excessive glows;

giant pill buttons;

neon fintech styling;

decorative trading charts;

unnecessary gradients;

random corner radii;

generic AI-generated SaaS composition.

5. Brand Palette

Core palette:

Black   #000000
White   #FFFFFF
Beige   #F5F1E8
Grey    #808080
Taupe   #B38B6D

Purpose:

Black

Reference brand anchor.

Use for:

typography;

high-contrast controls;

logo;

strong separators;

selected states.

White

Use for:

light backgrounds;

cards;

text on dark surfaces;

negative space.

Beige

Use for:

extended surfaces;

editorial sections;

alternating landing sections;

subtle warmth.

Grey

Use for:

secondary text;

disabled content;

borders;

muted metadata.

Taupe

Use sparingly for:

decorative editorial accents;

selected non-semantic highlights;

visual grouping;

premium surface variation.

6. Pure Black Runtime Rule

The palette contains:

#000000

as the primary brand anchor.

However, large application surfaces should normally use an off-black/charcoal runtime token instead of pure black.

Recommended dark surface family:

--ink-950: #111111
--ink-900: #171717
--ink-800: #222222

This follows the supplied rule:

No pure black for large UI surfaces.

Pure black remains valid for:

logo;

fine borders;

small high-contrast elements;

print-like editorial accents;

selected button states where contrast is verified.

7. Semantic Colors

Brand color and trading meaning must remain separate.

Functional semantic colors are allowed as exceptions to the neutral Swiss palette.

Recommended semantic direction:

Positive / Profit     deep green
Negative / Loss       deep red
Warning / Review      restrained amber
Information / Live    muted blue
Critical              dark red

Rules:

saturation should remain controlled;

no neon green;

no electric red;

semantic colors must pass contrast requirements;

color must never be the only status indicator.

Green means:

profit;

success;

positive state.

Red means:

loss;

breach;

destructive action.

Amber means:

pending review;

warning;

attention.

Blue means:

informational;

active feed/system state where success is not implied.

Taupe is not a profit/success color.

8. Theme Tokens

Use semantic tokens rather than hardcoded values inside components.

Required token families:

--background
--foreground

--surface
--surface-muted
--surface-elevated
--surface-editorial

--border
--border-strong

--text-primary
--text-secondary
--text-muted
--text-inverse

--brand-primary
--brand-secondary
--brand-tertiary
--brand-neutral
--brand-surface

--positive
--negative
--warning
--info
--critical

--focus
--selection

9. Light Theme

Recommended light direction:

Background       #FFFFFF
Editorial        #F5F1E8
Primary text     off-black
Secondary text   grey
Borders          light neutral grey
Accent surface   restrained taupe

The light theme should feel paper-like, editorial, and spacious.

Avoid bright white-on-white card stacks with excessive shadow.

Use borders, spacing, and layout hierarchy instead.

10. Dark Theme

Recommended dark direction:

Background       #111111
Surface          #171717
Elevated         #222222
Primary text     #F7F7F5
Secondary text   muted grey
Borders          restrained charcoal/grey
Editorial accent darkened beige/taupe family

The dark theme should feel calm and technical.

Avoid:

blue-black sci-fi styling;

green glows;

bright neon accents;

glass on every card.

11. Color Usage Ratio

Recommended landing-page ratio:

60–70% primary background
20–30% secondary/tertiary surface
5–10% accent / semantic use

Trading/admin screens should use even less decorative accent color.

Data and state colors receive priority.

12. Typography

Use a neutral sans-serif system.

Recommended categories:

Display / Hero
UI Sans
Label / Caption
Monospace / Numeric

Primary Swiss principle:

Typography creates hierarchy.

Avoid relying on ornamental containers to create hierarchy.

13. Font Families

Recommended UI direction:

Primary sans:
Inter
Helvetica Neue
Arial
system sans-serif

Preferred practical implementation:

font-family:
  Inter,
  "Helvetica Neue",
  Arial,
  sans-serif;

Monospace:

JetBrains Mono

Use monospace selectively for:

account IDs;

trade IDs;

order IDs;

prices where helpful;

technical metadata;

code-like information.

Do not make the entire trading interface monospace.

14. Type Scale

Marketing:

Hero:
clamp(2.5rem, 5vw, 4rem)

H1:
2.25rem

H2:
1.5rem

Body:
1rem / 1.6

Small:
0.875rem

Label:
0.75rem

Operational UI may use:

12px metadata
13–14px table/support secondary text
14–16px primary UI text
18–24px important metric headings

15. Hero Typography

Hero headlines:

weight 700;

tight tracking;

short line length;

high contrast;

no decorative gradient text.

Recommended:

font-size: clamp(2.5rem, 5vw, 4rem);
line-height: 0.98–1.08;
letter-spacing: -0.03em;

Use deliberate line breaks where composition benefits.

16. Body Typography

Body copy:

16px
line-height 1.6
max-width 72ch
weight 400

Long marketing text should never span the full 1280px content width.

17. Labels

Labels and captions:

12–14px
weight 500
slight letter spacing

Uppercase may be used for:

eyebrow labels;

section identifiers;

terminal metadata;

system status headings.

Do not uppercase full paragraphs.

18. Numeric Typography

Use tabular numerals for:

balance;

equity;

P&L;

price;

drawdown;

profit target;

countdowns;

payouts;

percentages.

This prevents the UI from visually shifting as numbers update.

19. Grid System

CSS Grid is the primary layout system.

Marketing:

12-column minimum
16-column allowed for complex editorial compositions

Maximum content width:

1280px

Container:

width: min(100% - 3rem, 1280px);
margin-inline: auto;

Desktop should visibly respect the column system.

20. Grid Philosophy

Avoid generic:

3 equal cards
3 equal features
4 identical marketing tiles

Prefer:

7/5 split;

8/4 split;

5/7 split;

3/6/3 editorial composition;

staggered asymmetric grid;

zig-zag text/visual sections.

Repeated equal columns are allowed only where the data structure genuinely requires them.

Examples:

pricing tiers;

compact KPI tables;

comparison matrix.

21. Landing Layout

Default structure:

Navbar
Hero
Live Transparency
Challenge Plans
How It Works
Product Preview
Why PropFirm
Trading Conditions
Rules
Payouts
Security / Trust
Real Testimonials
FAQ
CTA
Footer

The layout must remain visually Swiss even when content density increases.

22. Hero Layout

Default:

Split-screen

Recommended desktop:

7 columns text
5 columns visual

or:

6 / 6

when the visual is strong.

The visual must be actual product UI, data, chart, or art-directed illustration—not an arbitrary glowing orb.

23. Feature Sections

Use alternating text + product visual.

Example:

Section A:
5 columns text
7 columns product visual

Section B:
7 columns product visual
5 columns text

This creates rhythm without decorative clutter.

24. Section Rhythm

Base spatial unit:

8px

Section vertical spacing:

clamp(4rem, 8vw, 8rem)

Internal component spacing uses the normal 8px rhythm.

Do not apply 4–8rem gaps inside dense application UI.

25. Spacing Scale

Recommended operational scale:

4px
8px
12px
16px
24px
32px
48px
64px
96px
128px

Front-matter semantic spacing:

sm = 2rem
md = 4rem
lg = 8rem

These represent section-level spacing, not every component gap.

26. Responsive Breakpoints

Recommended:

sm   480px
md   768px
lg   1024px
xl   1280px
2xl  1536px

All major multi-column layouts collapse below:

768px

unless a specific component has a better intermediate composition.

27. Mobile Rules

Required:

no horizontal page overflow;

minimum readable text;

no clipped tables without explicit scroll containers;

mobile navigation simplified;

chart controls remain usable;

touch targets approximately 44px where practical.

Do not use:

h-screen

Prefer:

min-h-[100dvh]

for full-height surfaces.

28. Z-Index Contract

Use one shared scale:

base        0
sticky-nav  100
overlay     200
modal       300
toast       500

Do not introduce arbitrary values like:

z-index: 999999

inside random components.

29. Shapes

Swiss direction favors sharp geometry.

Base radius:

0px

Token scale:

sm 2px
md 4px
lg 8px

Use radius only when it improves:

touch affordance;

dialog distinction;

input readability;

chart tooltip clarity.

Avoid rounded-everything SaaS styling.

30. Borders

Borders are a major structural device.

Recommended:

1px standard
1.5px emphasized control
2px focus/critical emphasis

Use borders to define:

tables;

panels;

cards;

filters;

input groups;

dashboard regions.

Do not make every panel float with shadow.

31. Shadows

Shadows should remain subtle.

Example:

0 2px 12px rgba(0,0,0,0.06)

Use mainly for:

popovers;

floating menus;

modals;

temporary overlays.

Cards should normally be defined by:

grid
spacing
border
surface

not depth effects.

32. Elevation

Elevation hierarchy:

Base
Raised
Overlay
Modal
Toast

The visual difference should remain restrained.

No glowing floating panels.

33. Motion System

Motion level:

4/10

Animations should be:

subtle;

useful;

predictable;

performance-safe.

34. Motion Physics

Recommended:

ease-out
200–300ms

Entry:

opacity 0 → 1
translateY 16px → 0
420ms ease-out

List stagger:

80ms

Page transition:

fade only
200ms

35. Motion Performance

Animate only:

transform
opacity

where possible.

Avoid layout-triggering animation of:

width;

height;

top;

left;

margin;

complex filter chains.

Honor:

prefers-reduced-motion

36. Trading Motion Rule

Trading actions must never wait for animation.

Forbidden:

animated delay before order confirmation;

slow panel reveal after Buy/Sell;

flashing P&L;

long status morphs;

parallax terminal background.

Trading feedback must be immediate.

37. Primary Button

Style:

sharp
high contrast
minimal

Light mode:

off-black fill
white text

Dark mode:

light fill
dark text

Rules:

0–2px radius;

font weight 600;

no outer glow;

hover: subtle tone change;

optional tiny lift;

active: translateY(1px) or equivalent tactile press.

38. Secondary Button

Use:

transparent background
1–1.5px border
primary text

Hover:

subtle background fill

No unnecessary gradient.

39. Ghost Button

Best for:

secondary table actions;

icon actions;

filters;

close/cancel.

Use clear hover/focus state.

Do not use ghost style for destructive critical actions.

40. Danger Button

Use semantic red only for genuine destructive actions.

Examples:

revoke all sessions;

reject payout with forfeiture;

emergency close all;

destructive admin action.

Critical actions require confirmation and may require re-authentication.

41. Inputs

Required structure:

Label
Input
Helper/Error

Rules:

label above field;

1px border;

no floating labels;

2px focus ring with offset;

clear disabled state;

clear error text;

preserve numerical precision.

42. Financial Inputs

For:

lot size;

payout amount;

balance adjustment;

challenge price;

percentage;

commission.

Requirements:

explicit units;

no hidden rounding;

server validation;

decimal-safe serialization.

43. Cards

Cards are not the default layout primitive.

Use them only when content is conceptually grouped.

Style:

sharp
bordered
minimal shadow
clear heading

Avoid:

oversized rounded containers;

every metric inside a separate card;

card-inside-card nesting.

44. Metric Blocks

Prefer Swiss metric blocks using:

label
large value
context
thin rule
optional sparkline

A metric block can exist directly inside the page grid without a floating card.

This is preferred for:

balance;

equity;

daily loss;

max loss;

target;

payout metrics.

45. Navigation

Navigation should use:

strong alignment;

restrained typography;

clear active indicator;

no decorative blobs.

Active state may use:

underline;

left rule;

bold text;

high-contrast block.

Avoid oversized pill navigation everywhere.

46. Landing Navbar

Recommended:

logo left
primary navigation aligned to grid
login secondary
CTA primary

Sticky navigation is allowed.

Use a solid or lightly translucent surface.

Avoid strong glass blur unless readability is proven.

47. Application Sidebar

Trader/admin/support navigation:

narrow;

highly structured;

text + Lucide icon;

active state clearly indicated;

no unnecessary gradients;

expandable only where information architecture requires it.

48. Iconography

Use one icon system.

Recommended:

Lucide

Alternative:

Heroicons

Do not mix icon families casually.

No emojis in product UI.

Ambiguous icon-only actions need tooltip/accessible label.

49. Skeletons

Use content-shaped skeletons.

Rules:

match component dimensions;

subtle shimmer;

no circular spinner for page skeleton;

avoid excessive animated gradient.

50. Empty States

Composition:

simple icon
clear title
short explanation
one useful action

Example:

No payout available yet.
Realized profit must exceed your funded baseline.

No generic lorem ipsum.

51. Tables

Tables are a core component for trading/admin/support.

Required:

sticky headers where useful;

right-aligned numeric columns;

tabular numerals;

sorting;

filtering;

hover state;

keyboard accessibility;

virtualization when needed.

52. Table Geometry

Recommended row height:

32–40px desktop operational UI
44px+ touch-oriented mobile

Headers should remain compact.

Use vertical lines sparingly.

Horizontal rules and alignment should carry most of the structure.

53. Status Presentation

Examples:

ACTIVE
PENDING REVIEW
FAILED
PAID
APPROVED
STALE FEED

Use:

text
+
semantic color
+
optional icon

Never communicate state by color alone.

Avoid giant rounded status pills.

Prefer:

rectangular label;

small rule;

compact badge.

54. Trading Terminal

The terminal is the densest surface.

It must still follow Swiss rules:

strict alignment
clear hierarchy
compact typography
thin borders
controlled whitespace

Core regions:

watchlist
chart
order ticket
account metrics
positions
pending orders
history
events

55. Terminal Layout

Desktop should use a deliberate multi-column grid.

Example:

2–3 columns watchlist
6–8 columns chart
3–4 columns order/account panel

Bottom workspace:

positions / pending / history / events

Do not build the terminal as random draggable floating cards unless specifically added later.

56. Terminal Header

Display:

Account selector
Balance
Equity
P&L
Daily Loss
Max Loss
Target
Feed state
Notification bell
Profile

Use aligned metric groups rather than card spam.

57. Watchlist

Rows include:

Symbol
Bid
Ask
Change
Spread where useful

Requirements:

strong numeric alignment;

selected symbol clear;

fast scan;

positive/negative color restrained.

58. Trading Chart

Use:

TradingView Lightweight Charts

Rules:

minimal gridlines;

readable axes;

clear price scale;

no 3D effects;

neutral background;

semantic markers only.

Chart styling must not overpower trade controls.

59. Order Ticket

Market / Limit / Stop selectors should be clear.

Fields:

Side
Lot
Price where applicable
SL
TP
Estimated margin
Estimated risk/profit where available

Buy and Sell must be immediately distinguishable without becoming neon.

60. Positions Table

Important columns:

Symbol
Side
Volume
Entry
Current
SL
TP
P&L
Time
Actions

P&L receives semantic color.

Numeric columns align right.

61. Feed Status

Feed state:

LIVE
STALE
DISCONNECTED
RECOVERING

Use compact label + text.

Do not use pulsing animation continuously.

A small state indicator is acceptable.

62. Trader Dashboard

The dashboard should feel editorial and data-driven.

Prefer asymmetric composition:

large account health area
narrow progress/risk rail
wide equity chart
compact recent trades
payout status block

Avoid equal 3-card KPI rows as the dominant layout.

63. Challenge Progress

Show:

profit target;

daily loss;

max drawdown;

consistency;

days remaining;

phase;

warnings.

Use:

rules;

bars;

numbers;

typographic hierarchy.

Avoid gamified glowing gauges.

64. Risk Gauge

Risk indicators should look analytical.

Preferred:

horizontal measure
reference line
current value
floor/limit
text explanation

Do not use speedometer-style gauges unless a specific use case requires it.

65. Analytics

Analytics screens may be denser.

Use:

strong grid;

large primary chart;

smaller supporting charts;

compact filters;

restrained color.

Chart composition should remain asymmetric.

66. P&L Heatmap

Calendar semantics:

positive → green scale
negative → red scale
zero/no data → neutral

Click/tap reveals day details.

Do not use decorative heatmap colors unrelated to P&L.

67. SUPER_ADMIN Portal

SUPER_ADMIN should feel like a control system, not marketing.

Visual priorities:

speed
urgency
search
queues
data integrity
clear destructive actions

Use dense Swiss grids and strong alignment.

68. Admin Command Center

Recommended composition:

top global search
critical system strip
review queues
financial queues
risk alerts
provider health
recent privileged activity

Avoid oversized hero metrics.

90% of daily operations should remain 1–2 clicks away.

69. Admin Critical Actions

Visual treatment:

separate from normal buttons;

semantic destructive color;

clear reason input;

confirmation step;

re-auth where required.

Emergency actions must not look like ordinary primary CTA.

70. Fraud / Risk Intelligence

Fraud screens should prioritize relationships and evidence.

Use:

compact linked-entity tables;

timeline;

signal list;

risk summary;

decision panel.

Do not turn a correlation into a visually definitive “fraud” verdict without admin review.

71. Support Workspace

Support uses a three-pane layout.

Recommended:

Queue
Conversation
Customer context

Swiss principles:

clean separators;

compact labels;

strong alignment;

minimal decorative panels;

conversation remains readable.

72. Support Density

Support is operational.

Use:

13–16px text
compact ticket metadata
clear ownership state
priority indicators

Customer/account context should remain visible without opening several modal layers.

73. Landing Page Expression

The landing page may use:

larger typography;

more negative space;

editorial imagery;

product UI crops;

oversized numerical statistics;

grid interruptions.

It must not become visually unrelated to the application.

74. Transparency Section

Prefer large typographic data.

Example:

$X,XXX,XXX
TOTAL PAYOUTS

XX,XXX
FUNDED TRADERS

Use real data only.

Do not use fake counters or fabricated activity.

75. Challenge Plans

Pricing may use columns because comparison is structurally appropriate.

Keep:

clear size;

challenge type;

target;

drawdown;

price;

CTA.

Do not overload cards with decorative graphics.

76. Product Preview

Use real or faithfully designed product UI.

Possible composition:

large terminal crop
small floating metadata annotation
editorial text column

Avoid fake browser chrome if it adds nothing.

77. Testimonials

Only real testimonials in production.

Style:

text-led;

minimal portrait if available;

role/context;

no fake star clutter.

If no verified testimonial exists, omit the section or label demo content clearly.

78. CTA Sections

A CTA should use typography and contrast, not excessive visual effects.

Example composition:

8 columns headline
4 columns action

or:

large statement
thin divider
button aligned to grid

79. Footer

Use a structured multi-column grid.

Include:

product links;

legal;

risk disclosure;

support;

social/company if applicable.

Use small typography and strong alignment.

80. Glassmorphism

Glass is not part of the base style.

Allowed only sparingly for:

temporary overlay;

hero visual layer;

selected premium marketing composition.

Do not use glassmorphism for:

every dashboard card;

tables;

order ticket;

admin queues;

support panels.

81. Gradients

Default:

No decorative gradients.

If used at all:

extremely subtle;

tonal;

secondary to content;

never behind financial data if it reduces readability.

82. Images

Use images with clear purpose.

Preferred:

product UI;

abstract geometric photography;

architectural/grid-aligned visual;

trading-related but non-cliché imagery.

Avoid:

random stock traders;

cyberpunk city imagery;

glowing crypto coins;

generic AI hands/charts;

fake luxury imagery.

83. External Images

Do not ship broken external image links.

For demos:

use known local assets;

picsum.photos only for temporary placeholders;

inline SVG where appropriate.

Production should use managed local/object-storage/CDN assets.

84. Accessibility Standard

Target:

WCAG AA minimum
WCAG AAA where practical for core text and critical financial surfaces

The supplied design direction explicitly prefers AAA verification.

Critical trading/admin text should target the higher standard where possible.

85. Focus States

All interactive elements need visible keyboard focus.

Recommended:

2px focus ring
2px offset

Focus style should survive both light and dark themes.

86. Keyboard Support

Required for:

dialogs;

forms;

navigation;

data tables where practical;

order controls;

support workflow;

admin queues.

Keyboard operation must not conflict with browser/system shortcuts unexpectedly.

87. Reduced Motion

Respect:

@media (prefers-reduced-motion: reduce)

Disable or reduce:

entry transitions;

stagger;

parallax;

nonessential hover movement.

Trading feedback remains immediate either way.

88. Screen Readers

Important async events should have appropriate announcements.

Examples:

order accepted/rejected;

payout submitted;

KYC upload complete;

validation error;

modal state.

Do not announce every price tick.

89. Mobile Navigation

Trader mobile primary navigation:

Terminal
Dashboard
Analytics
Trades
More

More:

Accounts
Challenge
Competitions
KYC
Payouts
Certificates
Support
Settings

Maintain the same visual language as desktop.

90. Responsive Trading Terminal

Mobile terminal should prioritize:

symbol
price/chart
buy/sell
order ticket
positions

Secondary data may move into tabs/sheets.

Never create horizontal page overflow just to preserve desktop panels.

91. Component Source

Primary component primitives:

shadcn/ui
Radix

They are implementation foundations, not the visual identity.

Every component should be restyled to this Swiss system.

Do not ship default shadcn aesthetics unchanged.

92. Component Ownership

Shared primitives belong in:

packages/ui

Examples:

Button
Input
Select
Dialog
Sheet
Popover
Tooltip
Tabs
DataTable
StatusLabel
MetricBlock
Money
PnLValue
AccountSelector
FeedStatus
RiskMeasure
ChallengeProgress
PayoutStatus
ConfirmDialog
ReAuthDialog

No business calculations inside the UI package.

93. Numeric Formatting

Centralize formatting.

Rules:

currency precision explicit;

price precision follows symbol digits;

percentages consistent;

signed P&L uses + / -;

no hidden rounding;

API decimal semantics remain unchanged by locale display.

94. Public IDs

IDs may use JetBrains Mono or tabular styling.

Examples:

#000000001
1S000001
2S1P000001-R1
F0000001

Keep IDs highly legible and copyable.

95. Copywriting

Avoid generic AI SaaS language.

Do not use:

Elevate
Seamless
Unleash
Next-Gen
Revolutionize
Empower your journey
Trade smarter, not harder

unless there is a deliberate brand reason.

Prefer specific product language.

Example:

Trade the challenge.
Meet the rules.
Get reviewed.
Move to funded.

96. Content Density

Landing:

Airy
3/10 density

Trader Dashboard:

Moderate
5–6/10

Trading Terminal:

Dense
7–8/10

SUPER_ADMIN:

Dense
7–8/10

Support:

Moderate-dense
6–7/10

One design system can support all of these by changing spacing density, not by changing visual identity.

97. Do's

Do:

use 12–16-column grid;

use asymmetric compositions;

use typography as hierarchy;

use strong alignment;

use real product data;

use large negative space on marketing;

use thin rules/borders;

keep terminal/admin dense;

use semantic colors only for meaning;

support full light/dark mode;

verify WCAG contrast;

use responsive CSS Grid;

keep animation subtle;

use one icon family;

use tabular numerals.

98. Don'ts

Do not:

use emojis in UI;

use pure black as every dark surface;

use oversaturated accents;

build repeated 3-equal-column marketing sections;

use h-screen;

use generic AI copywriting;

use broken image URLs;

use lorem ipsum in demos;

use excessive rounded cards;

use glowing buttons;

use glassmorphism everywhere;

use 3D charts;

use fake transparency numbers;

use fake testimonials;

use animation that delays trading;

encode status by color alone.

99. Design QA Checklist

Before accepting a page:

Grid

Does the page align to the shared grid?

Are asymmetric sections intentional?

Are repeated equal columns truly necessary?

Typography

Is hierarchy obvious before reading?

Are line lengths controlled?

Are numeric values aligned?

Color

Does accent color have meaning?

Is semantic color used correctly?

Does contrast pass?

Spacing

Is marketing spacious?

Is operational UI compact enough?

Are gaps based on the spacing system?

Components

Are controls visibly interactive?

Are destructive actions differentiated?

Are default library aesthetics sufficiently customized?

Motion

Does animation help hierarchy?

Can the user act immediately?

Does reduced motion work?

Responsive

Does the layout collapse cleanly?

Any horizontal overflow?

Are touch targets usable?

100. Acceptance Criteria

This design system is correctly implemented when:

the landing page clearly reads as Minimalism + Swiss Style;

trader/admin/support all visibly belong to the same product;

grid alignment is consistent;

typography drives hierarchy;

black/white/beige/grey/taupe form the brand palette;

dark surfaces use restrained off-black rather than pure black everywhere;

semantic trading colors remain functional and restrained;

application UI avoids generic 3-card SaaS layouts;

trading data is more prominent than decoration;

terminal/admin/support remain operationally dense;

landing remains spacious and editorial;

sharp geometry replaces excessive rounded-card styling;

motion is subtle and performance-safe;

light and dark themes are complete;

WCAG contrast is verified;

numeric formatting is consistent;

no fake production trust/transparency content is used.

101. Final Design Rule

When choosing between:

more decoration

and:

better structure

choose structure.

When choosing between:

a trendy component

and:

a clearer hierarchy

choose hierarchy.

When choosing between:

visual spectacle

and:

trading clarity

choose trading clarity.

PropFirm V2 should feel like a precisely designed financial system with an editorial Swiss identity—not a template, not a crypto casino, and not an AI-generated SaaS dashboard.