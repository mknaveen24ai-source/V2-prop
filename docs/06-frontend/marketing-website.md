# Public marketing website

**Status:** standalone React 19.3.0 / React Router 7.18.3 / Vite 7.3.6 / TypeScript static source application, including integrated WEB-002–008 hardening. The founder reported removing website hosting while retaining the domain of the earlier brand; the Prop Venturas domain is `propventuras.com`. Current DNS/Pages/domain operation is externally unverified. DOCS-002 changes documentation only. Backend production status is independent.

## Architecture, routes and local use

[App](../../apps/marketing/src/app.tsx), [page manifest](../../apps/marketing/src/data/site.ts) and route components define ten public routes: `/`, `/about`, `/platform`, `/evaluation`, `/analytics`, `/ai-roadmap`, `/contact`, `/privacy`, `/terms`, `/risk-disclosure`.

```bash
pnpm --filter @propfirm/marketing dev
pnpm --filter @propfirm/marketing build
pnpm --filter @propfirm/marketing preview -- --port 4174
```

Development/preview default to localhost port 4174. [Build script](../../apps/marketing/scripts/build.mjs) creates the Vite client bundle, temporarily builds an SSR renderer for prerendering, emits route HTML plus a genuine 404, generates CSP/security headers, removes the renderer and verifies static output. Final output is `apps/marketing/dist`, not a deployed Node SSR server. [Preview script](../../apps/marketing/scripts/preview.mjs) serves extensionless HTML and real 404 responses locally.

## Public content and design

[Evaluation catalog](../../apps/marketing/src/data/evaluation-catalog.ts) is reviewed display data: six sizes and 12%/2%/4% trailing/35% rules with pre-launch availability. It does not fetch stock, calculate financial results or enable checkout. Legal pages are draft pre-launch website notices; they do not establish finalized paid-trading terms. `/refund` and `/payout-terms` exist as placeholders that promise nothing. The site never fetches policy text at runtime (strict CSP); once the founder publishes a document, `pnpm --filter @propfirm/marketing policies:sync -- --api <origin>` copies the published versions into `src/data/policy-snapshot.json` and the next build renders them in place of the built-in draft ([policy documents](../04-backend/policy-documents.md)).

The app imports public primitives/brand from `@propfirm/ui`, has its own theme storage key `prop-venturas-marketing-theme`, responsive layouts, skip link and reduced-motion CSS. Local [image assets](../../apps/marketing/public/images/) include hero/alpine/stairs/district/water at four widths (20 WebP files), plus the multi-size ICO favicon, Apple touch icon and PNG OpenGraph image. No backend/client secret belongs in this bundle.

Static metadata includes per-page titles/descriptions, canonical URLs and social metadata. [Robots](../../apps/marketing/public/robots.txt) and [sitemap](../../apps/marketing/public/sitemap.xml) use `https://propventuras.com`.

## Contact and early access

Public source contact links use `founder@propventuras.com`, under the founder-selected domain. Mailbox operation and delivery are unverified. Contact/early-access actions open a mailto draft for the visitor to review and send. The website does not submit/store waitlist requests, confirm delivery or guarantee an invitation.

Founder-provided operations context says Cloudflare Email Routing forwards incoming mail to Gmail. This is inbound forwarding, not a standalone outbound business mailbox. Mailbox/DNS configuration and delivery were not independently verified; existing public copy still says delivery is unverified.

## Historical hosting record and current release freeze

| Setting                  | Historical/intended context; externally unverified |
| ------------------------ | -------------------------------------------------- |
| Domain                   | https://propventuras.com (selected, not verified)  |
| Cloudflare Pages project | to be configured; no project name is verified      |
| GitHub repository        | mknaveen24ai-source/V2-prop                        |
| Production branch        | main                                               |
| Repository build root    | Repository root                                    |
| Build command            | `pnpm --filter @propfirm/marketing build`          |
| Output directory         | `apps/marketing/dist`                              |

Package scripts/output are source-verified. The founder's latest report of removing hosting supersedes any assumption that the historical Pages project remains active; retaining a domain does not establish DNS resolution, account ownership or HTTP availability, and the selected `propventuras.com` has no verified hosting, DNS or Pages project. No hosting/DNS was inspected or changed. Pages settings, GitHub installation and preview filters require account-side verification under separately authorized scope.

A merge/push to main may trigger a connected production build, including documentation-only changes, if integration remains configured. A task-branch push may trigger previews. DOCS-002 permits neither publication nor deployment. Future branch pushes require review of actual automation/preview behavior; main merge needs separate founder authorization.

## Validation and sources

[Vite config](../../apps/marketing/vite.config.ts) disables root environment loading, forbids operational packages in output and turns off sourcemaps. [Output verifier](../../apps/marketing/scripts/verify-output.mjs) and [tests](../../apps/marketing/src/test/) check routes, content, local assets, dependency/network boundaries, CSP/404 and interactions.

DOCS-001 did not claim a fresh marketing build/test run or Cloudflare dashboard verification. [Marketing README](../../apps/marketing/README.md) is the local entry point. Related: [deployment overview](../08-infrastructure/deployment-overview.md), [future AI](../11-roadmap/future-ai-roadmap.md).

## Integrated WEB-002-008 hardening

The baseline includes branding/icons/OpenGraph assets, responsive and reduced-motion refinements, keyboard/focus improvements, email-copy fallback with truthful unsent status, per-route metadata updates, generated exact-script CSP hashes and expanded hardening/static tests. The mailto-only pre-launch boundary remains intact. Previous consolidation reports recorded local build/output verification and 66 tests; those are historical results, not a DOCS-002 build/browser pass. Current checks are in the [handoff](../10-reference/docs-002-implementation-report.md); hosted operation, DNS, legal publication and mailbox delivery remain unverified.
