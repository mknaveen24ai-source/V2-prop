# Prop Venturas DEVTOOLS-001

Isolated on-demand pnpm tooling. Read `docs/10-reference/tooling/PROP-VENTURAS-TOOLING-USAGE-GUIDE.md` and the 23-entry verification manifest beside it. This package is intentionally outside application workspace globs and adds no application providers or runtime dependencies.

Prop Venturas CTO/user rules override ECC/Superpowers worktree, parallel-agent or publication suggestions. Choose one narrow workflow. Neither native plugin registration nor synthetic tests certify application integration.

## Architecture diagram sources

| Diagram                      | Source authority and interpretation                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diagrams/trading.mmd`       | `apps/api/src/modules/trading/application/trading.service.ts`, `infrastructure/engine-trading.client.ts`; `apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts` and `postgres-order-persistence.ts`. Trader requests cross the API/Engine boundary; durable execution belongs to Engine persistence.                         |
| `diagrams/commerce.mmd`      | `apps/api/src/modules/commerce/application/payment-settlement.ts`, `fulfill-paid-challenge-order.ts`, `infrastructure/payment-settlement-transaction.ts`; source-backed specification `docs/07-commerce/order-fulfillment.md`. Arrows show confirmed-observation/transaction-capability flow, not redirect authority.                                    |
| `diagrams/qualification.mmd` | `apps/worker/src/challenge-completion-worker.ts`, `challenge-completion-api.client.ts`; Engine risk persistence; `docs/04-backend/background-jobs.md`. Risk enforcement, durable completion triggers and API qualification/activation remain separate stages; no automatic funded approval implied.                                                      |
| `diagrams/admin-worker.mmd`  | `apps/api/src/modules/commerce/application/admin-payment-operations.ts`, `apps/worker/src/payment-reconciliation-worker.ts`, `apps/api/src/modules/admin-system-health/admin-system-health.service.ts`. Admin audit and Worker internal API reconciliation are distinct source-supported paths; no unsupported direct Admin→Worker→audit queue invented. |

Render each with `pnpm --dir .agents/tools/devtools-001 exec mmdc -i diagrams/<name>.mmd -o ../../../output/devtools-001/<name>.svg -p puppeteer.json`. All four were rendered locally with the existing Chrome executable. No external renderer or Graphify LLM backend used.

## Limits

Only the evidence named in the manifest counts as verified. `services/signoz-casting.yaml` is an unrendered preparation file. Chatwoot is syntax-checked but not runtime-tested and requires task-only DB preparation. Real Prop Venturas authentication/commerce/trading browser journeys, contract runs, network recovery and backend tracing remain pending. Existing UI components and tokens are reused through Storybook; synthetic Query/Table/Virtual examples do not replace application flows.
