# PropFirm V2

Day 1 monorepo foundation for the PropFirm V2 clean implementation.

## Workspace

- Applications: `web`, `admin`, `support`, `api`, `engine`, `worker`
- Packages: `database`, `contracts`, `shared`, `ui`, `config`, `providers`
- Tooling: pnpm, Turborepo, strict TypeScript, ESLint, Prettier, Vitest

## Local setup

```sh
pnpm install
cp .env.example .env
docker compose -p propfirm-v2 up -d
pnpm dev
```

Validation commands:

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

V2 documentation in [`docs/`](./docs) is authoritative. V1 is not an implementation source.
