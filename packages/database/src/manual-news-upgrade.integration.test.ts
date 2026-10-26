import { randomUUID, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { applyMigrations } from "./migrations/migrate.js";
import { fundedNewsEntryCode, planFundedNewsAccount } from "./operations/funded-news-authority.js";
import {
  authorizeDestructiveTestDatabase,
  createHistoricalNewsTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
const folder = fileURLToPath(new URL("./migrations", import.meta.url));
describe("MANUAL-NEWS-001 populated 0043 cutover", () => {
  it("preserves historical provenance and already-due recovery while retiring future FF windows", async () => {
    let db: IsolatedTestDatabase | undefined;
    try {
      db = await createHistoricalNewsTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: folder,
        // The migration runner below applies 0044-0057 itself, so the 0043 names must be intact.
        legacyBrand: true,
      });
      const at = new Date("2026-10-14T12:00:00Z"),
        before = new Date("2026-10-14T11:59:00Z"),
        user = randomUUID(),
        account = randomUUID(),
        order = randomUUID(),
        run = randomUUID();
      await setDatabaseRiskClock(db, before);
      await db.client.query(
        `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,998501,$2,$2,'ACTIVE',$3,$3)`,
        [user, user + "@cutover.test", before],
      );
      await db.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1::uuid,$2,$1::text,'FUNDED','USD',100000,100000,100000,0,0,'ACTIVE','{}',1,$3,$3)`,
        [account, user, before],
      );
      await db.client.query(
        `INSERT INTO calendar_authority(provider,verified,last_verified_at,coverage_from,coverage_until) VALUES('FOREX_FACTORY',true,$1,$1::timestamptz-interval '1 day',$1::timestamptz+interval '7 days')`,
        [before],
      );
      await db.client.query(
        `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version) VALUES($1::uuid,$2,$1::text,'STOP','BUY','EURUSD',1,1.2,'PENDING',$3,0)`,
        [order, account, before],
      );
      await db.client.query(
        `INSERT INTO calendar_sync_runs(id,provider,started_at,finished_at,verified,evidence) VALUES($1,'FOREX_FACTORY',$2,$2,true,'{"historical":true}')`,
        [run, before],
      );
      for (const minutes of [3, 63]) {
        const event = randomUUID();
        await db.client.query(
          `INSERT INTO economic_events(id,provider,provider_event_id,title,currency,impact,scheduled_at,status,source_payload_hash,created_at,updated_at) VALUES($1::uuid,'FOREX_FACTORY',$1::text,'Historical event','USD','HIGH',$2,'SCHEDULED',$1::text,$3,$3)`,
          [event, new Date(at.getTime() + minutes * 60000), before],
        );
        await db.client.query(
          `INSERT INTO economic_event_revisions(id,event_id,source_payload_hash,scheduled_at,window_start,window_end,discovered_at,status,publication_run_id,evidence) SELECT gen_random_uuid(),id,source_payload_hash,scheduled_at,scheduled_at-interval '3 minutes',scheduled_at+interval '3 minutes',$2,status,$3,'{"historical":true}' FROM economic_events WHERE id=$1`,
          [event, before, run],
        );
      }
      const capture = async () => {
        const rows = [];
        for (const table of [
          "economic_events",
          "economic_event_revisions",
          "calendar_sync_runs",
          "calendar_authority",
          "trading_accounts",
          "orders",
          "ledger_transactions",
        ]) {
          rows.push(
            (
              await db!.client.query(
                `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
                [],
              )
            ).rows,
          );
        }
        return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
      };
      const hash = await capture();
      await setDatabaseRiskClock(db, at);
      await applyMigrations({ database: db.client.db, migrationsFolder: folder });
      await applyMigrations({ database: db.client.db, migrationsFolder: folder });
      expect(await capture()).toBe(hash);
      expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
      await planFundedNewsAccount(db.client, account);
      expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(1);
      await db.client.query("UPDATE orders SET status='CANCELLED' WHERE id=$1", [order]);
      await db.client.query("UPDATE funded_news_intents SET state='COMPLETED'", []);
      await db.client.query("UPDATE funded_news_restrictions SET state='COMPLETED'", []);
      const after = new Date(at.getTime() + 1),
        newOrder = randomUUID();
      await setDatabaseRiskClock(db, after);
      expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
      await db.client.query(
        `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version) VALUES($1::uuid,$2,$1::text,'STOP','BUY','EURUSD',1,1.2,'PENDING',$3,0)`,
        [newOrder, account, after],
      );
      expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
      await planFundedNewsAccount(db.client, account);
      expect(
        (await db.client.query("SELECT * FROM funded_news_intents WHERE state='PENDING'", [])).rows,
      ).toEqual([]);
      await setDatabaseRiskClock(db, new Date("2026-10-14T13:00:00Z"));
      expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
      await expect(
        db.client.query(
          "UPDATE economic_events SET title='changed' WHERE provider='FOREX_FACTORY'",
          [],
        ),
      ).rejects.toThrow("NEWS_HISTORY_IMMUTABLE");
      await expect(db.client.query("DELETE FROM calendar_sync_runs", [])).rejects.toThrow(
        "NEWS_HISTORY_IMMUTABLE",
      );
      await expect(
        db.client.query(
          `INSERT INTO calendar_sync_runs(id,provider,started_at,finished_at,verified,evidence) VALUES($1,'FOREX_FACTORY',$2,$2,true,'{}')`,
          [randomUUID(), at],
        ),
      ).rejects.toThrow("NEWS_EXTERNAL_PROVIDER_RETIRED");
    } finally {
      if (db) {
        await db.close();
        await db.destroy();
      }
    }
  }, 30000);
});
