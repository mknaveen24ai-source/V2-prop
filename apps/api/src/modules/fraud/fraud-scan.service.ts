import { Injectable, Logger } from "@nestjs/common";
import {
  runIncrementalIdentityScan,
  scanUserIdentity,
  scanUserTradeCorrelation,
  withTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { RiskFlagError } from "./fraud.errors.js";
import { IdentitySignalSync } from "./identity-signal-sync.js";

/**
 * F-01/F-02 scans that need the API's keys. The periodic identity scan is triggered by the
 * Worker through an internal route; the per-user scan runs synchronously before a payout step.
 */
@Injectable()
export class FraudScanService {
  readonly #logger = new Logger(FraudScanService.name);
  readonly #sync: IdentitySignalSync;

  /** Built by a factory provider (`FraudModule`), so the optional sync is not a DI token. */
  constructor(
    private readonly clients: Pick<RuntimeClients, "database">,
    sync?: IdentitySignalSync,
  ) {
    this.#sync = sync ?? new IdentitySignalSync();
  }

  /** Incremental signal sync plus linkage for every user whose signals or capital changed. */
  runIdentityScan(now?: Date) {
    return runIncrementalIdentityScan(
      this.clients.database.pool,
      (transaction, since) => this.#sync.sync(transaction, { since }),
      now === undefined ? {} : { now },
    );
  }

  /**
   * Signals, linkage, funded-capital cap and trade correlation for one user, in one committed
   * transaction, so the flags exist (and are visible to the release gate) before the payout step
   * runs. Fails closed: any failure, including a lock timeout behind a running periodic scan,
   * refuses the step rather than approving unscanned.
   */
  async scanUser(userId: string, now = new Date()) {
    try {
      return await withTransaction(this.clients.database.pool, async (transaction) => {
        const identity = await scanUserIdentity(transaction, userId, now, (id) =>
          this.#sync.sync(transaction, { since: null, userId: id }),
        );
        const trading = await scanUserTradeCorrelation(transaction, userId, now);
        return Object.freeze({ identity, trading });
      });
    } catch (error: unknown) {
      this.#logger.error(
        JSON.stringify({
          event: "FRAUD_USER_SCAN_FAILED",
          errorName: error instanceof Error ? error.name : "UnknownError",
          errorCode: (error as { code?: unknown }).code ?? null,
        }),
      );
      throw new RiskFlagError(
        "RISK_FLAG_SCAN_UNAVAILABLE",
        "Fraud checks could not be completed; try again shortly",
      );
    }
  }

  /** The synchronous check before an Admin payout APPROVE, MARK_PROCESSING or PAID. */
  async scanForPayout(payoutId: string, now = new Date()) {
    const payout = await this.clients.database.query<{ user_id: string } & QueryResultRow>(
      "SELECT user_id FROM payout_requests WHERE id=$1",
      [payoutId],
    );
    const userId = payout.rows[0]?.user_id;
    // Unknown payouts fall through to the payout service's own PAYOUT_NOT_FOUND.
    if (userId === undefined) return undefined;
    return this.scanUser(userId, now);
  }
}
