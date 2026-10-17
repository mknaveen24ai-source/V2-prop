import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createIsolatedTestDatabase,
  type IsolatedTestDatabaseOptions,
} from "./isolated-test-database.js";
/** Preserves executable coverage of retired FF behavior on its actual 0043 schema.
 * Never used for assertions about the active manual authority. */
export async function createHistoricalNewsTestDatabase(options: IsolatedTestDatabaseOptions) {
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
    return await createIsolatedTestDatabase({ ...options, migrationsFolder: folder });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
