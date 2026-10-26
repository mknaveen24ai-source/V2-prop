import type { Pool } from "pg";
import { withTransaction, type DatabaseTransaction } from "../../transactions/index.js";
import { FRAUD_SCAN_OVERLAP_SECONDS } from "./constants.js";
import {
  databaseNow,
  readFraudScanWatermark,
  tryFraudScanLock,
  writeFraudScanWatermark,
  type FraudExecutor,
} from "./executor.js";
import {
  listLinkageSeedUsers,
  recordIdentityLinkageFlags,
  type IdentityLinkageResult,
} from "./identity-linkage.js";
import { runTradeCorrelation, type CorrelationScanResult } from "./trade-correlation.js";

/** How long a synchronous (pre-approval) scan waits for a running periodic scan of the same
 * detector before giving up. The approval is refused rather than approved unscanned. */
const SYNCHRONOUS_LOCK_TIMEOUT_MS = 20_000;

export type FraudScanOutcome<Result> =
  | ({ readonly skipped: false } & Result)
  | { readonly skipped: true; readonly reason: "ALREADY_RUNNING" };

function since(previous: Date | null): Date | null {
  return previous === null
    ? null
    : new Date(previous.getTime() - FRAUD_SCAN_OVERLAP_SECONDS * 1_000);
}

/** Periodic F-02 scan: take the detector lock (skip if another run holds it), correlate trades
 * since the previous watermark, then advance the watermark in the same transaction. */
export async function runIncrementalTradeCorrelation(
  pool: Pool,
  options: { readonly now?: Date } = {},
): Promise<FraudScanOutcome<CorrelationScanResult>> {
  return withTransaction(pool, async (transaction) => {
    if (!(await tryFraudScanLock(transaction, "TRADE_CORRELATION", false)))
      return { skipped: true, reason: "ALREADY_RUNNING" } as const;
    const startedAt = options.now ?? (await databaseNow(transaction));
    const previous = await readFraudScanWatermark(transaction, "TRADE_CORRELATION");
    const result = await runTradeCorrelation(transaction, {
      now: startedAt,
      previousWatermark: previous,
    });
    await writeFraudScanWatermark(transaction, "TRADE_CORRELATION", {
      watermarkAt: startedAt,
      startedAt,
      completedAt: options.now ?? (await databaseNow(transaction)),
      stats: { ...result },
    });
    return { skipped: false, ...result } as const;
  });
}

/** Trade correlation limited to one user's accounts over the whole lookback window, for the
 * synchronous check before a payout step. Runs in the caller's transaction. */
export async function scanUserTradeCorrelation(
  transaction: FraudExecutor,
  userId: string,
  now: Date,
): Promise<CorrelationScanResult> {
  await transaction.query(`SET LOCAL lock_timeout = ${SYNCHRONOUS_LOCK_TIMEOUT_MS}`, []);
  await tryFraudScanLock(transaction, "TRADE_CORRELATION", true);
  const accounts = await transaction.query<{ id: string }>(
    "SELECT id::text FROM trading_accounts WHERE user_id=$1",
    [userId],
  );
  if (accounts.rows.length === 0)
    return Object.freeze({
      candidatePairs: 0,
      matchesEvaluated: 0,
      flagsCreated: 0,
      flagsByType: Object.freeze({
        OWN_ACCOUNT_HEDGING: 0,
        CROSS_ACCOUNT_HEDGING: 0,
        CROSS_ACCOUNT_COPY: 0,
      }),
      matchRowsTruncated: false,
    });
  return runTradeCorrelation(transaction, {
    now,
    previousWatermark: null,
    accountIds: accounts.rows.map((row) => row.id),
  });
}

export interface IdentityScanResult {
  readonly sync: Readonly<Record<string, number>>;
  readonly linkage: IdentityLinkageResult;
}

/**
 * Periodic F-01 scan. `sync` observes the signals changed since `since` (the API supplies it
 * because KYC and payout wallets need decryption); linkage then clusters every user whose
 * signals or funded capital changed since the previous linkage watermark.
 */
export async function runIncrementalIdentityScan(
  pool: Pool,
  sync: (transaction: DatabaseTransaction, since: Date | null) => Promise<Record<string, number>>,
  options: { readonly now?: Date } = {},
): Promise<FraudScanOutcome<IdentityScanResult>> {
  return withTransaction(pool, async (transaction) => {
    if (!(await tryFraudScanLock(transaction, "IDENTITY", false)))
      return { skipped: true, reason: "ALREADY_RUNNING" } as const;
    const startedAt = options.now ?? (await databaseNow(transaction));
    const syncWatermark = await readFraudScanWatermark(transaction, "IDENTITY_SIGNAL_SYNC");
    const syncStats = await sync(transaction, since(syncWatermark));
    await writeFraudScanWatermark(transaction, "IDENTITY_SIGNAL_SYNC", {
      watermarkAt: startedAt,
      startedAt,
      completedAt: options.now ?? (await databaseNow(transaction)),
      stats: syncStats,
    });
    const linkageWatermark = await readFraudScanWatermark(transaction, "IDENTITY_LINKAGE");
    const seeds = await listLinkageSeedUsers(transaction, since(linkageWatermark));
    const linkage = await recordIdentityLinkageFlags(transaction, seeds, startedAt);
    await writeFraudScanWatermark(transaction, "IDENTITY_LINKAGE", {
      watermarkAt: startedAt,
      startedAt,
      completedAt: options.now ?? (await databaseNow(transaction)),
      stats: { seeds: seeds.length, ...linkage },
    });
    return { skipped: false, sync: syncStats, linkage } as const;
  });
}

/** Identity signals and linkage for one user, in the caller's transaction (pre-approval scan). */
export async function scanUserIdentity(
  transaction: FraudExecutor,
  userId: string,
  now: Date,
  syncUser: (userId: string) => Promise<Record<string, number>>,
): Promise<IdentityLinkageResult> {
  await transaction.query(`SET LOCAL lock_timeout = ${SYNCHRONOUS_LOCK_TIMEOUT_MS}`, []);
  await tryFraudScanLock(transaction, "IDENTITY", true);
  await syncUser(userId);
  return recordIdentityLinkageFlags(transaction, [userId], now);
}
