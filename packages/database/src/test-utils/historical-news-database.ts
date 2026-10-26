import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createIsolatedTestDatabase,
  type IsolatedTestDatabaseOptions,
} from "./isolated-test-database.js";
import { applyPropVenturasRenameMigration } from "./local-catalog-compatibility-fixture.js";
export interface HistoricalNewsDatabaseOptions extends IsolatedTestDatabaseOptions {
  /** Keep the objects exactly as migrations 0000-0043 created them (pre-0057 names), for tests
   * that go on to apply the remaining migrations themselves. By default the real 0057 brand
   * rename is replayed on the 0043 schema so current production code, which calls
   * prop_venturas_risk_now() and the prop_venturas.* settings, runs against it. */
  readonly legacyBrand?: boolean;
}

/** Preserves executable coverage of retired FF behavior on its actual 0043 schema.
 * Never used for assertions about the active manual authority. */
export async function createHistoricalNewsTestDatabase(options: HistoricalNewsDatabaseOptions) {
  const folder = await mkdtemp(join(tmpdir(), "news-history-0043-"));
  try {
    const journal = JSON.parse(
      await readFile(join(options.migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const entries = journal.entries.filter((e) => Number(e.tag.slice(0, 4)) <= 43);
    await mkdir(join(folder, "meta"));
    await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    await Promise.all(
      entries.map((e) =>
        copyFile(join(options.migrationsFolder, e.tag + ".sql"), join(folder, e.tag + ".sql")),
      ),
    );
    const database = await createIsolatedTestDatabase({ ...options, migrationsFolder: folder });
    if (options.legacyBrand !== true) {
      try {
        await applyPropVenturasRenameMigration(database, options.migrationsFolder);
      } catch (error) {
        await database.close();
        await database.destroy();
        throw error;
      }
    }
    return database;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
