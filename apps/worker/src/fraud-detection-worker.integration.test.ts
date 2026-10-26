import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantExecutions,
  plantTradingAccounts,
  plantUsers,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FraudDetectionWorker } from "./fraud-detection-worker.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/src/migrations", import.meta.url),
);

describe("Fraud detection worker integration (F-02)", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await database?.destroy();
  }, 30_000);

  it("flags planted hedging and copy trading across accounts, ignores unrelated trading, and is idempotent per tick", async () => {
    const base = Date.now() - 2 * 3_600_000;
    const at = (seconds: number) => new Date(base + seconds * 1_000);
    const [hedgeA, hedgeB, copyA, copyB, quietA, quietB] = Array.from({ length: 6 }, () =>
      randomUUID(),
    );
    await plantUsers(
      database.client,
      [hedgeA!, hedgeB!, copyA!, copyB!, quietA!, quietB!].map((id) => ({ id })),
      at(-86_400),
    );
    const accounts = [hedgeA!, hedgeB!, copyA!, copyB!, quietA!, quietB!].map((userId) => ({
      id: randomUUID(),
      userId,
    }));
    await plantTradingAccounts(database.client, accounts, at(-86_400));
    const [ha, hb, ca, cb, qa, qb] = accounts.map((account) => account.id) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    /** `count` matched trade pairs 300 s apart from each other, the second leg `gap` s after the first. */
    const matched = (
      first: string,
      second: string,
      count: number,
      options: {
        symbol: string;
        sides: readonly ["BUY" | "SELL", "BUY" | "SELL"];
        gap: number;
        volumes: readonly [string, string];
        start: number;
      },
    ) =>
      Array.from({ length: count }, (_, index) => [
        {
          accountId: first,
          symbol: options.symbol,
          side: options.sides[0],
          volume: options.volumes[0],
          executedAt: at(options.start + index * 300),
        },
        {
          accountId: second,
          symbol: options.symbol,
          side: options.sides[1],
          volume: options.volumes[1],
          executedAt: at(options.start + index * 300 + options.gap),
        },
      ]).flat();
    await plantExecutions(database.client, [
      // Hedging: opposite sides, 40 s apart, within 20% in size, 3 pairs (D-50 Standard).
      ...matched(ha, hb, 3, {
        symbol: "EURUSD",
        sides: ["BUY", "SELL"],
        gap: 40,
        volumes: ["1.00", "0.85"],
        start: 0,
      }),
      // Copy trading: same side, 4 s apart, same size, 5 pairs.
      ...matched(ca, cb, 5, {
        symbol: "XAUUSD",
        sides: ["BUY", "BUY"],
        gap: 4,
        volumes: ["0.50", "0.50"],
        start: 1_000,
      }),
      // Controls on one account pair: each kind one short of its threshold (2 hedging, 4 copy) ...
      ...matched(qa, qb, 2, {
        symbol: "EURUSD",
        sides: ["BUY", "SELL"],
        gap: 40,
        volumes: ["1.00", "1.00"],
        start: 3_000,
      }),
      ...matched(qa, qb, 4, {
        symbol: "USDJPY",
        sides: ["SELL", "SELL"],
        gap: 4,
        volumes: ["1.00", "1.00"],
        start: 3_700,
      }),
      // ... and plenty of trades that sit just outside the rules: 61 s apart, 21% apart in size,
      // same-side 11 s apart.
      ...matched(qa, qb, 3, {
        symbol: "GBPUSD",
        sides: ["BUY", "SELL"],
        gap: 61,
        volumes: ["1.00", "1.00"],
        start: 5_000,
      }),
      ...matched(qa, qb, 3, {
        symbol: "AUDUSD",
        sides: ["BUY", "SELL"],
        gap: 5,
        volumes: ["1.00", "0.79"],
        start: 5_900,
      }),
      ...matched(qa, qb, 6, {
        symbol: "NZDUSD",
        sides: ["BUY", "BUY"],
        gap: 11,
        volumes: ["1.00", "1.00"],
        start: 6_000,
      }),
    ]);

    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: { skipped: false } }), { status: 200 }),
      );
    const worker = new FraudDetectionWorker(
      database.client,
      "http://api.test/api/v1",
      "internal-secret",
      5_000,
      300_000,
      fetchImplementation,
    );

    await worker.runOnce();
    const flags = await database.client.query<{
      flag_type: string;
      holds_payouts: boolean;
      status: string;
      subject_user_id: string;
      related_user_ids: string[];
    }>(
      `SELECT flag_type,holds_payouts,status,subject_user_id,related_user_ids
         FROM risk_flags WHERE detector='TRADE_CORRELATION' ORDER BY flag_type`,
      [],
    );
    expect(flags.rows.map((row) => row.flag_type)).toEqual([
      "CROSS_ACCOUNT_COPY",
      "CROSS_ACCOUNT_HEDGING",
    ]);
    expect(flags.rows.every((row) => row.holds_payouts && row.status === "OPEN")).toBe(true);
    const flagged = flags.rows.flatMap((row) => [row.subject_user_id, ...row.related_user_ids]);
    expect(flagged.sort()).toEqual([hedgeA, hedgeB, copyA, copyB].sort());
    expect(flagged).not.toContain(quietA);
    expect(flagged).not.toContain(quietB);

    // The next tick re-reads an overlapping range and records nothing new; the watermark advanced.
    await worker.runOnce();
    const again = await database.client.query(
      "SELECT 1 FROM risk_flags WHERE detector='TRADE_CORRELATION'",
      [],
    );
    expect(again.rowCount).toBe(2);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    const watermark = await database.client.query<{ scan_name: string }>(
      "SELECT scan_name FROM fraud_scan_state WHERE scan_name='TRADE_CORRELATION'",
      [],
    );
    expect(watermark.rowCount).toBe(1);
  });
});
