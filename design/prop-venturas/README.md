# Prop Venturas platform design prototype

Open the standalone three-portal prototype at
`http://127.0.0.1:4318/#/trader/overview` while the local preview server is running.

To start it again from the repository root:

```bash
python3 -m http.server 4318 --bind 127.0.0.1 --directory design/prop-venturas
```

No installation or application build is required. ES modules need HTTP; opening
`index.html` through `file://` will not work in typical browsers.

Use the top prototype toolbar to switch between Trader, Admin, Support and the
Design studio. Each portal has its own sidebar and deep-linkable destinations.
The Design studio includes the component foundations, full route index, ten
journeys, state gallery and developer handoff. The sun/moon control switches
the entire prototype between dark and light themes.

The current visual authority is the
[official orange design system](OFFICIAL-DESIGN-SYSTEM.md): `#D94A00` accent,
neutral dark/light layers, Space Grotesk headings, Inter interface copy and
IBM Plex Mono financial figures and tables. Official font assets are bundled
locally with their licenses; the prototype needs no runtime external font
requests. Orange emphasizes actions, selected highlights, charts and brand;
teal profit/success and rose loss/error remain semantically distinct.

All records and financial values are **SAMPLE DATA**. State is held in memory
and resets when the page reloads. Role switching is a design-review tool, not
an authorization mechanism. The prototype does not connect to any API, payment
provider, trading service, database or production account. Do not enter real
credentials, identity documents or wallet details.

The package preserves the [complete original brief](SOURCE-BRIEF.md) verbatim.
The official design system supersedes that brief's earlier brand styling while
preserving its functional scope. Start
with [sitemaps](SITEMAPS.md), the [Figma handoff](FIGMA-HANDOFF.md) and the
[verification report](VERIFICATION.md). Portal-specific handoff notes document
source-backed capabilities and remaining integration boundaries.

The deliverable is a browser prototype with a Figma reconstruction package.
It is not a native editable Figma file. Existing React/Vite applications,
financial controls, trading logic, database history and unrelated working-tree
changes are preserved. Nothing was committed, pushed or deployed.

For the downloaded archive, extract it, open a terminal in `prop-venturas`,
and run `npm run preview` (no installation needed). Open `SCREENS.html` to
browse the exported presentation captures.
