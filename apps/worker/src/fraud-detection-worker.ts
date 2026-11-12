import {
  runIncrementalTradeCorrelation,
  type DatabaseClient,
  type FraudScanOutcome,
  type CorrelationScanResult,
} from "@propfirm/database";
import { internalServiceAuthorization } from "@propfirm/shared/auth";
import { InFlightTracker } from "./in-flight.js";

/**
 * F-01/F-02: how often the periodic fraud scans run. The thresholds they apply are founder
 * decisions kept in code (D-18, D-37..D-39); only the cadence is operational.
 */
export const FRAUD_DETECTION_INTERVAL_MILLISECONDS = 300_000;

/** The identity scan decrypts and indexes changed KYC and payout rows, so it gets longer than the
 * shared 2 s internal-call default, yet stays inside the Worker's shutdown budget. */
export const FRAUD_IDENTITY_SCAN_TIMEOUT_MILLISECONDS = 15_000;

interface IdentityScanResponse {
  readonly data: Readonly<{
    skipped?: boolean;
    sync?: Readonly<Record<string, number>>;
    linkage?: Readonly<Record<string, number>>;
  }>;
}

type TradeCorrelation = (
  pool: DatabaseClient["pool"],
) => Promise<FraudScanOutcome<CorrelationScanResult>>;

/**
 * Runs the periodic fraud detectors. Identity linkage needs the API's keys (KYC and payout
 * wallets are encrypted), so it is requested through the internal route; trade correlation reads
 * plain trade rows and runs here. Identity runs first so correlation can weigh linked accounts.
 * Each step fails on its own: a failing identity scan never stops correlation, and the next tick
 * retries both. Flags only ever hold payouts through the release gate; nothing here moves money.
 * Logs carry counts and error names only.
 */
export class FraudDetectionWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #stopping = false;
  readonly #inFlight = new InFlightTracker();

  constructor(
    private readonly database: Pick<DatabaseClient, "pool">,
    private readonly apiBaseUrl: string,
    private readonly authSecret: string,
    private readonly timeoutMilliseconds: number,
    private readonly intervalMilliseconds = FRAUD_DETECTION_INTERVAL_MILLISECONDS,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly correlate: TradeCorrelation = (pool) => runIncrementalTradeCorrelation(pool),
  ) {}

  /** R-09: set by `startLoop`; called after each completed run. */
  onTick: () => void = () => undefined;

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopping = false;
    void this.runOnce();
    this.#timer = setInterval(() => void this.runOnce(), this.intervalMilliseconds);
  }

  /** R-03: stops scheduling and resolves once a running scan has finished. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#inFlight.drain();
  }

  runOnce(): Promise<void> {
    return this.#inFlight.track(this.#runOnce());
  }

  async #runOnce(): Promise<void> {
    if (this.#running || this.#stopping) return;
    this.#running = true;
    try {
      await this.#identityScan();
      if (this.#stopping) return;
      // R-09: the loop ticks only when the database-local correlation succeeded; the identity
      // scan is a remote API call and may fail without making this replica unhealthy.
      if (await this.#tradeCorrelation()) this.onTick();
    } finally {
      this.#running = false;
    }
  }

  async #identityScan(): Promise<boolean> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMilliseconds);
    try {
      const response = await this.fetchImplementation(
        `${this.apiBaseUrl}/internal/fraud/identity-scan`,
        {
          method: "POST",
          headers: { authorization: internalServiceAuthorization(this.authSecret) },
          signal: controller.signal,
        },
      );
      if (!response.ok) throw new Error(`Identity scan failed with HTTP ${response.status}`);
      const result = (await response.json()) as IdentityScanResponse;
      console.info(
        JSON.stringify({
          event: "fraud_identity_scan_completed",
          skipped: result.data.skipped === true,
          ...result.data.linkage,
          ...(result.data.sync === undefined
            ? {}
            : { decryptFailures: result.data.sync["decryptFailures"] ?? 0 }),
        }),
      );
      return true;
    } catch (error: unknown) {
      console.error(
        JSON.stringify({
          event: "fraud_identity_scan_failed",
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async #tradeCorrelation(): Promise<boolean> {
    try {
      const outcome = await this.correlate(this.database.pool);
      console.info(
        JSON.stringify({
          event: "fraud_trade_correlation_completed",
          ...(outcome.skipped
            ? { skipped: true, reason: outcome.reason }
            : {
                skipped: false,
                candidatePairs: outcome.candidatePairs,
                matchesEvaluated: outcome.matchesEvaluated,
                flagsCreated: outcome.flagsCreated,
                matchRowsTruncated: outcome.matchRowsTruncated,
              }),
        }),
      );
      return true;
    } catch (error: unknown) {
      console.error(
        JSON.stringify({
          event: "fraud_trade_correlation_failed",
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
      return false;
    }
  }
}
