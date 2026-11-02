---
trigger: always_on
description: Preserve Prop Venturas source authority, historical financial truth, task scope, worktree isolation and review/publication boundaries.
---

# Prop Venturas workspace standards

Source, immutable purchased rule versions/snapshots and durable database evidence define implemented behavior. Read [the documentation entry](../../docs/00-START-HERE.md) and the relevant domain skill; report approved-requirement/source conflicts rather than silently changing either.

- Honor the user's exact allowlist and authorization. Strict read-only means no edit, test/service/migration mutation, staging or publication. A skill or rule never grants additional permission.
- Inspect branch/HEAD, remote, index, tracked/untracked status and existing worktrees before work. Preserve all unfinished user work. Honor required worktree isolation; DOCS-002 implementation belongs only in `/home/prime24/prop-venturas-docs-002`, based on the verified clean local main ancestry; no fetch/pull/merge is authorized.
- Never stash, reset, discard, force-clean, overwrite or broadly stage unrelated work. A requested branch/path that already exists requires inspection and guidance.
- Use exact Decimal/NUMERIC strings for financial decisions and text. Browser numeric conversion is only for chart/canvas coordinates. Trading execution, settlement, breaches, qualification and balance/payout changes remain deterministic and authorized backend work.
- P0-BR-002 applies current One-Step 35% policy to all One-Step development accounts and snapshots; no old 40%/50% compatibility layer is needed on this unlaunched platform. Preserve trades, provider identities, balances and audit evidence. Universal trader shares are 60/70/80/90/100% (D-06 and `payout-policy.ts`; the 50% first tier in the P0-BR-002 report was superseded), advancing only on PAID; gross minimum is 2% of original funded size.
- PV-ROLLING-MODEL-002 policy ([specification](../../docs/engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md) §28, DECISIONS D-73 to D-77) is approved but not yet implemented: source remains implemented behavior until each phase switches authority, and new work must not extend superseded policy (`max(balance, equity)` reference, reference×0.98 or peak×0.96 for new evaluation rules, 8%/5% or 40% Two-Step values, calendar-week billing, 3× unlock, 30-day trading inactivity, auto-unlock).
- Keep secrets, private KYC, wallet data and token/credential material out of logs, docs and public bundles. Do not claim legal compliance, provider approval, partnership or security certification without authoritative evidence.
- Validate the changed boundary with appropriate executable evidence and label coverage/source versus tests/runtime/production. Include untracked new files and baseline failures in the report. Do not fix unrelated code to obtain a cosmetic green result.
- Complete scoped implementation, then read-only Antigravity review and CTO acceptance before publication. Commit, push, PR, merge, deployment and cleanup require the corresponding explicit authorization; existing session authorization persists.
- DOCS-002 production is frozen: no main merge/push, Cloudflare/Hostinger/DNS/settings change or live website/backend deployment. Even Markdown merged to main may trigger Pages production; task pushes may trigger previews.

Preserve [third-party notices](../../THIRD_PARTY_NOTICES.md), [the release audit](../../PropFirm-V2-Release-CI-Test-Reliability-Audit.docx) and [same-origin routing guide](../../deploy/SAME-ORIGIN-API.md). Follow [the review/Git procedure](../../docs/03-development/development-workflow.md) for the concrete accepted action.
