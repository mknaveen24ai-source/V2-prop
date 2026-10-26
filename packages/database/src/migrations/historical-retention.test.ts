import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  HISTORICAL_0030,
  applyHistoricalRetentionMigrations,
  hasCompatibilityLineage,
  planHistoricalRetentionMigrations,
  verifyHistoricalPrefix,
} from "./historical-retention.js";
import type { MigrationHistoryRow, MigrationIdentity } from "./historical-retention.js";
import { createHistoricalRetentionV1Folder } from "../test-utils/local-catalog-compatibility-fixture.js";

const currentFolder = fileURLToPath(new URL(".", import.meta.url));
// The reviewed v1 lineage covers originals 0000-0047; later originals are refused by design.
const folder = await createHistoricalRetentionV1Folder(currentFolder);
afterAll(async () => rm(folder, { recursive: true, force: true }));
const manifest = JSON.parse(
  await readFile(
    join(currentFolder, "compatibility/historical-retention-v1/original-manifest.json"),
    "utf8",
  ),
) as {
  migrations: MigrationIdentity[];
};
function prefix(): MigrationHistoryRow[] {
  return manifest.migrations
    .slice(0, 40)
    .map((row) => ({ hash: row.sha256, created_at: String(row.when) }));
}

describe("historical-retention exact migration provenance", () => {
  it.each(["propfirm_v2", "postgres", "template1"])(
    "refuses protected target %s before any mutation",
    async (name) => {
      // Refusal-only mock: no connection to the named database is ever opened.
      const execute = vi.fn().mockResolvedValue({ rows: [{ name }] });
      const database = {
        transaction: async (operation: (executor: { execute: typeof execute }) => Promise<void>) =>
          operation({ execute }),
      } as unknown as NodePgDatabase;
      await expect(
        applyHistoricalRetentionMigrations({ database, migrationsFolder: folder }),
      ).rejects.toThrow("authorized for disposable *_test databases only");
      expect(execute).toHaveBeenCalledTimes(1);
    },
  );
  it.each([true, false])(
    "detects a lineage marker under the current or the pre-0057 ledger schema name (marker present: %s)",
    async (present) => {
      const queries: { sql: string; params: unknown[] }[] = [];
      const execute = vi.fn((query: SQL) => {
        queries.push(new PgDialect().sqlToQuery(query));
        return Promise.resolve({ rows: [{ present }] });
      });
      await expect(hasCompatibilityLineage({ execute })).resolves.toBe(present);
      expect(queries).toHaveLength(1);
      expect(queries[0]!.sql).toContain("'prop_venturas_migrations'");
      expect(queries[0]!.params).toEqual(["pipzora_migrations"]);
    },
  );
  it("accepts all 40 exact original hashes and timestamps", () => {
    expect(() => verifyHistoricalPrefix(prefix(), manifest.migrations)).not.toThrow();
  });
  it("accepts only the Git-proven historical 0030 checksum exception", () => {
    const history = prefix();
    history[30] = { ...history[30]!, hash: HISTORICAL_0030.sha256 };
    expect(() => verifyHistoricalPrefix(history, manifest.migrations)).not.toThrow();
    expect(HISTORICAL_0030.commit).toBe("2c8f24a45ddd325d42a8a48144a9ab22038a29bf");
  });
  it.each([0, 29, 30, 31, 39])("rejects an unknown checksum at migration %i", (idx) => {
    const history = prefix();
    history[idx] = { ...history[idx]!, hash: "0".repeat(64) };
    expect(() => verifyHistoricalPrefix(history, manifest.migrations)).toThrow("checksum mismatch");
  });
  it("rejects applying the historical 0030 exception to any other migration", () => {
    const history = prefix();
    history[29] = { ...history[29]!, hash: HISTORICAL_0030.sha256 };
    expect(() => verifyHistoricalPrefix(history, manifest.migrations)).toThrow("checksum mismatch");
  });
  it("rejects a known hash under an altered timestamp", () => {
    const history = prefix();
    history[30] = { ...history[30]!, created_at: "1790342179775" };
    expect(() => verifyHistoricalPrefix(history, manifest.migrations)).toThrow(
      "order/timestamp mismatch",
    );
  });
  it.each([0, 39, 41])("rejects histories with %i rows", (count) => {
    const history = [...prefix(), { hash: "unknown", created_at: "1" }].slice(0, count);
    expect(() => verifyHistoricalPrefix(history, manifest.migrations)).toThrow("exactly 0000–0039");
  });
  it("rejects a reordered exact history", () => {
    const history = prefix();
    [history[28], history[29]] = [history[29]!, history[28]!];
    expect(() => verifyHistoricalPrefix(history, manifest.migrations)).toThrow(
      "order/timestamp mismatch",
    );
  });
  it("plans every pending original truthfully without a forged Drizzle row", async () => {
    const plan = await planHistoricalRetentionMigrations(folder);
    expect(plan.lineage).toBe("historical-retention-v1");
    expect(plan.operations.map((operation) => [operation.originalIdx, operation.kind])).toEqual([
      [40, "executed-original"],
      [41, "executed-original"],
      [42, "executed-original"],
      [43, "executed-original"],
      [44, "executed-original"],
      [45, "superseded"],
      [46, "executed-original"],
      [47, "superseded"],
    ]);
  });
  it("rejects corrupted compatibility SQL before first execution", async () => {
    const copy = await mkdtemp(join(tmpdir(), "prop-venturas-compat-checksum-"));
    try {
      await cp(folder, copy, { recursive: true });
      await writeFile(
        join(copy, "compatibility/historical-retention-v1/0045_retain_historical_catalog.sql"),
        "SELECT 1;",
      );
      await expect(planHistoricalRetentionMigrations(copy)).rejects.toThrow(
        "compatibility SQL changed",
      );
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  });
  it("refuses the current 0048 original until a reviewed compatibility operation exists", async () => {
    await expect(planHistoricalRetentionMigrations(currentFolder)).rejects.toThrow(
      "future migrations require an explicit compatibility plan",
    );
  });
  it("blocks unplanned future originals without routing them to standard Drizzle", async () => {
    const copy = await mkdtemp(join(tmpdir(), "prop-venturas-compat-future-"));
    try {
      await cp(folder, copy, { recursive: true });
      const path = join(copy, "meta/_journal.json");
      const journal = JSON.parse(await readFile(path, "utf8")) as { entries: unknown[] };
      journal.entries.push({ idx: 48, tag: "0048_future_schema", when: 1792500000000 });
      await writeFile(path, JSON.stringify(journal));
      await expect(planHistoricalRetentionMigrations(copy)).rejects.toThrow(
        "future migrations require an explicit compatibility plan",
      );
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  });
});
