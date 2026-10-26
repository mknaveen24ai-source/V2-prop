import { randomUUID, createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
const folder = fileURLToPath(new URL("./migrations", import.meta.url));
describe("NEWS-RULES-001 populated 0042 upgrade", () => {
  it("preserves purchased and historical news evidence byte-for-byte through replayed 0044", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "news001-pre43-"));
    let db: IsolatedTestDatabase | undefined;
    try {
      const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
        entries: { tag: string }[];
      };
      const entries = journal.entries.slice(0, 43);
      await mkdir(join(temporary, "meta"));
      await writeFile(
        join(temporary, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries }),
      );
      await Promise.all(
        entries.map((e) => copyFile(join(folder, e.tag + ".sql"), join(temporary, e.tag + ".sql"))),
      );
      db = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: temporary,
      });
      const user = randomUUID(),
        account = randomUUID(),
        event = randomUUID(),
        at = new Date();
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,998221,$2,$2,'ACTIVE',$3,$3)",
        [user, user + "@news-upgrade.test", at],
      );
      await db.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,'ACTIVE','{"news":{"strikeLimit":2}}',1,$3,$3)`,
        [account, user, at],
      );
      await db.client.query(
        `INSERT INTO economic_events(id,provider,provider_event_id,title,currency,impact,scheduled_at,status,source_payload_hash,created_at,updated_at) VALUES($1::uuid,'FOREX_FACTORY',$1::text,'Historical NFP','USD','HIGH',$2,'SCHEDULED','legacy',$2,$2)`,
        [event, at],
      );
      await db.client.query(
        `INSERT INTO news_rule_events(id,trading_account_id,economic_event_id,action_type,violation_number,disposition,evidence,occurred_at,event_key) VALUES($1,$2,$3,'OPEN_TRADE',1,'WARNING','{"historical":true}',$4,'immutable-legacy')`,
        [randomUUID(), account, event, at],
      );
      const capture = async () => {
        const rows = [];
        for (const table of [
          "trading_accounts",
          "news_rule_events",
          "economic_events",
          "challenge_model_rule_versions",
        ])
          rows.push(
            (await db!.client.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY id`, []))
              .rows,
          );
        return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
      };
      const before = await capture();
      // Preserve the complete historical rule-version hash through 0044.
      // Migration 0045 deliberately removes unused retired rules; its separate
      // purge tests verify exact deletion and refusal of referenced history.
      const through44 = journal.entries.slice(0, 45);
      await Promise.all(
        through44
          .slice(43)
          .map((entry) =>
            copyFile(join(folder, `${entry.tag}.sql`), join(temporary, `${entry.tag}.sql`)),
          ),
      );
      await writeFile(
        join(temporary, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries: through44 }),
      );
      await applyMigrations({ database: db.client.db, migrationsFolder: temporary });
      await applyMigrations({ database: db.client.db, migrationsFolder: temporary });
      expect(await capture()).toBe(before);
      expect(
        (await db.client.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations", []))
          .rows[0]?.["n"],
      ).toBe(45);
      expect(
        (await db.client.query("SELECT * FROM economic_event_revisions", [])).rows,
      ).toHaveLength(1);
      expect((await db.client.query("SELECT * FROM calendar_authority", [])).rows).toHaveLength(0);
      expect(
        (
          await db.client.query(
            "SELECT publication_run_id,superseded_at FROM economic_event_revisions",
            [],
          )
        ).rows,
      ).toEqual([{ publication_run_id: null, superseded_at: null }]);
      expect(
        (
          await db.client.query(
            // The database stops at 0044, before migration 0057 renames the risk clock.
            "SELECT * FROM public.funded_news_due_revisions(public.pipzora_risk_now())",
            [],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      if (db) {
        await db.close();
        await db.destroy();
      }
      await rm(temporary, { recursive: true, force: true });
    }
  }, 30000);
});
