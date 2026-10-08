# PIPZORA public marketing website — LAUNCH-001

An independent React 19 / TypeScript / Vite 7 / React Router / Tailwind v4 application. It reuses the public `@propfirm/ui` components and PIPZORA branding without importing another application. The product is presented as **pre-launch** and simulated trading only.

Implementation base: `e75ff64a63488a6c5dcda77e27db44c66f3f65df`, on `task/launch-001-public-marketing-site` in `/home/prime24/pipzora-marketing-worktree`. The original P2-006 worktree is separate. No commit, push, merge or deployment is part of this implementation.

## Run locally

Run commands from the repository root. The tested tools are **Node 22.23.1** and **pnpm 11.24.0**, consistent with the root `engines` and `packageManager` requirements.

```bash
pnpm install --frozen-lockfile
pnpm --filter @propfirm/marketing dev
```

Development URL: `http://127.0.0.1:4174`. No environment file, API, Engine, Worker, database or Redis is needed. Stop the server with Ctrl+C.

```bash
pnpm --filter @propfirm/marketing typecheck
pnpm --filter @propfirm/marketing lint
pnpm --filter @propfirm/marketing test
pnpm --filter @propfirm/marketing build
pnpm --filter @propfirm/marketing preview
```

The preview command serves **only `apps/marketing/dist`**, at the same local URL, with extension-less HTML routes, the generated security headers and real HTTP 404 responses. It is a local QA utility and is not deployed. Optional port: `pnpm --filter @propfirm/marketing preview --port 4175`.

## Pages and static SEO

The ten public pages are `/`, `/about`, `/platform`, `/evaluation`, `/analytics`, `/ai-roadmap`, `/contact`, `/privacy`, `/terms` and `/risk-disclosure`.

`scripts/build.mjs` uses Vite's client build and a temporary Vite SSR build with React DOM's existing server renderer. It writes a complete page and route-specific title, description, canonical, Open Graph and Twitter metadata into `index.html` and nine extension-less route documents (`about.html`, etc.). It also generates `404.html` with `noindex`. The temporary server renderer is removed before output verification; there is no runtime SSR service and no new prerendering dependency. See [Vite's SSR guide](https://vite.dev/guide/ssr.html).

React hydrates the static content to enable dialogs, mobile navigation, theme controls and client route transitions. Metadata is updated in place after navigation. Routes and readable content work without JavaScript; dynamic controls require it. No-JavaScript footer/contact email links and tier email CTAs remain functional.

Cloudflare Pages serves matching `.html` documents for extension-less URLs. The top-level `404.html` prevents its default catch-all SPA fallback. **There is no `_redirects` catch-all**: real assets retain their paths and missing pages/assets receive 404, rather than homepage HTML with a false 200. See [Cloudflare route and 404 behavior](https://developers.cloudflare.com/pages/configuration/serving-pages/). Host-side behavior remains to be checked on an approved deployment.

The sitemap lists only the ten public pages, at `https://pipzora.online`. `robots.txt` points to it. The same canonical origin is used during local and future preview builds; Cloudflare preview deployments should keep their provider-supplied noindex policy. No Search Console registration or indexing claim is made.

## Public content sources and boundaries

- `src/data/evaluation-catalog.ts` is declarative public display data, verified against `docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md`, `docs/P0-004B-AUTO-QUALIFICATION.md`, migration `0031_one_step_business_model.sql` and migration `0032_one_step_consistency_40.sql` at the implementation base. It does not calculate qualification, drawdown, prices or balances.
- Only current One-Step v2 is advertised: $5,000 / $10,000 / $25,000 / $50,000 / $100,000 / $200,000 virtual balances; 12% target, 2% daily DD, 4% trailing maximum DD with no lock, and inclusive 40% consistency. Historical purchased rules remain separate. No live catalog read or checkout is offered.
- Repository source supports the described terminal, position workflows, trading history and analytical measures. Source presence does not prove deployed availability. Daily rollover, news-data coverage and operational readiness are explicitly pending launch verification.
- Existing architectural photography and favicon are copied into local public assets. The conceptual platform preview is labeled **Illustrative Platform Preview — Under Development**, with no live prices, fictional accounts or invented results.
- The five Claude API proposals are labeled **PLANNED — NOT YET LIVE**. AI does not make real-time execution or risk decisions. No SDK, AI API call, partnership or endorsement is introduced.
- Request Early Access opens a dialog and then a prefilled `mailto:founder@pipzora.online` draft, or links directly to that draft. The visitor reviews and sends it in their email app. There is no submission endpoint, form, fake waitlist, success state, email storage, access guarantee or delivery verification.
- Privacy and Terms are marked drafts requiring founder/legal confirmation before publication. Operator identity, jurisdiction-specific obligations, hosting/email practices, retention and commercial terms remain unconfirmed. Website code does not establish domain ownership or a working mailbox.

## Backend isolation and security

Runtime backend calls: **0**. Build-time secrets: **0**. Application runtime environment variables: **none**.

The marketing manifest depends on `@propfirm/ui`, React, React DOM, React Router and the existing Lucide icon library. It imports no private configuration, database, providers, trading client, chart library, payment integration, authentication or other application. Vite does not load `.env` files from the app or repository. No custom environment variable is used in client source.

The app-local ESLint rules reject private workspace imports and browser network primitives. The Vite output hook rejects operational workspace modules and excluded chart/AI libraries. Build verification checks complete HTML and metadata for all routes, local asset references, the sitemap, 404 output, removal of temporary renderer/source maps/functions, and private endpoint/secret marker patterns. Marker checks suppress matched values and are a scoped safeguard, not a substitute for an independent security review.

The build generates `_headers` with a restrictive CSP: same-origin scripts/assets, a hash for the emitted theme bootstrap, `connect-src 'none'`, no framing and no form submission. Inline styles are allowed for the existing Radix components. Headers also disable camera, microphone and geolocation permissions. The local preview applies these headers; their final enforcement on Cloudflare still needs live verification.

The only application storage is the optional local theme value `pipzora-marketing-theme` (`light` or `dark`). Theme storage is separate from the trader application's key. The app uses no analytics tracker, remote font, external image service or cookies. Hosting logs are a separate provider practice to confirm.

## Cloudflare Pages settings for the approved future deployment

These repository-root install/build/output values are tested locally. **No Cloudflare account or hosted build was accessed.** Use the current Pages build image and pin build tools separately from application runtime variables.

| Setting                           | Value                                     |
| --------------------------------- | ----------------------------------------- |
| Git provider                      | GitHub                                    |
| Repository                        | `mknaveen24ai-source/V2-prop`             |
| Production branch                 | `main`, after approved integration        |
| Framework preset                  | React (Vite), with custom values below    |
| Root directory                    | Repository root; leave blank              |
| Build command                     | `pnpm --filter @propfirm/marketing build` |
| Build output directory            | `apps/marketing/dist`                     |
| Build-tool version setting        | `NODE_VERSION=22.23.1`                    |
| Build-tool version setting        | `PNPM_VERSION=11.24.0`                    |
| Application variables / secrets   | None                                      |
| Runtime backend / Pages Functions | None                                      |

Pages' default pnpm version may not meet this repository's requirement; the version pin is necessary. See [build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/), [build image and tool overrides](https://developers.cloudflare.com/pages/configuration/build-image/) and [monorepo support](https://developers.cloudflare.com/pages/configuration/monorepos/). Do not set the root to `apps/marketing`: an alternative app-root configuration was not verified.

For a manual local reproduction, run the root install and then the exact build command above. Cloudflare must install development dependencies to build TypeScript, Vite and Tailwind. Do not copy the trading app's environment variables into the Pages project.

## Beginner-friendly future launch steps

1. Complete Antigravity post-review and obtain CTO approval for Git integration and deployment. Confirm the draft legal pages, email destination and public claims before publishing.
2. Create or sign in to the Cloudflare account. This implementation does not create or access an account.
3. Open **Workers & Pages**, choose to create a **Pages** project, and select Git integration. Dashboard wording may vary.
4. Authorize GitHub access to the existing `mknaveen24ai-source/V2-prop` repository and select it. Keep account-specific project names for the operator to choose.
5. Enter the repository-root settings above, including Node/pnpm build-tool pins and `main` as the production branch. Disable unintended branch previews if organizational policy requires approval for them.
6. After approval and the marketing commit's integration into `main`, start deployment. This task does not perform that step.
7. Open the generated `pages.dev` address. Inspect build logs and check all ten routes by direct URL and client navigation, assets, theme switching, email links, 404 responses and CSP. Keep preview indexing controls until publication is approved.
8. Confirm ownership and management access for `pipzora.online` with the founder/Hostinger before changing DNS. No ownership or purchase is assumed.
9. Add the domain through **Pages → Custom domains**. Follow Cloudflare's displayed verification and DNS instructions for the confirmed account; the apex setup may require the domain's zone to use Cloudflare nameservers. Do not guess zone IDs, nameservers or CNAME targets.
10. Check DNS resolution, domain verification, certificate issuance and HTTPS on both the intended apex and `www` host. Wait for active status and investigate errors before announcing the site.
11. If `www.pipzora.online` is configured, set an approved permanent redirect to `https://pipzora.online`, preserving path and query, using Cloudflare's documented redirect rule. This app does not add an unconditional account/domain redirect.
12. Verify the live ten routes, legal content, sharing metadata, sitemap/robots, missing pages and assets, mailto actions, responsive layout, browser console and network isolation. A successful local build does not prove live delivery, legal readiness, mailbox operation or product launch readiness.

Further primary documentation: [Pages Git integration](https://developers.cloudflare.com/pages/get-started/git-integration/), [custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/), [www to apex redirect](https://developers.cloudflare.com/pages/how-to/www-redirect/).

## Review checklist and evidence

The Vitest suites cover the ten routes, consistent navigation/footer, desktop/mobile navigation, current catalog and source contract, historical-product exclusion, honest email CTA, no false submission state, no login/checkout destination, planned AI claims, risk/legal links, route metadata, sitemap/local assets, themes/storage failure and runtime fetch/socket isolation. The build performs separate static-output checks.

Browser QA must run against the static build at 1920 × 1080, 1366 × 768 and 390 × 844 in light and dark themes, including deep links, scrolling/images, back/forward, dialog/mobile navigation, keyboard behavior, console and network requests. The local static preview should return 404 for unknown paths and missing assets. Stop temporary preview/browser sessions afterward.

Actual measured bundle sizes, test counts, root gate results, browser evidence and final preservation hashes belong in the implementation handoff. Existing workspace gate failures are reported separately; they are not fixed in this slice. Only `apps/marketing/**` and the new importer in `pnpm-lock.yaml` are authorized changes.
