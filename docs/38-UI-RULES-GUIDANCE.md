PropFirm V2 — UI Rules, Open-Source Sources, Automation & Agent Guide

Canonical UI rulebook for PropFirm V2

Last web verification: 2026-08-30

This file defines how AI coding agents and human developers must discover, evaluate, install, adapt, track, validate, and reuse UI components.

<!--
AI-NORMATIVE:
This document is an execution policy, not just reading material.
When a UI task is assigned, follow the workflow automatically where the environment permits.
Do not stop after suggesting libraries. Search, compare, inspect, install the selected component, adapt it, validate it, and report the result.
Never install unknown third-party code blindly.
-->

1. Mission

Build a premium, consistent, production-ready PropFirm UI without recreating every component from scratch.

The system must:

reuse existing PropFirm components first;

use shadcn/ui as the base component model;

search approved open-source repositories and registries;

use MCP/CLI/registry tooling when available;

compare candidates before selection;

inspect licenses and dependencies;

preview third-party changes before writing them;

install only the minimum required source;

normalize all imported UI to one PropFirm design system;

validate TypeScript, lint, build, accessibility, responsiveness, dark mode, light mode, and performance;

track exactly where every external component came from;

promote approved components into the internal PropFirm library.

The core workflow is:

SEARCH
  ↓
COMPARE
  ↓
VERIFY SOURCE + LICENSE
  ↓
PREVIEW / DRY RUN
  ↓
INSTALL MINIMUM
  ↓
NORMALIZE TO PROPFIRM
  ↓
VALIDATE
  ↓
RECORD SOURCE
  ↓
REUSE

2. Required Frontend Stack

Preferred stack:

Next.js
React
TypeScript
Tailwind CSS
shadcn/ui
Lucide React
Motion

Expected qualities:

Type-safe
Responsive
Accessible
Dark + Light theme capable
Fast
Minimal unnecessary dependencies
Open-code friendly
Easy for AI agents to inspect

3. Standard Folder Structure

/
├── app/
│   ├── globals.css
│   ├── layout.tsx
│   └── ...
│
├── components/
│   ├── ui/
│   ├── layout/
│   ├── marketing/
│   ├── dashboard/
│   ├── admin/
│   ├── trading/
│   ├── challenge/
│   ├── payout/
│   ├── affiliate/
│   └── auth/
│
├── hooks/
├── lib/
│   ├── utils.ts
│   ├── design-tokens.ts
│   └── ...
│
├── docs/
│   ├── UI_RULES_AND_AUTOMATION_GUIDE.md
│   └── UI_COMPONENT_CATALOG.md
│
├── AGENTS.md
├── components.json
├── package.json
└── tsconfig.json

If the repo uses src/, mirror the same structure under src/.

4. /components/ui Rule

Reusable primitives belong in:

/components/ui

or:

/src/components/ui

Why:

standard shadcn convention;

predictable imports;

easier registry installation;

easier local reuse;

easier AI search;

prevents duplicate primitives;

separates generic UI from domain business components.

Typical imports:

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

<!-- AI-RULE:
Before creating any generic primitive, search components/ui recursively.
-->

5. Domain Component Rule

Generic:

components/ui/

Business/domain specific:

components/trading/
components/challenge/
components/payout/
components/admin/
components/dashboard/
components/marketing/

Example:

components/ui/
├── button.tsx
├── badge.tsx
├── card.tsx
├── dialog.tsx
├── metric-card.tsx
├── status-pill.tsx
└── animated-number.tsx

components/trading/
├── pnl-card.tsx
├── account-metrics.tsx
└── position-row.tsx

components/challenge/
├── challenge-card.tsx
├── phase-progress.tsx
└── rule-progress.tsx

6. Automatic Project Bootstrap

<!--
AI-AUTOMATION:
Run these checks before external UI installation.
Do not overwrite existing project configuration blindly.
Prefer npx/pnpm dlx over global installs.
-->

6.1 Detect package manager

Use lockfiles:

pnpm-lock.yaml       → pnpm
bun.lock / bun.lockb → bun
yarn.lock            → yarn
package-lock.json    → npm
none                 → npm unless repo docs say otherwise

6.2 Detect stack

Check:

package.json
tsconfig.json
components.json
app/globals.css
src/app/globals.css
tailwind config if present

Confirm:

React exists;

TypeScript exists;

Tailwind exists;

shadcn is initialized;

aliases resolve correctly.

6.3 If shadcn is missing

Preferred existing-project command:

npx shadcn@latest init

The shadcn CLI initializes configuration, dependencies, the cn utility, and CSS variables.

Do not overwrite an existing custom theme without reviewing the diff.

6.4 If cn() is missing

Expected utility:

import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

Install only if absent:

npm install clsx tailwind-merge

6.5 Common approved packages

Install only when needed:

npm install lucide-react motion class-variance-authority

Do not install duplicates of functionality already present.

7. Prompt Is Not Tool Access

A prompt saying:

Search Magic UI.
Search GitHub.
Search 21st.dev.

does not automatically provide those capabilities.

The environment needs one or more of:

Web access
GitHub access
shadcn CLI
Registry access
MCP server
Agent Skill
Library-specific CLI

Architecture:

AGENTS.md / this guide = rules
MCP / CLI / Web / GitHub = tools
Registry / GitHub repos = sources
AI agent = evaluator + installer + integrator

8. Automatic Component Discovery Order

The agent must search in this order:

1. Existing PropFirm repository
2. Existing internal PropFirm component catalog
3. shadcn/ui
4. shadcn Registry Directory
5. ReUI
6. 21st.dev
7. Magic UI
8. Motion Primitives
9. Animate UI
10. Kokonut UI
11. React Bits
12. Cult UI
13. Origin UI
14. Tremor
15. HyperUI
16. Other approved sources below
17. Custom build only when no suitable candidate exists

<!--
AI-RULE:
Do not search all sources if an excellent internal component already satisfies the requirement.
Stop external discovery when a high-confidence candidate clearly wins.
-->

9. Open-Source UI Source Directory

The following sources were web-verified on 2026-08-30.

License categories

GREEN  = permissive/open-source, generally safe for normal app use after code review
AMBER  = open/free but with extra license terms or restrictions; inspect before use
MIXED  = free + paid ecosystem; only use assets/components covered by the available license

9.1 Canonical repositories

#

Source

Best For

GitHub

Official Site

License / Status

Preferred Integration

1

shadcn/ui

Base primitives, forms, app UI, registry system

https://github.com/shadcn-ui/ui

https://ui.shadcn.com

MIT — GREEN

shadcn add

2

Magic UI

Animated marketing UI, bento, text, backgrounds, effects

https://github.com/magicuidesign/magicui

https://magicui.design

MIT — GREEN

shadcn registry / MCP

3

React Bits

Animated text, backgrounds, interactive effects

https://github.com/DavidHDev/react-bits

https://reactbits.dev

MIT + Commons Clause — AMBER

shadcn registry / copy source

4

Motion Primitives

Clean premium micro-interactions

https://github.com/ibelick/motion-primitives

https://motion-primitives.com

MIT — GREEN

copy/open-code workflow

5

Kokonut UI

Modern cards, widgets, interaction patterns

https://github.com/kokonut-labs/kokonutui

https://kokonutui.com

MIT — GREEN

registry/copy workflow

6

Cult UI

Creative shadcn-compatible components

https://github.com/nolly-studio/cult-ui

https://cult-ui.com

MIT — GREEN

shadcn/copy workflow

7

Animate UI

Animated primitives, components, Lucide animations

https://github.com/imskyleen/animate-ui

https://animate-ui.com

MIT — GREEN

shadcn registry

8

ReUI

Large shadcn catalog, data grid, filters, Gantt, Kanban, dashboard UI

https://github.com/keenthemes/reui

https://reui.io

MIT — GREEN

registry + MCP + Agent Skill

9

Origin UI

Polished application UI, copy-and-paste shadcn-style components

https://github.com/shadcn/originui

https://originui.com

MIT — GREEN

shadcn URL / copy

10

HyperUI

Lightweight Tailwind marketing/app blocks

https://github.com/markmead/hyperui

https://hyperui.dev

MIT — GREEN

copy source; no package needed

11

Tremor

Dashboards, data visualization, chart UI

https://github.com/tremorlabs/tremor

https://tremor.so

Apache-2.0 — GREEN

copy/install according to docs

12

Radix Primitives

Accessible headless interaction primitives

https://github.com/radix-ui/primitives

https://www.radix-ui.com/primitives

MIT — GREEN

npm package / base primitive

13

Flowbite React

Broad React + Tailwind application components

https://github.com/themesberg/flowbite-react

https://flowbite-react.com

MIT — GREEN

CLI/npm

14

Mantine UI

Responsive application compositions and patterns

https://github.com/mantinedev/ui.mantine.dev

https://ui.mantine.dev

MIT — GREEN

reference/copy if Mantine fits stack

15

Float UI

Marketing sections + application UI for React/Tailwind

https://github.com/MarsX-dev/floatui

https://floatui.com

Free/open-source; verify repo LICENSE at install time

copy/source workflow

9.2 Additional useful sources

Source

Purpose

Link

Important Note

shadcn Registry Directory

Search hundreds of built-in community registries

https://ui.shadcn.com/docs/directory

Third-party registries must still be reviewed

21st.dev

Large component marketplace / discovery layer

https://21st.dev

Marketplace includes different authors/licensing; inspect each selected item

21st Registry CLI

Team/private shadcn-compatible registry + Agent Skill

https://github.com/21st-dev/registry

CLI itself MIT

Aceternity UI

High-impact animated landing components

https://ui.aceternity.com/components

Free components + paid products; verify selected item's license

Preline UI

Tailwind UI ecosystem

https://github.com/htmlstreamofficial/preline

MIT + Preline Fair Use terms; inspect before use

Flowbite core

Tailwind component ecosystem

https://github.com/themesberg/flowbite

Released code MIT; Pro is separate

10. Source Selection by Page Type

Landing Page

Preferred:

Magic UI
Motion Primitives
React Bits
Aceternity free components
Cult UI
Origin UI
HyperUI
shadcn/custom

User Dashboard

Preferred:

shadcn
ReUI
Motion Primitives
Kokonut UI
Origin UI
Tremor
custom domain components

Admin Dashboard

Preferred:

shadcn
ReUI
Tremor
Origin UI
Motion Primitives selectively
custom data components

Trading Terminal

Preferred:

custom components
shadcn primitives
Radix primitives
Tremor/charting patterns where suitable
very light Motion

Avoid heavy marketing effects in trading.

11. Component-Type Routing

When the task asks for a component, route search intelligently.

Cards / Statistics

Search:

ReUI
21st.dev
Origin UI
Kokonut UI
Tremor
shadcn
Magic UI for animated metrics

Buttons / Inputs / Forms

Search:

existing internal UI
shadcn
Radix
ReUI
Origin UI
Flowbite React

Tables / Data Grid / Filters

Search:

ReUI
Tremor
shadcn
Flowbite React

Scroll Effects / Animated Hero

Search:

Magic UI
React Bits
Motion Primitives
Animate UI
Aceternity
Cult UI

Navigation / Sidebar

Search:

shadcn
ReUI
Origin UI
Flowbite React
HyperUI

Charts / Analytics

Search:

Tremor
ReUI
existing chart stack
custom

Dialog / Popover / Dropdown

Search:

existing shadcn
Radix
Motion Primitives when animated behavior is desired
Animate UI

12. Automatic Candidate Scoring

Every external candidate should be scored out of 100.

Criterion

Weight

PropFirm visual fit

20

Stack compatibility

15

Code quality / maintainability

10

Accessibility

10

Responsive quality

10

Performance

10

License simplicity

10

Dependency cost

5

Dark/light support

5

Installation/documentation quality

5

Formula:

TOTAL =
Visual Fit
+ Stack Fit
+ Code Quality
+ Accessibility
+ Responsive
+ Performance
+ License
+ Dependency Cost
+ Theme Support
+ Install Quality

Decision:

85–100 → Preferred
75–84  → Acceptable with review
65–74  → Only use if uniquely useful
<65    → Reject and continue search

<!--
AI-RULE:
Never select a component purely because it has more GitHub stars or a flashy preview.
-->

13. Automatic Repository Health Check

For a GitHub source, inspect at task time:

LICENSE exists?
README/documentation exists?
Recent maintenance activity?
Open security concerns?
TypeScript support?
Tailwind version?
React/Next compatibility?
Shadcn registry support?
Large dependency count?
Known beta/pre-release warning?
Copy-owned or black-box dependency?

Optional health score:

License clarity          20
Recent maintenance       15
Docs quality             15
Stack compatibility      20
Dependency cleanliness   10
Accessibility posture    10
Install/reuse model      10
TOTAL                   100

A stale repository can still contain useful source, but requires more review.

14. License Automation Rules

GREEN

MIT / Apache-2.0 style sources:

normal component use is generally acceptable;

preserve required license notices when applicable;

still inspect copied code and dependencies.

AMBER

Examples:

React Bits — MIT + Commons Clause
Preline — MIT + Fair Use terms
Origin UI experiments — separate usage terms may apply to specific repos

Agent must:

open the current license/terms;

confirm ordinary end-product use is permitted;

avoid redistribution/resale if restricted;

record the license in UI_COMPONENT_CATALOG.md.

MIXED / Premium ecosystems

Examples:

21st.dev marketplace
Aceternity UI
Preline Pro
ReUI premium content

Rules:

free/open-source items may be used according to their license;

do not bypass paid access;

do not copy premium code unless the user/project has valid access;

do not assume a site's free component license applies to its premium templates.

15. Mandatory Source Comment

When a meaningful external component is copied/adapted, add a source comment near the top when appropriate.

Example:

/**
 * Upstream source: Magic UI
 * Source URL: https://github.com/magicuidesign/magicui
 * Component: marquee
 * License: MIT
 * Imported: YYYY-MM-DD
 * Adapted for: PropFirm V2
 * Notes: colors, radius, motion timing and copy customized.
 */

For a heavily rewritten tiny primitive, source tracking may live only in the catalog.

<!--
AI-RULE:
Do not remove required copyright/license notices from third-party source files.
-->

16. UI Component Source Ledger

Create/maintain:

docs/UI_COMPONENT_CATALOG.md

For each externally sourced component record:

| Internal Component | Upstream Source | Upstream Item | License | Imported | Dependencies | Adapted? | Notes |
|---|---|---|---|---|---|---|---|
| MetricCard | ReUI | stats-card-x | MIT | 2026-08-30 | lucide-react | Yes | PropFirm tokens applied |

The agent must update this file automatically after integrating an external source.

This is our accounting / traceability system.

17. shadcn CLI — Automatic Safe Install Workflow

Official shadcn CLI supports:

search
view
add
--dry-run
--diff
--view

Required sequence

Step 1 — Search

For a known registry:

npx shadcn@latest search @registry --query "metric card"

For a GitHub registry:

npx shadcn@latest search owner/repo --query "metric"

Step 2 — Inspect

npx shadcn@latest view @registry/item

or:

npx shadcn@latest view owner/repo/item

Step 3 — Dry run

npx shadcn@latest add @registry/item --dry-run

Step 4 — Inspect changes

Use:

npx shadcn@latest add @registry/item --diff

or:

npx shadcn@latest add @registry/item --view

Step 5 — Install

npx shadcn@latest add @registry/item

Step 6 — Review git diff

git diff

Step 7 — Normalize

Adapt component to PropFirm tokens.

Step 8 — Validate

Run existing project checks.

<!--
AI-AUTOMATION:
For third-party registry items, do not skip dry-run/inspection unless the item is already approved and pinned in the internal catalog.
-->

18. GitHub Registry Support

Modern shadcn supports a GitHub repository as a source registry when the repository has a valid root:

registry.json

Install format:

npx shadcn@latest add owner/repo/item

Useful commands:

npx shadcn@latest list owner/repo
npx shadcn@latest search owner/repo --query "card"
npx shadcn@latest view owner/repo/item
npx shadcn@latest add owner/repo/item --dry-run

For reproducible installs, prefer a release tag or commit SHA when appropriate.

Example pattern:

npx shadcn@latest add owner/repo/item#v1.0.0

Do not assume every public GitHub repository is a shadcn registry.

Fallback:

inspect repo
→ locate component source
→ inspect license
→ copy minimum required files
→ install explicit dependencies
→ adapt
→ validate

19. Magic UI Automatic Integration

Repository:

https://github.com/magicuidesign/magicui

MCP:

https://github.com/magicuidesign/mcp

Registry component pattern:

npx shadcn@latest add @magicui/<component-slug>

Example:

npx shadcn@latest add @magicui/marquee

Useful categories:

bento-grid
marquee
blur-fade
text-animate
animated-grid-pattern
retro-grid
globe
border-beam
number ticker

Optional MCP setup

Official installer pattern:

npx @magicuidesign/cli@latest install <client>

Known supported clients from official MCP docs include:

cursor
windsurf
claude
cline
roo-cline

Manual MCP configuration pattern:

{
  "mcpServers": {
    "magicuidesign-mcp": {
      "command": "npx",
      "args": ["-y", "@magicuidesign/mcp@latest"]
    }
  }
}

<!--
AI-RULE:
Do not pretend MCP is installed. Detect configuration first.
If available, use MCP search/get tools.
If unavailable, use shadcn registry/web/GitHub.
-->

20. ReUI Automatic Integration

Sources:

https://reui.io
https://github.com/keenthemes/reui

ReUI is especially useful for:

data grid
filters
event calendar
Gantt
Kanban
file upload
sortable
timeline
stepper
dashboard layouts

Preferred automated workflow:

search registry
→ get real component API
→ get working example
→ use returned shadcn install command
→ replace demo data with real PropFirm data
→ validate usage

ReUI also provides MCP + Agent Skills.

If available, use them instead of inventing APIs from memory.

21. 21st.dev Automatic Discovery

Sources:

https://21st.dev
https://github.com/21st-dev/registry

Use 21st.dev primarily as:

visual discovery
component marketplace
team component registry
agent-assisted search

The open-source registry CLI supports an Agent Skill.

One-time skill installer:

npx @21st-dev/registry install-skill --global

Authentication for team registries:

npx @21st-dev/registry login

Search team registry:

npx @21st-dev/registry search "premium statistics card"

Install team component:

npx @21st-dev/registry add @team/component

<!--
AI-SECURITY:
Never commit 21st API credentials.
Do not run login automatically if credentials are not already configured.
-->

22. React Bits Integration

Source:

https://github.com/DavidHDev/react-bits
https://reactbits.dev

Useful categories:

text animation
background
cursor effect
spotlight
gradient
interactive card
scroll effect
particles

React Bits supports TypeScript + Tailwind variants.

Example official-style shadcn install pattern:

npx shadcn@latest add @react-bits/BlurText-TS-TW

Always choose:

TS + Tailwind

when compatible with PropFirm.

License is MIT + Commons Clause according to its repository; record that in the catalog.

23. Animate UI Integration

Sources:

https://animate-ui.com
https://github.com/imskyleen/animate-ui

It uses the shadcn installation model.

Example:

npx shadcn@latest add @animate-ui/primitives-texts-sliding-number

Best for:

animated primitives
animated standard controls
motion-powered text
animated Lucide icons

Use for tasteful application animation, not constant ambient motion.

24. HyperUI Integration

Sources:

https://hyperui.dev
https://github.com/markmead/hyperui

HyperUI explicitly follows:

find component
→ copy code
→ paste into Tailwind project

No package is required for the component catalog itself.

Before use:

convert HTML/JSX as needed;

adapt React semantics;

normalize tokens;

replace icons/assets;

validate accessibility.

25. Origin UI Integration

Sources:

https://originui.com
https://github.com/shadcn/originui

It follows shadcn conventions and supports Tailwind v4 for new components.

Use for:

application UI
forms
inputs
cards
date/time controls
navigation
polished small primitives

Do not overwrite existing PropFirm primitives wholesale simply because Origin recommends its variants.

Integrate item-by-item.

26. Tremor Integration

Source:

https://github.com/tremorlabs/tremor

Best for:

analytics
charts
dashboard data
KPI UI
data visualization patterns

License:

Apache-2.0

Use when it improves analytics UX without replacing the whole design system.

27. Radix Primitives Integration

Sources:

https://github.com/radix-ui/primitives
https://www.radix-ui.com/primitives

Use for low-level accessible behavior:

dialog
dropdown
popover
slider
scroll area
checkbox
select
tooltip

Normally prefer existing shadcn wrappers first.

Go directly to Radix when:

custom behavior is required;

existing shadcn wrapper is insufficient;

building a new internal primitive.

28. Sources That Must Not Automatically Replace shadcn

The following can be useful but may introduce a competing design/component system:

Mantine
Flowbite React
Preline
daisyUI

Rule:

use as inspiration or isolated integration

unless the project explicitly decides to adopt the library.

Do not mix multiple full component frameworks into the core app without architecture review.

29. Automatic Installation Permission Policy

For a UI task, the agent may automatically execute non-destructive setup/install commands when:

the package/repository is approved by this guide;

the source/license is verified;

the command does not expose secrets;

installation is required for the selected component;

a dry-run/diff is used where supported;

the final diff is reviewed.

Examples allowed:

npx shadcn@latest ...
npm install <approved-dependency>
pnpm add <approved-dependency>
bun add <approved-dependency>

Do not automatically:

delete existing components
overwrite large design-system files
remove dependencies
change framework
change Tailwind major version
replace routing
modify auth/business logic
login to third-party accounts
commit secrets
install unknown global executables

30. Automatic UI Task Algorithm

INPUT: user asks for UI/component/page

Phase A — Understand

Extract:

component type
page/location
data
states
responsive expectations
animation needs
business constraints

Phase B — Local search

Search:

components/ui
relevant domain folder
UI_COMPONENT_CATALOG.md

If a strong approved component exists:

reuse it

Phase C — External discovery

Choose 2–5 relevant sources from the routing table.

Search real catalogs/repositories using available tools.

Phase D — Candidate shortlist

Maximum:

3 candidates

Phase E — Score

Use the 100-point rubric.

Phase F — Verify

Inspect:

source URL
license
dependencies
framework support
Tailwind compatibility
client/server requirements
accessibility

Phase G — Preview install

If registry-based:

view
dry-run
diff

Phase H — Install

Install only the selected component and minimum dependencies.

Phase I — Normalize

Apply PropFirm design system.

Phase J — Validate

Run project checks.

Phase K — Record

Update:

docs/UI_COMPONENT_CATALOG.md

Phase L — Report

Return:

source chosen
reason
files added
files modified
dependencies added
license
validation results

31. Design-System Normalization

Every external component must be normalized.

Required:

colors
font
font weight
font sizes
spacing
radius
border
shadow
icons
hover
focus
animation
dark mode
light mode
responsive layout
content/copy

External library branding/styles must not remain visible as a separate design language.

32. Design Tokens

Example foundation:

:root {
  --radius-sm: 0.5rem;
  --radius-md: 0.75rem;
  --radius-lg: 1rem;
  --radius-card: 1.25rem;

  --motion-fast: 160ms;
  --motion-normal: 280ms;
  --motion-slow: 500ms;
}

Prefer semantic shadcn tokens:

background
foreground
card
card-foreground
primary
primary-foreground
secondary
secondary-foreground
muted
muted-foreground
accent
accent-foreground
destructive
border
input
ring

33. Motion Rules

Suggested durations:

Micro interaction       120–180ms
Normal UI               200–300ms
Panel/dialog             250–400ms
Marketing section       400–700ms
Large hero animation    up to ~900ms when justified

Avoid constant ambient animation in dashboards/trading.

Respect:

@media (prefers-reduced-motion: reduce) {
  /* reduce non-essential motion */
}

34. Landing Page Rules

Allowed richer visual sources:

Magic UI
React Bits
Motion Primitives
Animate UI
Aceternity free components
Cult UI

Good:

scroll reveal
blur fade
number ticker
subtle grid
spotlight
marquee
border beam
text reveal
controlled parallax

Bad:

multiple shaders in one viewport
constant cursor effects everywhere
heavy 3D on every section
excessive blur
animation that blocks reading

35. User Dashboard Rules

Priorities:

clarity
quick scanning
status visibility
responsive cards
loading/empty/error states
subtle motion

Preferred:

shadcn
ReUI
Motion Primitives
Kokonut
Origin UI

36. Admin Dashboard Rules

Priorities:

data density
search
filters
tables
bulk actions
auditability
status clarity
review speed

Preferred:

shadcn
ReUI
Tremor
custom data UI
Motion only where useful

37. Trading Terminal Rules

Performance first.

Use:

shadcn
Radix
custom domain components
existing chart stack
very light Motion

Avoid:

particles
shader backgrounds
cursor trails
background video
large glass blur
parallax
long page transitions
constant decorative animation

38. Accessibility Requirements

Every component should support:

keyboard navigation;

visible focus;

semantic HTML;

labels;

sufficient contrast;

non-color-only status indication;

accessible menus/dialogs;

appropriate ARIA;

reduced-motion concerns.

Prefer accessible primitives over hand-rolled behavior.

39. "use client" Rule

Only add "use client" when required by:

state
effects
browser APIs
event handlers
client-only third-party UI

Do not turn whole pages into client components unnecessarily.

40. Data / Presentation Separation

Generic UI must accept typed props.

Example:

type MetricCardProps = {
  label: string;
  value: string;
  delta?: number;
  description?: string;
};

Do not put API fetching inside generic components/ui primitives.

41. Business-Logic Protection

UI work must not silently alter:

API contracts
authorization
database behavior
challenge logic
order/payment status
payout rules
trading rules
affiliate logic

Report unrelated business issues separately.

42. Validation

Use scripts that already exist in package.json.

Typical:

npm run typecheck
npm run lint
npm test
npm run build

If there is no typecheck script, use the project-approved equivalent.

Do not invent scripts.

43. Required Visual Checklist

mobile

tablet

desktop

large desktop

dark mode

light mode

hover

focus

active

disabled

loading

empty

error

no horizontal overflow

no obvious layout shift

reduced motion considered

44. Required Performance Checklist

no unnecessary package

no duplicate icon library

no duplicate animation engine

client boundaries minimized

no constant expensive animation in app UI

no giant background assets

images optimized

dense tables remain responsive

trading interactions remain fast

45. Third-Party Security Checklist

official source identified

license checked

no suspicious remote scripts

no hidden analytics

no unknown network endpoint

no embedded secret

dependencies reviewed

registry dependencies reviewed

code diff inspected

source recorded in catalog

46. Internal Component Catalog Template

Create:

# PropFirm UI Component Catalog

| Component | Category | Source | License | Dependencies | Dark/Light | Responsive | Status |
|---|---|---|---|---|---|---|---|
| Button | Primitive | shadcn | MIT | radix/lucide | Yes | Yes | Approved |

Then external history:

## External Source History

| Internal Component | Upstream URL | Upstream Item | Imported | License | Adaptations |
|---|---|---|---|---|---|
| DashboardMetricCard | https://... | stats-card | YYYY-MM-DD | MIT | tokens, copy, spacing |

47. AGENTS.md Rules

Copy this section into root AGENTS.md.

## UI Discovery and Integration Rules

For any UI/component/page task:

1. Search the existing repository before creating new UI.
2. Search `docs/UI_COMPONENT_CATALOG.md` for approved reusable components.
3. Prefer existing internal components.
4. Use shadcn primitives as the base UI system.
5. When external tools are available, search approved sources from `docs/UI_RULES_AND_AUTOMATION_GUIDE.md`.
6. Do not fabricate component APIs or registry item names.
7. Use real registry/MCP/GitHub metadata.
8. Compare no more than three serious candidates.
9. Score candidates using the documented 100-point rubric.
10. Verify license and dependencies before installation.
11. For shadcn registry installs, run `view`, `--dry-run`, and inspect the diff before writing third-party code.
12. Install only the selected component and required dependencies.
13. Do not install an entire competing UI framework for one component.
14. Adapt external UI to PropFirm tokens, typography, radius, spacing, motion and theme.
15. Use Lucide React for generic product icons unless an existing icon system applies.
16. Preserve all business logic and data contracts.
17. Validate TypeScript, lint, relevant tests and production build.
18. Check mobile/tablet/desktop and dark/light modes.
19. Record external source URL and license in `docs/UI_COMPONENT_CATALOG.md`.
20. Reuse approved internal components on future tasks.

48. Default AI Implementation Prompt

Implement this UI task for PropFirm V2.

Follow docs/UI_RULES_AND_AUTOMATION_GUIDE.md.

Do not immediately create the UI from scratch.

Execute the workflow:

1. Inspect the repository and current design system.
2. Search existing internal components and UI_COMPONENT_CATALOG.md.
3. If no strong internal match exists, search the most relevant approved open-source sources.
4. Use real web/MCP/registry/GitHub data; do not guess component names.
5. Shortlist up to three candidates.
6. Score them using the canonical 100-point rubric.
7. Verify source, license, dependencies and stack compatibility.
8. For shadcn-compatible items:
   - view the item
   - dry-run installation
   - inspect diff
   - install the best candidate
9. For copy-source items:
   - inspect source and license
   - copy only required files
   - install only explicit dependencies
10. Normalize the component to the PropFirm design tokens.
11. Preserve business logic.
12. Validate TypeScript, lint, relevant tests, build, responsive behavior, dark mode, light mode, accessibility and performance.
13. Update docs/UI_COMPONENT_CATALOG.md with upstream source and license.
14. Report source selected, files changed, dependencies and validation results.

Do not stop after recommending a component if the environment allows you to implement it safely.

49. Automatic Reporting Format

After implementation:

UI TASK
SOURCE SELECTED
UPSTREAM URL
UPSTREAM COMPONENT
LICENSE
SELECTION SCORE
WHY SELECTED
FILES ADDED
FILES MODIFIED
DEPENDENCIES ADDED
PROVIDERS/HOOKS
DESIGN NORMALIZATION
RESPONSIVE BEHAVIOR
ACCESSIBILITY
VALIDATION
CATALOG UPDATED
KNOWN LIMITATIONS

50. Definition of Done

A component is production-ready only when:

local reuse was checked first;

external source was real, not hallucinated;

license was checked;

dependencies were reviewed;

install/diff was inspected;

component matches PropFirm tokens;

TypeScript passes;

lint passes;

relevant tests pass;

build passes;

mobile works;

tablet works;

desktop works;

dark mode works;

light mode works;

keyboard behavior works;

focus is visible;

reduced motion considered;

no unnecessary dependency added;

external source recorded;

business logic preserved;

reusable component promoted to internal catalog.

51. Final Rule

The objective is not:

collect hundreds of random UI components

The objective is:

ONE PROP FIRM DESIGN SYSTEM
+
MANY VERIFIED OPEN-SOURCE SOURCES
+
AUTOMATIC SEARCH / REVIEW / INSTALL WORKFLOW
+
ONE APPROVED INTERNAL COMPONENT LIBRARY

Remember:

SEARCH → SCORE → VERIFY → DRY-RUN → INSTALL → NORMALIZE → VALIDATE → RECORD → REUSE

<!--
FINAL AI DIRECTIVE:
External libraries are source material, not visual identities.
Any imported UI that visibly looks like a different product has not been integrated correctly.
-->