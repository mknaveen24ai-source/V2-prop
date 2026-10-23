import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { PUBLIC_MOCK_CALLBACK_SECRET as refusedByConfig } from "../../packages/config/src/secrets.js";
import { PUBLIC_MOCK_CALLBACK_SECRET as refusedByProvider } from "../../packages/providers/src/payments/mock/mock-payment-provider.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../");

// A-02: backend runtime settings come from the validated loaders in packages/config.
const SCANNED = [
  "apps/api/src",
  "apps/engine/src",
  "apps/worker/src",
  "packages/database/src",
  "packages/shared/src",
  "packages/providers/src",
  "packages/contracts/src",
];
const ALLOWED: Readonly<Record<string, string>> = {
  "apps/api/src/scripts/seed-local-admin.ts": "local-only operator CLI inputs, not service config",
  "apps/engine/src/benchmarks/utc-boundary.ts": "benchmark sizing knobs, never loaded at runtime",
};

function sources(directory: string): string[] {
  return readdirSync(path.join(repositoryRoot, directory), { withFileTypes: true }).flatMap(
    (entry) => {
      const relative = path.posix.join(directory, entry.name);
      if (entry.isDirectory())
        return entry.name === "test-utils" || entry.name === "node_modules"
          ? []
          : sources(relative);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [relative] : [];
    },
  );
}

test("no backend module reads process.env outside the config loaders", () => {
  const readers = SCANNED.flatMap(sources).filter((file) =>
    /process\.env\b/.test(readFileSync(path.join(repositoryRoot, file), "utf8")),
  );
  expect(readers.sort()).toEqual(Object.keys(ALLOWED).sort());
});

// S-03: providers cannot import config, so each keeps a copy of the public mock secret.
test("config and the mock provider refuse the same public mock callback secret", () => {
  expect(refusedByProvider).toBe(refusedByConfig);
});
