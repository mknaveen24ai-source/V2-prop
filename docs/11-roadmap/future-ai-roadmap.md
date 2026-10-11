# Future Claude integrations

**Status:** PLANNED. Source search found marketing roadmap references and a build boundary excluding AI packages, but no executable Anthropic/Claude integration, authenticated AI route or AI provider implementation.

Potential work includes post-trade coaching/performance reviews, risk/drawdown explanations, trading-behavior summaries, support assistance and internal operational summaries. These are proposals without committed release dates.

## Authority boundary

Claude may explain already-authoritative data in a future approved workflow. It must not execute orders, settle positions, decide breaches/qualification, change balances or approve payouts. Those decisions remain deterministic, authorized backend policy and durable persistence.

A generated explanation cannot replace an exact decimal value, immutable rule snapshot or audit reason from the authorized actor. Output uncertainty must not turn into a new business rule.

## Before implementation

Define the exact user benefit, approved data scope, consent/retention/redaction, account/role authorization, prompt/output handling, operating cost and evaluation method. Keep credentials server-side. Review how incorrect advice or hallucinated financial claims are detected and displayed.

No private KYC, wallet, session secret or raw Support note should become model input merely because it exists in the monorepo. Any external data processing needs its own accepted scope. Marketing remains static; an AI roadmap page does not require a browser API key.

Do not claim Anthropic startup approval, granted credits, production API access, endorsement or partnership.

## Sources and validation

Read [marketing AI route](../../apps/marketing/src/routes/ai-roadmap-route.tsx), [public page metadata](../../apps/marketing/src/data/site.ts), [marketing bundle boundary](../../apps/marketing/vite.config.ts) and current [manifests](../../package.json).

A future integration needs focused permission/privacy/error/output tests and product evaluation, separately from deterministic trading tests. DOCS-001 made no AI request or runtime change. Related: [current state](current-state.md), [security](../09-security/security-architecture.md), [data protection](../09-security/data-protection.md).
