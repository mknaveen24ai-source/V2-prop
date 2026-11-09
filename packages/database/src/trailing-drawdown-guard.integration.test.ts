import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * Migration 0059, guard_trailing_drawdown_state (design D3): for an EOD_EQUITY account the trailing
 * high-water mark never decreases and current_floor = round(highest_balance - S * rule_percent / 100, 8).
 * Legacy modes, STATIC rows and Funded accounts are untouched (DB-TR-1..5).
 */
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-10-27T08:00:00.000Z");

let db: IsolatedTestDatabase;
beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 120_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
}, 30_000);

let displayNumber = 810000;
async function account(
  purpose: "CHALLENGE" | "FUNDED",
  snapshot: Record<string, unknown>,
  principal = "100000",
): Promise<string> {
  const userId = randomUUID();
  const id = randomUUID();
  await db.client.query(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${userId}@tr.test`, NOW, ++displayNumber],
  );
  await db.client.query(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
       equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
       rule_snapshot_version,created_at,updated_at,activated_at)
     VALUES($1,$2,$3,$4,'USD',$5,$5,$5,0,0,0,'ACTIVE',$6::jsonb,4,$7,$7,$7)`,
    [id, userId, `TR-${id}`, purpose, principal, JSON.stringify(snapshot), NOW],
  );
  return id;
}
const EQUITY = {
  dailyLossPercent: "2.00000000",
  overallLossPercent: "4.00000000",
  dailyReferenceMode: "EOD_EQUITY",
};

function insertTrailing(id: string, highest: string, floor: string, percent = "4") {
  return db.client.query(
    `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,
       current_floor,rule_percent,updated_at,version) VALUES($1,'TRAILING_BALANCE',$2,NULL,$3,$4,$5,0)`,
    [id, highest, floor, percent, NOW],
  );
}
function updateTrailing(id: string, highest: string, floor: string) {
  return db.client.query(
    "UPDATE drawdown_states SET highest_balance=$2,current_floor=$3,version=version+1 WHERE trading_account_id=$1",
    [id, highest, floor],
  );
}
async function stored(id: string): Promise<{ h: string; f: string }> {
  return (
    await db.client.query<{ h: string; f: string }>(
      "SELECT highest_balance::text AS h,current_floor::text AS f FROM drawdown_states WHERE trading_account_id=$1",
      [id],
    )
  ).rows[0]!;
}

describe("trailing drawdown guard (DB-TR-1..5)", () => {
  it("DB-TR-1 accepts the initial row only when the floor is H - S * pct / 100", async () => {
    const id = await account("CHALLENGE", EQUITY);
    await expect(insertTrailing(id, "100000", "96000.00000001")).rejects.toThrow(
      "TRAILING_FLOOR_FORMULA_VIOLATED",
    );
    // the legacy multiplicative floor for this principal happens to be equal; a different H is not
    await expect(insertTrailing(id, "100000", "95999.99999999")).rejects.toThrow(
      "TRAILING_FLOOR_FORMULA_VIOLATED",
    );
    await insertTrailing(id, "100000", "96000");
    expect(await stored(id)).toEqual({ h: "100000.00000000", f: "96000.00000000" });
  });

  it("DB-TR-2 raises H with the matching floor (H 110000 gives 106000) and refuses any other floor", async () => {
    const id = await account("CHALLENGE", EQUITY);
    await insertTrailing(id, "100000", "96000");
    await updateTrailing(id, "110000", "106000");
    expect(await stored(id)).toEqual({ h: "110000.00000000", f: "106000.00000000" });
    // the multiplicative floor 110000 * 0.96 would be 105600; the offset floor is required
    await expect(updateTrailing(id, "110000", "105600")).rejects.toThrow(
      "TRAILING_FLOOR_FORMULA_VIOLATED",
    );
    await expect(updateTrailing(id, "112000", "106000")).rejects.toThrow(
      "TRAILING_FLOOR_FORMULA_VIOLATED",
    );
    // equal H with a recomputed identical floor is a no-op update and is accepted
    await updateTrailing(id, "110000", "106000");
  });

  it("DB-TR-3 never lets the high-water mark decrease, even with a consistent floor", async () => {
    const id = await account("CHALLENGE", EQUITY);
    await insertTrailing(id, "100000", "96000");
    await updateTrailing(id, "110000", "106000");
    await expect(updateTrailing(id, "109000", "105000")).rejects.toThrow(
      "TRAILING_HIGH_WATER_DECREASED",
    );
    await expect(updateTrailing(id, "100000", "96000")).rejects.toThrow(
      "TRAILING_HIGH_WATER_DECREASED",
    );
    expect(await stored(id)).toEqual({ h: "110000.00000000", f: "106000.00000000" });
  });

  it("DB-TR-4 rounds half-up at 8 decimals and applies no clamp at the principal", async () => {
    // S 1.00000001 at 50 percent offsets 0.500000005; H 1000 gives 999.499999995 which rounds up
    const id = await account("CHALLENGE", EQUITY, "1.00000001");
    await expect(insertTrailing(id, "1000", "999.49999999", "50")).rejects.toThrow(
      "TRAILING_FLOOR_FORMULA_VIOLATED",
    );
    await insertTrailing(id, "1000", "999.50000000", "50");
    // a floor above the original principal is legitimate for a high H (no lock at S)
    const high = await account("CHALLENGE", EQUITY);
    await insertTrailing(high, "100000", "96000");
    await updateTrailing(high, "150000", "146000");
    expect((await stored(high)).f).toBe("146000.00000000");
  });

  it("DB-TR-5 leaves other modes, STATIC rows and Funded accounts untouched", async () => {
    for (const snapshot of [
      { ...EQUITY, dailyReferenceMode: "EOD_CLOSED_BALANCE" },
      { dailyLossPercent: "2.00000000", overallLossPercent: "4.00000000" },
      { ...EQUITY, dailyReferenceMode: "EOD_MAX_BALANCE_EQUITY" },
    ]) {
      const id = await account("CHALLENGE", snapshot);
      await insertTrailing(id, "100000", "96000");
      // legacy contract: neither the formula nor monotonicity is enforced by this guard
      await updateTrailing(id, "90000", "50000");
      expect(await stored(id)).toEqual({ h: "90000.00000000", f: "50000.00000000" });
    }
    // a STATIC row of an EOD_EQUITY account is not a trailing row
    const staticAccount = await account("CHALLENGE", EQUITY);
    await db.client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,
         current_floor,rule_percent,updated_at,version) VALUES($1,'STATIC',NULL,100000,98000,2,$2,0)`,
      [staticAccount, NOW],
    );
    // Funded accounts keep the permanent original-principal * 0.98 floor (their own guard)
    const funded = await account("FUNDED", { overallLossPercent: "2.00000000" });
    await expect(
      db.client.query(
        `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,
           current_floor,rule_percent,updated_at,version) VALUES($1,'STATIC',NULL,100000,97000,2,$2,0)`,
        [funded, NOW],
      ),
    ).rejects.toThrow("original principal * 0.98");
    await db.client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,
         current_floor,rule_percent,updated_at,version) VALUES($1,'STATIC',NULL,100000,98000,2,$2,0)`,
      [funded, NOW],
    );
    expect(
      (
        await db.client.query(
          "SELECT tgenabled FROM pg_trigger WHERE tgname='drawdown_states_trailing_guard'",
          [],
        )
      ).rows,
    ).toEqual([{ tgenabled: "O" }]);
  });
});
