# Standalone prototype contract

This is a local design artifact, outside all existing applications. No API calls,
real credentials, payments, orders, database changes or publication. All records
and metrics are SAMPLE DATA. Preserve the complete SOURCE-BRIEF.md.

## Visual authority

[OFFICIAL-DESIGN-SYSTEM.md](OFFICIAL-DESIGN-SYSTEM.md) defines the current
orange visual system and supersedes earlier green palette and system-font
guidance. Preserve SOURCE-BRIEF.md verbatim; its functional scope remains in
force while its earlier visual branding is overridden.

Dark tokens: background `#090909`, sidebar `#111111`, card `#171717`, elevated
surface `#202020`, primary text `#FFFFFF`, secondary text `#A3A3A3`, border
`#292929`, accent `#D94A00`, hover `#F05A12`.

Light tokens: background `#FAFAFA`, sidebar `#FFFFFF`, card `#F2F2F2`, elevated
surface `#FFFFFF`, primary text `#090909`, secondary text `#666666`, border
`#E5E5E5`, accent `#D94A00`, hover `#B83E00`.

Public CSS names are `--background`, `--sidebar`, `--card`, `--surface`
(elevated), `--foreground`, `--accent`, `--accent-hover`; compatibility aliases
`--bg`, `--text`, `--brand` retain the same semantic mapping. Default accent
buttons use `#090909` text; dark hover keeps it and light hover uses `#FFFFFF`.
Small brand labels use dark `#F05A12` / light `#B83E00`.

Use Space Grotesk 600–700 for headings/brand (hero 700), Inter 400 for body and
500–600 for navigation/buttons, and IBM Plex Mono 400–600 for balances,
financial figures and tables. Official font assets and licenses are local;
runtime external font requests are not part of this artifact. The official
design-system file specifies desktop/mobile type ranges.

Apply 60/30/10 across the whole composition, with orange concentrated in
actions, highlights, charts and branding. It does not mean 30% orange on every
dashboard. Keep teal profit/success and rose loss/error distinct from brand.
This changes presentation only; no backend, financial or publication authority
is added. Figma remains an editable reconstruction handoff, not a native
`.fig` deliverable.

## Module interface

Each portal owns `trader.js`/`trader.css`, `admin.js`/`admin.css`, or
`support.js`/`support.css` only. Export `routes` (array of objects with `id`,
`title`, `group`, `icon`, optional `hidden`), `render(ctx)` returning HTML, and
`action(name, el, event, ctx)` returning true when handled. Root delegates click,
change, and submit to `data-action`. Prevent normal form navigation. No inline
JS or event attributes. Use `data-action="trader-*"` etc. Routes are
`#/trader/overview`, `#/admin/trader/PV-1042`, `#/support/ticket/TK-2048`.
`ctx.page` is the second segment and `ctx.detail` the third.

`ctx` has `state`, `page`, `detail`, `navigate(hash)`, `rerender()`,
`toast(message)`, `modal(title, html, options = {})`, `closeModal()`.
Modal uses native dialog, submit/click delegation and restores focus. Keep
user-entered values escaped. State lives in memory; reload resets the demo.

Import these HTML helpers from `./shared.js`:

- `esc(value)`, `icon(name)`
- `button(label, action, variant = 'secondary', extraAttributes = '')`
- `link(label, hash, variant = 'secondary', extraAttributes = '')`
- `badge(label, tone = 'neutral')` tones positive, negative, warning, info, neutral, brand
- `panel(title, body, actions = '', className = '')`
- `metric(label, value, description = '', tone = '')`
- `table(headers, rows, options = {})` rows are arrays of HTML, options caption/id
- `field(label, name, type = 'text', value = '', extraAttributes = '')`
- `select(label, name, options, selected = '', extraAttributes = '')` options [value,label] pairs or strings
- `alert(title, description = '', tone = 'info')`
- `chart(kind = 'equity', options = {})` kinds equity/bars/distribution/candles; options height/label
- `kv(rows)` array of [label, HTML value]
- `tabs(items, active)` items [label, hash]
- `empty(title, description, actionHTML = '')`
- `pageHead(title, description, actions = '')`

Shared CSS: `.grid-2`, `.grid-3`, `.grid-4`, `.stats-row`, `.stack`,
`.row`, `.row-between`, `.muted`, `.small`, `.mono`, `.positive`, `.negative`,
`.warning`, `.divider`, `.progress` (inner span with width), `.table-tools`,
`.form-grid`, `.field`, `.checkbox`, `.timeline`, `.avatar`, `.chip`, `.panel`.
All widths responsive. Portal-specific CSS must be prefixed `.trader-`,
`.admin-`, `.support-` or scoped under `.portal-trader`/`.portal-admin` etc.

Global `ctx.state` starts with:

```
accountId: 'PV-25018'
accounts: [{id, label, size, balance, equity, pnl, profit, stage, status,
  target, remaining, dailyBuffer, riskBuffer}]
paymentStatus: 'Awaiting payment'
reviewStatus: 'Pending review'
kycStatus: 'Not submitted'
payoutStatus: 'Not requested'
tickets: [{id:'TK-2048', subject, category:'Billing', status:'Open',
  priority:'Normal', assigned:'Unassigned', updated:'23 Oct 2026, 09:42 UTC',
  messages:[{author:'trader', text, time:'09:42 UTC', internal:false}]}]
```

Use `state.trader`, `state.admin`, `state.support` for portal-owned UI state.
Shared ticket conversation must exclude `internal: true` in trader views.
Review/KYC/payout state changes must reflect in the other portal. Demo outcome
selection must be explicitly labelled; a button click never implies a real fill,
settlement or financial authority. Real payment address / QR / passwords absent.

Read relevant source contracts. Document conflicts and missing contracts rather
than silently inventing capabilities. Source scope is inspection only.
