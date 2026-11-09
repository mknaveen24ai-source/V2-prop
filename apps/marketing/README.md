# Prop Venturas public marketing website

**Status:** static React 19.3.0 / React Router 7.18.3 / Vite 7.3.6 / TypeScript source at DOCS-002 base `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`. The local source is branded Prop Venturas and configured for `propventuras.com`. Domain ownership, DNS and mailbox operation have not been verified. Marketing source is separate from trading backend availability. DOCS-002 freezes publication/settings and changes documentation only.

## Local run and output

From a checkout with existing workspace dependencies:

```bash
pnpm --filter @propfirm/marketing dev
pnpm --filter @propfirm/marketing build
pnpm --filter @propfirm/marketing preview -- --port 4174
```

Dev and static preview use localhost 4174. Build typechecks, emits a Vite client bundle, prerenders public route HTML and a real 404, generates security headers and verifies output. The temporary SSR renderer is removed; final `apps/marketing/dist` is static files, with no runtime Node backend.

Actual routes: `/`, `/about`, `/platform`, `/evaluation`, `/analytics`, `/ai-roadmap`, `/contact`, `/privacy`, `/terms`, `/risk-disclosure`. [site.ts](src/data/site.ts) owns public metadata/routes/contact; [app.tsx](src/app.tsx) owns rendering. Legal pages are draft pre-launch notices.

## Content and boundary

[evaluation-catalog.ts](src/data/evaluation-catalog.ts) is public display data, not live stock/checkout/financial authority. It describes two plans: One-Step (one phase, 12% target) and Two-Step (two phases, 6% and 6%), five virtual sizes each ($10,000 to $200,000), shared 2% daily / 4% trailing / 35% consistency rules and 168-hour weekly subscriptions. The ten weekly prices are not typed in the source: [weekly-catalog.mjs](scripts/weekly-catalog.mjs) reads the approved price table in [rolling-prices.ts](../../packages/shared/src/challenge-products/rolling-prices.ts) and generates [weekly-products.json](src/data/weekly-products.json) (`node scripts/weekly-catalog.mjs` verifies, `--write` regenerates; `build` runs the verifier). The source tests read `rolling-prices.ts` and the generated JSON only; they no longer read `docs/`. The pages are labelled pre-launch and not publicly available, and the published Terms govern any purchase. Current policy: [rolling model policy](../../docs/01-product/rolling-model-policy.md); rule details: [evaluation rules](../../docs/01-product/evaluation-rules.md).

The app uses shared public UI/brand, local responsive WebP assets and separate marketing theme storage. [vite.config.ts](vite.config.ts) disables operational root env loading, forbids backend/trading/AI packages in emitted chunks and emits no sourcemaps. No payment/database/Redis/AI key or operational API/realtime request belongs in client source.

Contact/early-access actions open a mailto draft for `founder@propventuras.com`; the site stores no request and confirms no waitlist place or delivery. Founder-provided Cloudflare Email Routing → Gmail is inbound forwarding, not an outbound business mailbox; live setup/delivery is unverified in DOCS-001.

## Historical hosting record and release hold

Earlier founder-provided context named the domain of the earlier brand, a Cloudflare Pages project, repository `mknaveen24ai-source/V2-prop` and production branch `main`. The latest report says hosting was removed while that domain was retained. The selected Prop Venturas domain is `https://propventuras.com`; its Pages project name is to be configured. These are user-reported external facts; no current Pages/DNS/domain check was performed. Source-supported build command is `pnpm --filter @propfirm/marketing build` from repository root, output `apps/marketing/dist`.

Actual Pages settings, domain/account ownership, GitHub installation and preview filters need account-side verification. Main merges/pushes may trigger production and task pushes may trigger previews if integrations remain configured. Do not publish this documentation branch until review/acceptance and explicit action authorization. The rebrand changes local site source only; no Cloudflare/DNS/Hostinger configuration was changed.

## Checks and full guide

Existing scripts include `typecheck`, `test`, `lint`, [build](scripts/build.mjs), [static verification](scripts/verify-output.mjs) and [preview](scripts/preview.mjs). The [tests](src/test/) cover static contracts, theme migration and UI behavior. DOCS-002 results and NOT RUN checks appear in [the implementation report](../../docs/10-reference/docs-002-implementation-report.md).

See [the full marketing guide](../../docs/06-frontend/marketing-website.md) for assets, SEO, legal pages, hosting limits and source links, and [development workflow](../../docs/03-development/development-workflow.md) for future Git/PR/main merge procedures.
