# PropFirm V2 Monorepo

Next-generation, high-performance proprietary trading platform monorepo engineered with TypeScript, NestJS, and an isolated execution engine.

## Architectural Overview

This monorepo is partitioned into 6 isolated applications and 6 shared core packages.

```
propfirm-v2/
├── apps/
│   ├── web/          # Trader Portal & Public Website
│   ├── admin/        # Platform Super-Admin Portal
│   ├── support/      # Customer Support Agent Portal
│   ├── api/          # NestJS Core API Backend
│   ├── engine/       # Dedicated Isolated Trading & Risk Engine
│   └── worker/       # Background Job & Queue Processors
└── packages/
    ├── database/     # Database schemas, repositories, migrations
    ├── contracts/    # Shared API DTOs, WebSockets, Event contracts
    ├── shared/       # Money, Time, ID, Error, and Validation utilities
    ├── ui/           # Shared UI primitives and design system tokens
    ├── config/       # Shared TSConfig and lint configurations
    └── providers/    # Swappable adapter interfaces (Market Data, Payments, KYC, etc.)
```

## Security & Access Boundaries

- **Trader**: Restricted to `apps/web`
- **Platform Owner / Super Admin**: Restricted to `apps/admin`
- **Support Staff**: Restricted to `apps/support` (managed by super-admin, no admin privilege escalation)
- **Trading Engine**: `apps/engine` remains strictly isolated; trading, risk, SL/TP, and liquidation calculations never live in client frontends.

## Quick Start

```bash
# Install dependencies
pnpm install

# Run typecheck across all workspaces
pnpm typecheck

# Build all packages and applications
pnpm build
```

## Documentation

Full architectural guides, module specifications, and security policies are available in [`docs/`](./docs).
