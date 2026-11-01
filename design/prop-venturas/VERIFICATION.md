# Prototype verification and delivery boundary

Delivery date: 24 October 2026. All evidence concerns an isolated local
sample-data browser prototype in `design/prop-venturas/`.

## Official orange design update — 24 October 2026

This update changes presentation and design handoff only. It applies the exact
requested dark/light backgrounds, sidebar/card/elevation colors, Signal Orange
`#D94A00`, theme-specific hover colors and official typography. The original
functional brief and all sample workflow logic are preserved.

- Added unlayered `brand-system.css` after portal styles, with scoped rules that
  preserve the requested type scale despite existing component-specific styles.
- Bundled Space Grotesk and Inter variable fonts, plus IBM Plex Mono weights
  400/500/600/700. Official Google Fonts files and all three SIL Open Font
  Licenses are included under `assets/fonts/`; provenance records SHA256 hashes.
- Used dark labels on the exact orange default action fill for 4.67:1 contrast.
  Dark hover keeps dark labels; light hover uses white labels. Semantic teal
  profit/success and rose loss/error remain independent of the orange brand.
- `node output/playwright/prop-venturas/orange-design-check.cjs --capture`:
  **804 checks passed**, all 67 routes at 1440/1280/1024/768/390/320px in both
  themes; no document overflow, missing headings, fallback screens, unnamed
  main buttons, page/resource errors or external runtime requests. All three
  font families loaded. Exact palette values were measured in the browser.
- Refreshed **273 screen exports** for the orange design: every portal route
  at desktop/mobile in both themes, plus the five studio pages.
- `node output/playwright/prop-venturas/orange-interactions.cjs`: **6 checks
  passed** covering both themes' action/hover colors, exact account context,
  tier/price selection, skip navigation and mobile drawer/Escape behavior.
- Independent focused orange review: 12 portal/width/theme cases passed; actual
  fonts, theme toggle, semantic financial colors and intentional table scrolling
  were inspected. Desktop balances use 32px, mobile details 26px and compact
  mobile summary balances 22px, within the supplied scale. Welcome headings use
  26px desktop and 22px mobile. Below 360px, metric strips use one column.
- Updated machine-readable tokens, Figma reconstruction guidance, current
  official design specification, source manifest and downloadable package.

Full application/backend verification, a complete accessibility certification,
financial workflow approval and deployment remain outside this visual update.
Historical evidence below is retained with its original limitations. Current
orange evidence is `orange-final-matrix.json` and `orange-interactions.json` in
`output/playwright/prop-venturas/`.

## Scope and provenance

- 67 portal destinations: Trader 27, Admin 33, Support 7; plus five design-studio pages.
- The full original brief is preserved in SOURCE-BRIEF.md.
- Graph provenance returned `STALE OR DIFFERENT GRAPH: head, source_sha256`;
  discovery used actual source rather than stale graph conclusions.
- Initial inspected HEAD was `6e49a8ba89d59d23735a54eb5a9764d2a24bf100`.
  Other workspace work advanced HEAD during this session. This task created only
  the standalone design package and ignored browser artifacts; it performed no
  staging, commit, push, deployment or existing application/backend modification.
- Existing unrelated work, plans, database history and production controls were preserved.

## Executed evidence

- `node --check` passes for app.js, shared.js, trader.js, admin.js and support.js.
- `node design/prop-venturas/build-handoff.mjs` generates the three sitemaps,
  route/frame specification manifest and design-token export: 67 destinations.
- The first integrated Chromium matrix checked all 67 destinations at widths
  1440, 1280, 1024, 768, 390 and 320 in both themes: **804 checks**. No document
  horizontal overflow, missing/duplicate main heading, fallback rendering,
  unnamed main buttons, page errors or external requests were observed.
- That matrix produced **273 presentation captures**: every portal destination
  at desktop/mobile in both themes plus five studio pages. Later review fixes
  changed some details; current source takes precedence over earlier captures.
- The fresh final-source matrix also passed **804 checks**, with no overflow,
  missing headings, fallback screens or page errors. Results are recorded in
  `output/playwright/prop-venturas/final-browser-matrix.json`.
- Focused independent Support checks exercised claim, pending, rejected and
  uncertain outcomes; unknown reconciliation remains blocked; public replies,
  internal notes, resolve/reopen/release and assignment guards were tested.
- Focused Trader privacy checks confirmed other customers' tickets are absent,
  foreign ticket IDs are rejected, and internal notes remain absent from Trader.
- The skip link was corrected and browser-checked to focus main without changing
  portal. Native dialogs, Escape close, native form validation and focus return
  were exercised in focused checks. Mobile Support prioritizes the conversation.
- Palette checks corrected light brand/status text and dark secondary labels;
  these are focused contrast measurements, not a full WCAG certification.

## Review corrections and remaining limits

Review found and prompted corrections for financial fixture consistency, customer
ownership, symbol-aware chart data and price markers, unresolved trading requests,
Admin record isolation, shared payment labels, operation replay blocking and
payload-bound balance approval. Source corrections are saved. Full independent
behavioral re-verification of every late correction and all ten cross-role journeys
is not claimed. Exhaustive accessibility/assistive-technology review, 200% zoom,
production API integration, finance/risk correctness, exact-head CI, independent
Antigravity review and CTO acceptance remain outstanding.

No existing app test suite or build was run: this package has no runtime dependency
on those apps. No database, real payment, actual order or production operation was
performed. Browser rendering and mocked interactions prove only local UI behavior.

The Figma deliverable is reconstruction guidance, tokens and frame specifications.
No native `.fig` file or editable Figma components/frames were created.

## Artifacts

- Source and instructions: this directory, including README.md and FIGMA-HANDOFF.md.
- Browser evidence: `output/playwright/prop-venturas/`.
- Delivery archive: `output/playwright/prop-venturas/prop-venturas-design.zip`.
- MANIFEST.sha256 records the packaged source-file hashes.

The local preview is served on 127.0.0.1:4318. If stopped, restart it with the
README command. Reload resets all in-memory sample state.
