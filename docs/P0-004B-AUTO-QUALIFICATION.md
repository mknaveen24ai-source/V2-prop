# Automatic qualification compatibility record

This path remains for the unchanged marketing catalog source reference. Current authority is [evaluation rules](01-product/evaluation-rules.md), [risk management](05-trading-engine/risk-management.md) and [background jobs](04-backend/background-jobs.md).

**IMPLEMENTED in source:** settlement and final pending-order cancellation emit transactional triggers; the Worker calls the authenticated internal completion API, which locks/rereads exact purchased rules, durable settled equity/profit, flatness, breach and deadline evidence. It creates one frozen review request, locks trading and enters PENDING_ADMIN_REVIEW when all gates pass. It does not automatically approve funding.

P0-BR-002 and migration 0034 replace the earlier development policy with inclusive 35% consistency for all One-Step development accounts. Exact target/consistency decisions must not use rounded UI telemetry. Above-limit accounts stay active for continued trading. Unresolved deadline/breach ties retain explicit handling. See the [current implementation report](10-reference/p0-br-002-implementation-report.md).

Sources: [completion policy](../apps/api/src/modules/challenges/domain/completion-policy.ts), [lifecycle persistence](../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts), [completion Worker](../apps/worker/src/challenge-completion-worker.ts), [integration harness](../tests/integration/p0-004b-auto-qualification.integration.test.ts).

Old report/test/upgrade rationale is preserved in [changelog](10-reference/changelog.md) and [historical design notes](10-reference/historical-design-notes.md). Coverage is not a current passing run or production proof. This task did not rerun qualification integration. Do not remove this compatibility path without reviewing its caller.
