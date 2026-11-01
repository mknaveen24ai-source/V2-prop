import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  IDENTITY_WEAK_SIGNAL_MAX_USERS,
  normalizeIp,
  recordIdentityLinkageFlags,
  runIncrementalIdentityScan,
  runIncrementalTradeCorrelation,
  runTradeCorrelation,
  scanUserTradeCorrelation,
  syncPlainIdentitySignals,
  upsertIdentitySignals,
  type IdentitySignalInput,
} from "./operations/fraud/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantExecutions,
  plantFundedAccount,
  plantTraderSession,
  plantTradingAccounts,
  plantUsers,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));
const KEY = Buffer.alloc(32, 7);
const NOW = new Date("2026-10-20T12:00:00.000Z");
const T0 = new Date("2026-10-15T10:00:00.000Z");
const at = (base: Date, seconds: number) => new Date(base.getTime() + seconds * 1_000);

describe("F-01 / F-02 detection against PostgreSQL (D-18, D-37, D-38, D-39)", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
  }, 60_000);
  beforeEach(async () => {
    await resetDatabaseTables(database);
  });
  afterAll(async () => {
    await database?.close();
    await database?.destroy();
  });

  async function users(count: number): Promise<string[]> {
    const ids = Array.from({ length: count }, () => randomUUID());
    await plantUsers(
      database.client,
      ids.map((id) => ({ id })),
      T0,
    );
    return ids;
  }
  function signal(
    userId: string,
    type: IdentitySignalInput["type"],
    canonicalValue: string,
  ): IdentitySignalInput {
    return { userId, type, canonicalValue, source: "test", observedAt: T0 };
  }
  const link = (seeds: string[]) =>
    withTransaction(database.client.pool, (tx) => recordIdentityLinkageFlags(tx, seeds, NOW));
  async function flags(type?: string) {
    const rows = await database.client.query<{
      id: string;
      flag_type: string;
      holds_payouts: boolean;
      subject_user_id: string;
      related_user_ids: string[];
      score: number;
      status: string;
      evidence: Record<string, unknown>;
    }>(
      `SELECT id,flag_type,holds_payouts,subject_user_id,related_user_ids,score,status,evidence
         FROM risk_flags WHERE $1::text IS NULL OR flag_type=$1 ORDER BY detected_at,id`,
      [type ?? null],
    );
    return rows.rows;
  }

  describe("identity linkage", () => {
    it.each([
      ["KYC_IDENTITY", "ana lee|1990-02-28"],
      ["PAYOUT_WALLET", "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE"],
      ["PHONE", "94771234567"],
      ["EMAIL", "shared@example.org"],
    ] as const)("links two users sharing a %s and only flags for review", async (type, value) => {
      const [a, b, loner] = await users(3);
      await upsertIdentitySignals(database.client, KEY, [
        signal(a!, type, value),
        signal(b!, type, value),
        signal(loner!, type, `other-${value}`),
      ]);
      const result = await link([a!, b!, loner!]);
      expect(result).toMatchObject({ linkedClusters: 1, identityLinkFlags: 1, capitalFlags: 0 });
      const [flag, ...rest] = await flags();
      expect(rest).toHaveLength(0);
      expect(flag).toMatchObject({
        flag_type: "IDENTITY_LINK",
        holds_payouts: false,
        status: "OPEN",
      });
      expect([flag!.subject_user_id, ...flag!.related_user_ids].sort()).toEqual([a, b].sort());
    });

    it("links DEVICE plus IP, but neither weak signal alone", async () => {
      const [a, b, c, d, e, f] = await users(6);
      await upsertIdentitySignals(database.client, KEY, [
        signal(a!, "DEVICE", "device-aaaa-1111"),
        signal(b!, "DEVICE", "device-aaaa-1111"),
        signal(a!, "IP", "203.0.114.50"),
        signal(b!, "IP", "203.0.114.50"),
        // c, d share a device only; e, f share an IP only.
        signal(c!, "DEVICE", "device-solo-2222"),
        signal(d!, "DEVICE", "device-solo-2222"),
        signal(e!, "IP", "203.0.114.99"),
        signal(f!, "IP", "203.0.114.99"),
      ]);
      const result = await link([a!, b!, c!, d!, e!, f!]);
      expect(result.linkedClusters).toBe(1);
      const [flag] = await flags("IDENTITY_LINK");
      expect([flag!.subject_user_id, ...flag!.related_user_ids].sort()).toEqual([a, b].sort());
      expect(flag!.score).toBe(60);
    });

    it("joins users transitively across different strong signals into one cluster", async () => {
      const [a, b, c] = await users(3);
      await upsertIdentitySignals(database.client, KEY, [
        signal(a!, "PHONE", "94770000001"),
        signal(b!, "PHONE", "94770000001"),
        signal(b!, "PAYOUT_WALLET", "TWalletTransitive123"),
        signal(c!, "PAYOUT_WALLET", "TWalletTransitive123"),
      ]);
      // Seeding only c still finds the whole cluster.
      await link([c!]);
      const [flag, ...rest] = await flags("IDENTITY_LINK");
      expect(rest).toHaveLength(0);
      expect([flag!.subject_user_id, ...flag!.related_user_ids].sort()).toEqual([a, b, c].sort());
    });

    it("never skips a person-specific group: 250 users on one wallet form one cluster", async () => {
      const ring = await users(250);
      await upsertIdentitySignals(
        database.client,
        KEY,
        ring.map((id) => signal(id, "PAYOUT_WALLET", "TRingWallet0000000000001")),
      );
      // Three of them hold funded capital that exceeds the $2M cap together (3 x $1M).
      for (const id of ring.slice(0, 3))
        await plantFundedAccount(database.client, { userId: id, size: "1000000.00000000" }, T0);
      const result = await link(ring);
      expect(result).toMatchObject({
        clusters: 1,
        linkedClusters: 1,
        identityLinkFlags: 1,
        capitalFlags: 1,
        largestPersonSpecificGroup: 250,
        skippedWeakGroups: 0,
      });
      const [linkFlag] = await flags("IDENTITY_LINK");
      expect(linkFlag!.related_user_ids).toHaveLength(249);
      expect(linkFlag!.holds_payouts).toBe(false);
      const [capital] = await flags("LINKED_CAPITAL_LIMIT");
      expect(capital).toMatchObject({ holds_payouts: true, status: "OPEN" });
      expect(capital!.related_user_ids).toHaveLength(249);
      expect(capital!.evidence["totalFundedCapitalUsd"]).toBe("3000000.00000000");
    });

    it("skips (and counts) a weak-signal group above the cap, never pairing everyone behind it", async () => {
      const crowd = await users(IDENTITY_WEAK_SIGNAL_MAX_USERS + 1);
      await upsertIdentitySignals(
        database.client,
        KEY,
        crowd.flatMap((id) => [
          signal(id, "DEVICE", "shared-cafe-device"),
          signal(id, "IP", "203.0.114.77"),
        ]),
      );
      const result = await link(crowd);
      expect(result).toMatchObject({ linkedClusters: 0, skippedWeakGroups: 2 });
      expect(await flags()).toHaveLength(0);
      // Exactly at the cap the group is still informative.
      const atCap = await users(IDENTITY_WEAK_SIGNAL_MAX_USERS);
      await upsertIdentitySignals(
        database.client,
        KEY,
        atCap.flatMap((id) => [
          signal(id, "DEVICE", "family-device-0001"),
          signal(id, "IP", "203.0.114.78"),
        ]),
      );
      expect((await link(atCap)).linkedClusters).toBe(1);
    });

    it("is idempotent: re-running creates no new flag and never reopens a reviewed one", async () => {
      const [a, b] = await users(2);
      await upsertIdentitySignals(database.client, KEY, [
        signal(a!, "KYC_IDENTITY", "x|1990-01-01"),
        signal(b!, "KYC_IDENTITY", "x|1990-01-01"),
      ]);
      expect((await link([a!, b!])).identityLinkFlags).toBe(1);
      expect((await link([a!, b!])).identityLinkFlags).toBe(0);
      const admin = randomUUID();
      await database.client.query(
        `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
         VALUES($1,'r@fraud.test','r@fraud.test','Reviewer','SUPER_ADMIN','ACTIVE',$2,$2)`,
        [admin, T0],
      );
      await database.client.query(
        `UPDATE risk_flags SET status='CLEARED',reviewed_by_admin_id=$1,review_reason=$2,reviewed_at=$3,version=1`,
        [admin, "Same household, documented and acceptable", NOW],
      );
      expect((await link([a!, b!])).identityLinkFlags).toBe(0);
      expect(await flags()).toHaveLength(1);
    });

    describe("D-18 funded capital cap", () => {
      async function linkedPair() {
        const [a, b] = await users(2);
        await upsertIdentitySignals(database.client, KEY, [
          signal(a!, "KYC_IDENTITY", "pair|1990-01-01"),
          signal(b!, "KYC_IDENTITY", "pair|1990-01-01"),
        ]);
        return [a!, b!] as const;
      }

      it("does not flag exactly 2,000,000 but flags the smallest amount above it", async () => {
        const [a, b] = await linkedPair();
        await plantFundedAccount(database.client, { userId: a, size: "1000000" }, T0);
        await plantFundedAccount(database.client, { userId: b, size: "1000000" }, T0);
        expect((await link([a, b])).capitalFlags).toBe(0);
        await plantFundedAccount(database.client, { userId: b, size: "0.00000001" }, T0);
        const result = await link([a, b]);
        expect(result.capitalFlags).toBe(1);
        const [capital] = await flags("LINKED_CAPITAL_LIMIT");
        expect(capital).toMatchObject({ holds_payouts: true, score: 100 });
        expect(capital!.evidence["totalFundedCapitalUsd"]).toBe("2000000.00000001");
      });

      it("ignores FAILED and CLOSED funded accounts but counts every other status", async () => {
        const [a, b] = await linkedPair();
        await plantFundedAccount(
          database.client,
          { userId: a, size: "1500000", status: "FAILED" },
          T0,
        );
        await plantFundedAccount(
          database.client,
          { userId: a, size: "1500000", status: "CLOSED" },
          T0,
        );
        await plantFundedAccount(
          database.client,
          { userId: b, size: "1500000", status: "PAYOUT_LOCKED" },
          T0,
        );
        expect((await link([a, b])).capitalFlags).toBe(0);
        await plantFundedAccount(
          database.client,
          { userId: a, size: "600000", status: "HELD" },
          T0,
        );
        expect((await link([a, b])).capitalFlags).toBe(1);
      });

      it("applies the cap to a single, unlinked person too", async () => {
        const [solo] = await users(1);
        await plantFundedAccount(database.client, { userId: solo!, size: "2500000" }, T0);
        const result = await link([solo!]);
        expect(result).toMatchObject({ linkedClusters: 0, identityLinkFlags: 0, capitalFlags: 1 });
        const [capital] = await flags("LINKED_CAPITAL_LIMIT");
        expect(capital).toMatchObject({ holds_payouts: true, related_user_ids: [], score: 90 });
      });

      it("evidence holds ids, types and truncated hashes only", async () => {
        const [a, b] = await linkedPair();
        await link([a, b]);
        const [flag] = await flags("IDENTITY_LINK");
        const text = JSON.stringify(flag!.evidence);
        expect(text).not.toContain("pair|1990-01-01");
        expect(text).toMatch(/"hash":"[0-9a-f]{12}"/);
      });
    });

    it("never turns loopback, private or reserved IPs into signals", async () => {
      const [a, b] = await users(2);
      for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "100.64.1.1", "169.254.1.1"])
        for (const user of [a!, b!]) {
          await plantTraderSession(database.client, { userId: user, deviceId: null, ip, at: T0 });
          expect(normalizeIp(ip)).toBeNull();
        }
      await syncPlainIdentitySignals(database.client, KEY, { since: null });
      const rows = await database.client.query(
        "SELECT 1 FROM identity_signals WHERE signal_type='IP'",
        [],
      );
      expect(rows.rowCount).toBe(0);
      expect((await link([a!, b!])).linkedClusters).toBe(0);
    });

    it("syncs email aliases, devices and public IPs from sessions and links DEVICE + IP", async () => {
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      await plantUsers(
        database.client,
        [
          { id: ids[0]!, email: "john.doe+a@gmail.com" },
          { id: ids[1]!, email: "johndoe@gmail.com" },
          { id: ids[2]!, email: "someone.else@example.org" },
        ],
        T0,
      );
      await plantTraderSession(database.client, {
        userId: ids[1]!,
        deviceId: "laptop-0001",
        ip: "203.0.114.20",
        at: T0,
      });
      await plantTraderSession(database.client, {
        userId: ids[2]!,
        deviceId: "laptop-0001",
        ip: "203.0.114.20",
        at: T0,
      });
      const result = await syncPlainIdentitySignals(database.client, KEY, { since: null });
      expect(result.email).toBe(3);
      const outcome = await runIncrementalIdentityScan(
        database.client.pool,
        async (tx, since) => ({ ...(await syncPlainIdentitySignals(tx, KEY, { since })) }),
        { now: NOW },
      );
      expect(outcome.skipped).toBe(false);
      // ids[0] and ids[1] share the gmail alias (EMAIL, 70); ids[1] and ids[2] share DEVICE + IP (60).
      const [flag] = await flags("IDENTITY_LINK");
      expect([flag!.subject_user_id, ...flag!.related_user_ids].sort()).toEqual([...ids].sort());
      const watermarks = await database.client.query<{ scan_name: string }>(
        "SELECT scan_name FROM fraud_scan_state ORDER BY scan_name",
        [],
      );
      expect(watermarks.rows.map((row) => row.scan_name)).toEqual([
        "IDENTITY_LINKAGE",
        "IDENTITY_SIGNAL_SYNC",
      ]);
    });
  });

  describe("trade correlation (D-07, D-50 Standard)", () => {
    async function account(userId: string, purpose: "CHALLENGE" | "FUNDED" = "CHALLENGE") {
      const id = randomUUID();
      await plantTradingAccounts(database.client, [{ id, userId, purpose }], T0);
      return id;
    }
    const open = (
      accountId: string,
      side: "BUY" | "SELL",
      base: Date,
      seconds: number,
      volume = "1.00",
      symbol = "EURUSD",
    ) => ({
      accountId,
      symbol,
      side,
      volume,
      executedAt: at(base, seconds),
    });
    /** `count` matched trade pairs on one symbol: x opens at each hour, y follows `gap` seconds later. */
    const pairs = (
      x: string,
      y: string,
      base: Date,
      count: number,
      options: {
        gap?: number;
        sides?: readonly ["BUY" | "SELL", "BUY" | "SELL"];
        volumes?: readonly [string, string];
        symbol?: string;
        startHour?: number;
      } = {},
    ) => {
      const {
        gap = 30,
        sides = ["BUY", "SELL"],
        volumes = ["1.00", "1.00"],
        symbol = "EURUSD",
      } = options;
      return Array.from({ length: count }, (_, index) => {
        const opened = (options.startHour ?? 0) * 3_600 + index * 3_600;
        return [
          open(x, sides[0], base, opened, volumes[0], symbol),
          open(y, sides[1], base, opened + gap, volumes[1], symbol),
        ];
      }).flat();
    };
    const correlate = (previous: Date | null = null, now = NOW) =>
      withTransaction(database.client.pool, (tx) =>
        runTradeCorrelation(tx, { now, previousWatermark: previous }),
      );

    it("flags cross-person hedging at 3 matched pairs and holds payouts, with the D-50 evidence", async () => {
      const [u1, u2] = await users(2);
      const [a, b] = [await account(u1!), await account(u2!)];
      await plantExecutions(
        database.client,
        pairs(a, b, T0, 3, { gap: 30, volumes: ["1.00", "0.90"] }),
      );
      const result = await correlate();
      expect(result).toMatchObject({ flagsCreated: 1 });
      const [flag] = await flags();
      expect(flag).toMatchObject({
        flag_type: "CROSS_ACCOUNT_HEDGING",
        holds_payouts: true,
        status: "OPEN",
        score: 60,
      });
      expect([flag!.subject_user_id, ...flag!.related_user_ids].sort()).toEqual([u1, u2].sort());
      expect(flag!.evidence).toMatchObject({
        rule: "D-07/D-50",
        thresholds: {
          hedging: { windowSeconds: 60, volumeTolerance: "0.20", minMatchedPairs: 3 },
          copy: { windowSeconds: 10, volumeTolerance: "0.20", minMatchedPairs: 5 },
          lookbackDays: 30,
        },
        appliedRule: { windowSeconds: 60, volumeTolerance: "0.20", minMatchedPairs: 3 },
        matchedPairs: 3,
        identityLink: { linked: false },
      });
    });

    it("scores 5 points per matched pair above the threshold, capped at +20", async () => {
      const [u1, u2, u3, u4] = await users(4);
      const [a, b, c, d] = [
        await account(u1!),
        await account(u2!),
        await account(u3!),
        await account(u4!),
      ];
      await plantExecutions(database.client, [
        ...pairs(a, b, T0, 5, { symbol: "EURUSD" }),
        ...pairs(c, d, T0, 12, { symbol: "GBPUSD", startHour: 20 }),
      ]);
      expect((await correlate()).flagsCreated).toBe(2);
      const scores = (await flags()).map((flag) => flag.score).sort((x, y) => x - y);
      // 5 hedging pairs = 60 + 5 * (5 - 3); 12 pairs = 60 + min(20, 5 * 9).
      expect(scores).toEqual([70, 80]);
    });

    it("classifies copy trading across people (5 pairs) and own-account hedging (3 pairs), and ignores same-person same-direction", async () => {
      const [u1, u2, solo] = await users(3);
      const [a, b] = [await account(u1!), await account(u2!)];
      const [s1, s2, s3] = [await account(solo!), await account(solo!), await account(solo!)];
      await plantExecutions(database.client, [
        // u1 and u2 copy each other on GBPUSD (same direction, 8 s apart, 5 pairs)
        ...pairs(a, b, T0, 5, { gap: 8, sides: ["SELL", "SELL"], symbol: "GBPUSD" }),
        // solo hedges between own accounts s1 and s2 on USDJPY (3 pairs)
        ...pairs(s1, s2, T0, 3, {
          gap: 10,
          volumes: ["2.00", "2.00"],
          symbol: "USDJPY",
          startHour: 10,
        }),
        // solo runs one strategy on s1 and s3 in the same direction: allowed however often
        ...pairs(s1, s3, T0, 8, {
          gap: 5,
          sides: ["BUY", "BUY"],
          volumes: ["3.00", "3.00"],
          symbol: "XAUUSD",
          startHour: 30,
        }),
      ]);
      const result = await correlate();
      expect(result.flagsByType).toEqual({
        OWN_ACCOUNT_HEDGING: 1,
        CROSS_ACCOUNT_HEDGING: 0,
        CROSS_ACCOUNT_COPY: 1,
      });
      const all = await flags();
      expect(all.map((flag) => flag.flag_type).sort()).toEqual([
        "CROSS_ACCOUNT_COPY",
        "OWN_ACCOUNT_HEDGING",
      ]);
      const own = all.find((flag) => flag.flag_type === "OWN_ACCOUNT_HEDGING")!;
      expect(own.subject_user_id).toBe(solo);
      expect(own.related_user_ids).toEqual([]);
      const copy = all.find((flag) => flag.flag_type === "CROSS_ACCOUNT_COPY")!;
      expect(copy.evidence).toMatchObject({
        appliedRule: { windowSeconds: 10, volumeTolerance: "0.20", minMatchedPairs: 5 },
        matchedPairs: 5,
      });
    });

    it("includes exactly 60 s / 20% for hedging and 10 s / 20% for copying, and excludes just beyond either", async () => {
      const users12 = await users(12);
      const [
        hIn1,
        hIn2,
        hTime1,
        hTime2,
        hSize1,
        hSize2,
        cIn1,
        cIn2,
        cTime1,
        cTime2,
        cWide1,
        cWide2,
      ] = (await Promise.all(users12.map((user) => account(user)))) as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
      const late = (record: ReturnType<typeof open>, milliseconds: number) => ({
        ...record,
        executedAt: new Date(record.executedAt.getTime() + milliseconds),
      });
      await plantExecutions(database.client, [
        // hedging exactly on the boundary: 60 s and exactly 20% smaller -> matches (3 pairs)
        ...pairs(hIn1, hIn2, T0, 3, { gap: 60, volumes: ["1.00", "0.80"], symbol: "AUDUSD" }),
        // hedging 60.001 s apart -> outside
        ...pairs(hTime1, hTime2, T0, 3, { gap: 60, symbol: "NZDUSD" }).map((record, index) =>
          index % 2 === 1 ? late(record, 1) : record,
        ),
        // hedging 0.79999999 against 1.00 -> outside
        ...pairs(hSize1, hSize2, T0, 3, {
          gap: 5,
          volumes: ["1.00", "0.79999999"],
          symbol: "USDCAD",
        }),
        // copying exactly on the boundary: 10 s and exactly 20% smaller -> matches (5 pairs)
        ...pairs(cIn1, cIn2, T0, 5, {
          gap: 10,
          sides: ["BUY", "BUY"],
          volumes: ["1.00", "0.80"],
          symbol: "EURGBP",
        }),
        // copying 10.001 s apart -> outside
        ...pairs(cTime1, cTime2, T0, 5, { gap: 10, sides: ["BUY", "BUY"], symbol: "EURJPY" }).map(
          (record, index) => (index % 2 === 1 ? late(record, 1) : record),
        ),
        // the same side 30 s apart is inside the hedging window but NOT the copy window -> outside
        ...pairs(cWide1, cWide2, T0, 8, { gap: 30, sides: ["SELL", "SELL"], symbol: "CHFJPY" }),
      ]);
      const result = await correlate();
      expect(result.flagsByType).toEqual({
        OWN_ACCOUNT_HEDGING: 0,
        CROSS_ACCOUNT_HEDGING: 1,
        CROSS_ACCOUNT_COPY: 1,
      });
      const flagged = (await flags()).map((flag) => [flag.flag_type, flag.evidence["accountA"]]);
      expect(flagged).toHaveLength(2);
      const accountsInFlags = (await flags()).flatMap((flag) => [
        flag.evidence["accountA"],
        flag.evidence["accountB"],
      ]);
      expect(accountsInFlags.sort()).toEqual([hIn1, hIn2, cIn1, cIn2].sort());
    });

    it("needs 3 matched hedging pairs or 5 copy pairs, counts only opening executions, and stays inside 30 days", async () => {
      const [u1, u2, u3, u4, u5, u6, u7, u8] = await users(8);
      const [a, b, c, d, e, f, g, h] = [
        await account(u1!),
        await account(u2!),
        await account(u3!),
        await account(u4!),
        await account(u5!),
        await account(u6!),
        await account(u7!),
        await account(u8!),
      ];
      const old = at(NOW, -31 * 86_400);
      const closing = (records: ReturnType<typeof open>[]) =>
        records.map((record) => ({ ...record, executionType: "CLOSE" as const }));
      await plantExecutions(database.client, [
        // hedging: two pairs are not enough
        ...pairs(a, b, T0, 2, { symbol: "EURUSD" }),
        // copying: four pairs are not enough
        ...pairs(e, f, T0, 4, { gap: 4, sides: ["BUY", "BUY"], symbol: "GBPUSD" }),
        // closing executions never count, however many
        ...closing(pairs(c, d, T0, 6, { symbol: "USDJPY" })),
        // two in-window pairs and a third 31 days old: the old one does not count
        ...pairs(g, h, T0, 2, { symbol: "XAUUSD" }),
        ...pairs(g, h, old, 1, { symbol: "XAUUSD" }),
      ]);
      expect((await correlate()).flagsCreated).toBe(0);
      // the third hedging pair and the fifth copy pair reach their thresholds
      await plantExecutions(database.client, [
        ...pairs(a, b, T0, 1, { symbol: "EURUSD", startHour: 20 }),
        ...pairs(e, f, T0, 1, { gap: 4, sides: ["BUY", "BUY"], symbol: "GBPUSD", startHour: 20 }),
      ]);
      const result = await correlate();
      expect(result.flagsByType).toEqual({
        OWN_ACCOUNT_HEDGING: 0,
        CROSS_ACCOUNT_HEDGING: 1,
        CROSS_ACCOUNT_COPY: 1,
      });
    });

    it("a first scan over the whole window carries only pairs that can reach a threshold into the second phase", async () => {
      const [u1, u2, u3, u4, u5, u6, u7, u8] = await users(8);
      const [a, b, c, d, e, f, g, h] = [
        await account(u1!),
        await account(u2!),
        await account(u3!),
        await account(u4!),
        await account(u5!),
        await account(u6!),
        await account(u7!),
        await account(u8!),
      ];
      await plantExecutions(database.client, [
        // a and b: three hedging pairs, flagged
        ...pairs(a, b, T0, 3, { gap: 30, symbol: "EURUSD" }),
        // a and c: a single coincidence, never a pair candidate
        ...pairs(a, c, T0, 1, { gap: 30, symbol: "GBPUSD", startHour: 20 }),
        // c and d: coincide once; d has other trades matching only the one trade of c
        open(c, "BUY", T0, 90_000, "1.00", "USDJPY"),
        open(d, "SELL", T0, 90_010, "1.00", "USDJPY"),
        open(d, "SELL", T0, 90_020, "1.00", "USDJPY"),
        open(d, "SELL", T0, 90_030, "1.00", "USDJPY"),
        // e and f: four copy pairs, one short of the copy threshold
        ...pairs(e, f, T0, 4, { gap: 4, sides: ["BUY", "BUY"], symbol: "AUDUSD", startHour: 30 }),
        // g and h: two hedging pairs and two copy pairs. Four distinct trades in all, but neither
        // kind reaches its threshold, so the pair must not become a candidate.
        ...pairs(g, h, T0, 2, { gap: 30, symbol: "NZDUSD", startHour: 40 }),
        ...pairs(g, h, T0, 2, { gap: 4, sides: ["BUY", "BUY"], symbol: "NZDUSD", startHour: 50 }),
      ]);
      const first = await correlate();
      expect(first).toMatchObject({ candidatePairs: 1, flagsCreated: 1 });
      expect((await flags()).map((flag) => flag.flag_type)).toEqual(["CROSS_ACCOUNT_HEDGING"]);
      // The incremental path (a watermark inside the window) reaches the same flags.
      const second = await correlate(at(T0, -3_600));
      expect(second.flagsCreated).toBe(0);
      expect(await flags()).toHaveLength(1);
    });

    it("one trade matched against many still counts once", async () => {
      const [u1, u2] = await users(2);
      const [a, b] = [await account(u1!), await account(u2!)];
      await plantExecutions(database.client, [
        open(a, "BUY", T0, 0),
        open(b, "SELL", T0, 10),
        open(b, "SELL", T0, 20),
        open(b, "SELL", T0, 30),
        open(b, "SELL", T0, 40),
        open(b, "SELL", T0, 50),
      ]);
      expect((await correlate()).flagsCreated).toBe(0);
    });

    it("is incremental and idempotent; a cleared flag is not reopened, new matches make a new flag", async () => {
      const [u1, u2] = await users(2);
      const [a, b] = [await account(u1!), await account(u2!)];
      await plantExecutions(database.client, pairs(a, b, T0, 3, { gap: 5 }));
      const first = await runIncrementalTradeCorrelation(database.client.pool, { now: NOW });
      expect(first).toMatchObject({ skipped: false, flagsCreated: 1 });
      const again = await runIncrementalTradeCorrelation(database.client.pool, {
        now: at(NOW, 60),
      });
      expect(again).toMatchObject({ skipped: false, flagsCreated: 0 });
      expect(await flags()).toHaveLength(1);
      // Admin clears it.
      const admin = randomUUID();
      await database.client.query(
        `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
         VALUES($1,'r2@fraud.test','r2@fraud.test','Reviewer','SUPER_ADMIN','ACTIVE',$2,$2)`,
        [admin, T0],
      );
      await database.client.query(
        `UPDATE risk_flags SET status='CLEARED',reviewed_by_admin_id=$1,review_reason=$2,reviewed_at=$3,version=1`,
        [admin, "Reviewed the evidence; coincidence documented", NOW],
      );
      // Full re-scan over the same evidence: nothing new.
      expect((await correlate(null, at(NOW, 120))).flagsCreated).toBe(0);
      // One or two genuinely new matches are not enough ...
      await plantExecutions(database.client, pairs(a, b, T0, 1, { gap: 5, startHour: 24 }));
      expect((await correlate(null, at(NOW, 180))).flagsCreated).toBe(0);
      await plantExecutions(database.client, pairs(a, b, T0, 1, { gap: 5, startHour: 30 }));
      expect((await correlate(null, at(NOW, 210))).flagsCreated).toBe(0);
      // ... a third new match creates a new flag, even though the first one was cleared.
      await plantExecutions(database.client, pairs(a, b, T0, 1, { gap: 5, startHour: 40 }));
      expect((await correlate(null, at(NOW, 240))).flagsCreated).toBe(1);
      const all = await flags();
      expect(all.map((flag) => flag.status)).toEqual(["CLEARED", "OPEN"]);
    });

    it("notes an identity link between the two people and scores it higher", async () => {
      const [u1, u2, u3, u4] = await users(4);
      const [a, b, c, d] = [
        await account(u1!),
        await account(u2!),
        await account(u3!),
        await account(u4!),
      ];
      await upsertIdentitySignals(database.client, KEY, [
        signal(u1!, "KYC_IDENTITY", "same|1990-01-01"),
        signal(u2!, "KYC_IDENTITY", "same|1990-01-01"),
      ]);
      // (c, d) trade a day later than (a, b), so the two groups never overlap in time.
      await plantExecutions(database.client, [
        ...pairs(a, b, T0, 3, { gap: 5 }),
        ...pairs(c, d, at(T0, 100_000), 3, { gap: 5 }),
      ]);
      expect((await correlate()).flagsCreated).toBe(2);
      const all = await flags();
      const linked = all.find(
        (flag) => flag.related_user_ids.includes(u2!) || flag.subject_user_id === u2,
      )!;
      const unlinked = all.find((flag) => flag !== linked)!;
      expect(linked.evidence["identityLink"]).toMatchObject({ linked: true, score: 100 });
      expect(linked.score).toBe(80);
      expect(unlinked.score).toBe(60);
    });

    it("scans one user's accounts on demand", async () => {
      const [u1, u2, u3, u4] = await users(4);
      const [a, b, c, d] = [
        await account(u1!),
        await account(u2!),
        await account(u3!),
        await account(u4!),
      ];
      await plantExecutions(database.client, [
        ...pairs(a, b, T0, 3, { gap: 5, symbol: "EURUSD" }),
        ...pairs(c, d, T0, 3, { gap: 5, symbol: "GBPJPY" }),
      ]);
      const result = await withTransaction(database.client.pool, (tx) =>
        scanUserTradeCorrelation(tx, u1!, NOW),
      );
      expect(result.flagsCreated).toBe(1);
      const [flag] = await flags();
      expect([flag!.subject_user_id, ...flag!.related_user_ids].sort()).toEqual([u1, u2].sort());
    });

    it("skips a concurrent periodic run instead of racing it", async () => {
      const holder = await database.client.pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT pg_advisory_xact_lock(hashtext('prop-venturas:fraud:TRADE_CORRELATION'))",
        );
        const outcome = await runIncrementalTradeCorrelation(database.client.pool, { now: NOW });
        expect(outcome).toEqual({ skipped: true, reason: "ALREADY_RUNNING" });
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });
  });
});
