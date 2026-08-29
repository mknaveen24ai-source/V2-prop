19 — Repository Map

propfirm-v2/
├── apps/
│   ├── web/
│   ├── admin/
│   ├── support/
│   ├── api/
│   ├── engine/
│   └── worker/
├── packages/
│   ├── database/
│   ├── contracts/
│   ├── shared/
│   ├── ui/
│   ├── config/
│   └── providers/
├── infra/
├── docs/
├── tests/
└── .github/

1. apps/web

src/
├── app/
│   ├── (public)/
│   ├── (auth)/
│   └── (trader)/
├── features/
│   ├── dashboard/
│   ├── terminal/
│   ├── accounts/
│   ├── challenges/
│   ├── analytics/
│   ├── trades/
│   ├── competitions/
│   ├── kyc/
│   ├── payouts/
│   ├── certificates/
│   ├── support/
│   └── settings/
├── components/
├── lib/
└── styles/

No domain risk engine here.

2. apps/admin

src/
├── app/
├── features/
│   ├── dashboard/
│   ├── command-center/
│   ├── users/
│   ├── accounts/
│   ├── trades/
│   ├── risk/
│   ├── challenges/
│   ├── kyc/
│   ├── payments/
│   ├── payouts/
│   ├── finance/
│   ├── affiliates/
│   ├── coupons/
│   ├── competitions/
│   ├── analytics/
│   ├── support/
│   ├── certificates/
│   ├── fraud/
│   ├── transparency/
│   ├── audit/
│   ├── system/
│   └── settings/
├── components/
└── lib/

3. apps/support

src/
├── app/
├── features/
│   ├── workspace/
│   ├── tickets/
│   ├── live-chat/
│   ├── analytics/
│   ├── agents/
│   └── settings/
├── components/
└── lib/

4. apps/api

Recommended capability modules:

src/
├── app/
├── auth/
├── users/
├── sessions/
├── accounts/
├── products/
├── challenges/
├── trading/
├── risk/
├── funded/
├── scaling/
├── payments/
├── payouts/
├── ledger/
├── kyc/
├── affiliates/
├── coupons/
├── competitions/
├── certificates/
├── notifications/
├── support/
├── transparency/
├── fraud/
├── audit/
├── admin/
├── providers/
├── realtime/
└── health/

5. API Module Shape

For substantial module:

payouts/
├── presentation/
│   ├── controllers/
│   ├── dto/
│   └── presenters/
├── application/
│   ├── commands/
│   ├── queries/
│   ├── use-cases/
│   └── ports/
├── domain/
│   ├── entities/
│   ├── value-objects/
│   ├── policies/
│   ├── events/
│   └── repositories/
└── infrastructure/
    ├── persistence/
    ├── providers/
    └── mappers/

Small modules may collapse unnecessary folders.

6. apps/engine

src/
├── app/
├── market-data/
├── execution/
├── orders/
├── positions/
├── pricing/
├── pnl/
├── accounts/
├── risk/
├── state/
├── reconciliation/
├── realtime/
├── persistence/
├── providers/
└── health/

7. Engine market-data

Owns:

provider subscription;

normalized ticks;

feed health;

sequencing;

symbol quote state.

8. Engine execution

Owns:

command validation;

executable price;

spread markup;

slippage;

commission;

swap application hooks;

fill generation.

9. Engine risk

Owns:

daily loss;

trailing DD;

static DD;

warnings;

breach claim;

risk evidence.

10. Engine reconciliation

Owns:

startup hydration;

orphan detection;

durable/runtime comparison;

post-crash continuation.

11. apps/worker

src/
├── queues/
│   ├── email/
│   ├── notifications/
│   ├── certificates/
│   ├── payments/
│   ├── payouts/
│   ├── reconciliation/
│   ├── analytics/
│   ├── transparency/
│   ├── news-calendar/
│   ├── retention/
│   └── maintenance/
├── outbox/
├── scheduler/
└── health/

Worker orchestrates background execution; business policy remains imported through application/domain boundaries.

12. packages/contracts

src/
├── api/
├── realtime/
├── events/
├── errors/
├── ids/
└── schemas/

No DB/provider implementations.

13. packages/database

src/
├── schema/
│   ├── identity/
│   ├── trading/
│   ├── finance/
│   └── operations/
├── migrations/
├── client/
├── transactions/
├── locks/
└── test-utils/

14. packages/providers

src/
├── market-data/
│   ├── market-data-provider.ts
│   ├── mock/
│   └── mt5-dwx/
├── payments/
├── kyc/
├── email/
├── storage/
├── sms/
└── economic-calendar/

15. packages/shared

Focused primitives only:

src/
├── decimal/
├── money/
├── time/
├── ids/
├── results/
└── invariants/

No misc.ts.

16. packages/ui

src/
├── tokens/
├── primitives/
├── data-display/
├── feedback/
├── forms/
├── charts/
└── trading/

No API authorization logic.

17. packages/config

src/
├── env/
├── api/
├── engine/
├── worker/
├── providers/
└── frontend/

18. infra

infra/
├── docker/
├── nginx/
├── gcp/
├── scripts/
└── monitoring/

No business rules.

19. tests

tests/
├── e2e/
├── load/
├── fixtures/
├── scenarios/
└── security/

Unit tests live near source where appropriate.

20. docs

Canonical docs in numeric order.

ADR folder:

docs/34-ADR/

21. .github

.github/
├── workflows/
│   ├── ci.yml
│   ├── e2e.yml
│   └── deploy.yml
├── pull_request_template.md
└── CODEOWNERS

22. Forbidden Patterns

Do not create:

apps/api/src/services/all-service.ts
packages/shared/src/utils.ts
apps/engine/src/engine.ts  // giant all-in-one engine
apps/web/src/lib/business-rules.ts

23. Ownership Rule

If a file cannot be assigned clearly to one capability, reconsider its responsibility.

Cross-cutting behavior belongs in a narrowly scoped shared package only if at least two owners need the exact same primitive.

24. Acceptance Criteria

every module has obvious owner;

frontend/app boundaries clear;

Engine separate;

database/provider packages clean;

no V1 dependency;

docs mirror architecture.