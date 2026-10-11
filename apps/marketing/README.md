# PIPZORA public marketing website

**Status:** static public React/Vite/TypeScript application. This README was rebuilt from inspected main `1ad2f8f7bfa25104e459f427d10aeeee064b5842`. Marketing publication is separate from trading backend availability. DOCS-001 authorizes documentation only and freezes the live website/settings.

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

[evaluation-catalog.ts](src/data/evaluation-catalog.ts) is public display data, not live stock/checkout/financial authority. The retained [product compatibility record](../../docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md) is read by an unchanged source test; current details live in [evaluation rules](../../docs/01-product/evaluation-rules.md).

The app uses shared public UI/brand, local responsive WebP assets and separate marketing theme storage. [vite.config.ts](vite.config.ts) disables operational root env loading, forbids backend/trading/AI packages in emitted chunks and emits no sourcemaps. No payment/database/Redis/AI key or operational API/realtime request belongs in client source.

Contact/early-access actions open a mailto draft for `founder@pipzora.online`; the site stores no request and confirms no waitlist place or delivery. Founder-provided Cloudflare Email Routing → Gmail is inbound forwarding, not an outbound business mailbox; live setup/delivery is unverified in DOCS-001.

## Hosting record and release hold

Founder-provided context: domain `https://pipzora.online`, Pages project `pipzora-marketing`, repository `mknaveen24ai-source/V2-prop`, production branch `main`. Source-supported build command is `pnpm --filter @propfirm/marketing build` from repository root, output `apps/marketing/dist`.

Actual Pages settings, custom-domain/account ownership, GitHub installation and preview filters need account-side verification. Main merges/pushes may trigger production; task pushes may trigger previews. Do not publish this documentation branch until the separately authorized review/release procedure permits it. No Cloudflare/DNS/Hostinger configuration or site source is changed now.

## Checks and full guide

Existing scripts include `typecheck`, `test`, `lint`, [build](scripts/build.mjs), [static verification](scripts/verify-output.mjs) and [preview](scripts/preview.mjs). The unchanged [tests](src/test/) cover static contracts and UI behavior. DOCS-001 results and NOT RUN checks appear in [the implementation report](../../docs/10-reference/docs-001-implementation-report.md).

See [the full marketing guide](../../docs/06-frontend/marketing-website.md) for assets, SEO, legal pages, hosting limits and source links, and [development workflow](../../docs/03-development/development-workflow.md) for future Git/PR/main merge procedures.
