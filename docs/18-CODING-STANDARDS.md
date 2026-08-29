18 — Coding Standards

Language: strict TypeScript
Package manager: pnpm
Monorepo: Turborepo

1. TypeScript

Enable strictness.

Recommended:

{
  "strict": true,
  "noUncheckedIndexedAccess": true,
  "exactOptionalPropertyTypes": true,
  "noImplicitOverride": true
}

Adopt options only when compatible with toolchain, but do not weaken strict typing casually.

2. No any

Avoid any.

If external provider payload is unknown:

unknown
→ validate
→ normalized typed object

Any deliberate any requires comment/review.

3. Module Boundaries

Dependency direction:

presentation
→ application
→ domain
← infrastructure

Domain cannot import:

NestJS;

Drizzle;

Redis;

Socket.IO;

provider SDKs.

4. File Size

Preferred:

50–250 lines

Review:

250–400

Usually split:

>400

Split by responsibility.

5. Naming

Classes/types:

PascalCase

Functions/variables:

camelCase

Constants:

UPPER_SNAKE_CASE

Files:

kebab-case.ts

Domain event:

payout-paid.event.ts

6. IDs

Internal:

UserId
TradingAccountId
PayoutId

Use branded/string types where helpful.

Public display IDs are not internal PK types.

7. Public ID Formatting

Central service/value object.

Never manually concatenate account IDs in multiple controllers.

Formats:

#000000001
1S000001
2S1P000001
3S3P000001
F0000001
2S1P000001-R1

8. Money

Never:

const profit = 0.1 + 0.2;

for authoritative money.

Use Decimal.js/value object.

API serialization uses decimal strings.

9. Dates

Store UTC instants.

Use explicit broker trading day abstraction for trading-day rules.

Avoid new Date() scattered in domain logic.

Inject clock:

Clock.now()

for deterministic tests.

10. Enums

Prefer string unions/domain types unless runtime enum behavior is required.

Do not accept arbitrary status string.

11. Domain Methods

Prefer:

payout.approve(...)
challenge.approvePhase(...)
funded.selectMode(...)

Avoid:

update({ status: "whatever" })

12. Validation

External boundary:

Zod

Domain still validates invariants.

Do not assume DTO validation equals business-rule validation.

13. Errors

Throw/return typed domain/application errors.

Never use raw string matching for control flow.

14. Logging

Use Pino structured logging.

logger.info({ payoutId, userId }, 'Payout requested');

Never:

console.log(password, token, fullKycDocument);

15. Secrets

No secrets in:

code;

tests committed publicly;

README;

logs;

screenshots.

.env.example contains names/placeholders only.

16. Repositories

Repository methods express business intent.

Good:

findActiveByIdForUpdate
findOpenPositions
saveTransition

Bad:

findAnything
updateAny

17. Transactions

Application service owns transaction boundary.

Repositories should support transaction context.

Do not begin nested uncontrolled transactions in random helpers.

18. Idempotency

Financial mutation use case accepts/idempotency context.

Code reviews should identify:

What happens on retry?

19. Controllers

Controllers:

auth/parse;

DTO validation;

call use case;

map response.

No major business rules.

20. Services

Avoid giant *Service.

Split into:

use cases;

policies;

repositories;

provider adapters.

21. Provider Adapters

Raw SDK types stop at adapter.

Normalize:

provider payload
→ validated provider DTO
→ internal contract

22. Frontend

Components should not recalculate authoritative risk/payout eligibility.

Use server response.

Frontend may calculate display-only estimate with clear label.

23. React

Prefer:

small components;

hooks for UI logic;

server state library/pattern chosen consistently;

memoization only when measured/useful.

Avoid giant 1,500-line page components.

24. CSS

Tailwind + design tokens.

Avoid random hardcoded hex values in component files when semantic token exists.

25. Tests

Test names describe behavior:

breaches when equity equals daily-loss floor
rejects 11th open challenge position
does not move funded static floor after payout

26. Comments

Explain why, not obvious syntax.

Good:

// Provider may replay the same webhook; unique event key prevents double challenge creation.

27. TODO

TODO must include owner/context or issue reference when persistent.

Do not leave TODO fix later in critical finance/risk path.

28. Dependency Addition

Before adding package:

capability needed?

maintained?

license?

bundle/runtime cost?

existing solution?

architecture impact?

ADR needed?

29. Git

Small coherent commits.

Suggested conventional prefixes:

feat
fix
refactor
test
docs
chore
perf
security

Do not mix huge formatting rewrite with business change.

30. Branches

Recommended:

main
feature/*
fix/*
docs/*

Protect main.

Require CI before merge.

31. Migrations

Migration + application change reviewed together.

Do not edit deployed migration history.

32. Lint/Format

Use consistent:

ESLint;

Prettier.

CI blocks failures.

33. Imports

Prefer package aliases/public module exports.

Do not deep-import another module's private infrastructure internals.

34. Barrels

Use sparingly.

Avoid giant barrels causing circular dependencies.

35. Security Code Review

Critical areas require explicit review:

auth;

payout;

ledger;

risk;

payment webhook;

admin adjustment;

emergency controls.

36. AI/Codex Rule

AI must read docs before code.

If requested change conflicts with docs:

stop
→ identify conflict
→ do not silently implement alternative

37. Definition of Done

Code change:

typechecks;

lint passes;

relevant tests;

no secret;

docs updated if behavior changed;

migration included if schema changed;

observability added for critical path;

error handling deliberate;

no business logic duplicated into frontend.