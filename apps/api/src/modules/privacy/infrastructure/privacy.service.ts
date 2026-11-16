import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import {
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import { buildExportEntries } from "./data-export-builder.js";
import { ExportCipher } from "./export-encryption.js";
import { clearEndedSessionNetworkData } from "./session-network-retention.js";
import { createZip } from "./zip-writer.js";

/** L-02 (D-46): an export link lives at most this long after the file is ready. */
export const EXPORT_LIFETIME_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
const MAX_BUILD_ATTEMPTS = 3;
const STALE_PROCESSING_MILLISECONDS = 15 * 60 * 1000;
const BATCH_LIMIT = 5;
const LIST_LIMIT = 100;
const ERASURE_BLANK_TEXT = "[erased]";
const EXPORT_FILE_NAME = /^[0-9a-f]{32}\.zip\.enc$/;

/**
 * D-55: the funded-account payout eligibility the payout service already computes. Erasure reuses
 * it instead of repeating the money rule: an ACTIVE funded account with a positive eligible gross
 * still holds profit the trader has not taken.
 */
export interface FundedProfitEligibility {
  eligibility(
    userId: string,
    fundedAccountId: string,
    now: Date,
  ): Promise<{ readonly eligibleGrossAmount: string }>;
}

export interface PrivacyRequestContext {
  readonly ip?: string | undefined;
  readonly userAgent?: string | undefined;
  readonly sessionId?: string | undefined;
}

export interface PrivacyBatchResult {
  readonly exportsBuilt: number;
  readonly exportsRetried: number;
  readonly exportsFailed: number;
  readonly exportsExpired: number;
  readonly kycPurged: number;
  readonly kycPurgeFailed: number;
  /** D-84: ended trader sessions whose address, device id and user agent were cleared. */
  readonly sessionNetworkDataCleared: number;
  /** 1 when that step failed in this run (the error name is logged, no personal data). */
  readonly sessionNetworkClearFailed: number;
}

interface ExportRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly status: string;
  readonly requested_at: Date;
  readonly ready_at: Date | null;
  readonly expires_at: Date | null;
  readonly storage_file_name: string | null;
  readonly encrypted_sha256: string | null;
  readonly failure_code: string | null;
  readonly download_count: number;
}

interface ErasureRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly display_number: string;
  readonly user_status: string;
  readonly requested_by: string;
  readonly request_note: string | null;
  readonly status: string;
  readonly requested_at: Date;
  readonly reviewed_by_admin_id: string | null;
  readonly review_reason: string | null;
  readonly reviewed_at: Date | null;
  readonly executed_by_admin_id: string | null;
  readonly completed_at: Date | null;
  readonly summary: Record<string, unknown>;
  readonly financial_retention_until: string | null;
  readonly kyc_retention_until: string | null;
  readonly kyc_files_deleted_at: Date | null;
}

interface ErasureChecks extends QueryResultRow {
  readonly open_payouts: number;
  readonly open_positions: number;
  readonly working_orders: number;
  readonly active_funded_accounts: number;
  readonly active_trading_accounts: number;
}

const ERASURE_SELECT = `SELECT request.id, request.user_id, users.display_number::text AS display_number,
       users.status AS user_status, request.requested_by, request.request_note, request.status,
       request.requested_at, request.reviewed_by_admin_id, request.review_reason, request.reviewed_at,
       request.executed_by_admin_id, request.completed_at, request.summary,
       request.financial_retention_until::text AS financial_retention_until,
       request.kyc_retention_until::text AS kyc_retention_until, request.kyc_files_deleted_at
  FROM data_erasure_requests request JOIN users ON users.id = request.user_id`;

function exportDto(row: ExportRow) {
  return Object.freeze({
    id: row.id,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    readyAt: row.ready_at?.toISOString() ?? null,
    expiresAt: row.expires_at?.toISOString() ?? null,
    downloadCount: row.download_count,
    failureCode: row.failure_code,
  });
}

/** The database function raises `CODE: message`; surface just the stable code. */
function privacyError(error: unknown): never {
  const message = error instanceof Error ? error.message : "";
  const code = /^(PRIVACY_[A-Z_]+):/.exec(message)?.[1];
  if (code !== undefined) throw new Error(code);
  throw error;
}

async function securityEvent(
  transaction: DatabaseTransaction,
  input: {
    readonly userId: string;
    readonly eventType: string;
    readonly at: Date;
    readonly context: PrivacyRequestContext;
    readonly metadata?: Readonly<Record<string, unknown>>;
  },
): Promise<void> {
  const ip =
    input.context.ip !== undefined && isIP(input.context.ip) !== 0 ? input.context.ip : null;
  await transaction.query(
    `INSERT INTO security_events
       (id,principal_type,principal_id,session_id,event_type,ip,user_agent,success,metadata,created_at)
     VALUES ($1,'TRADER',$2,$3,$4,$5::inet,$6,true,$7::jsonb,$8)`,
    [
      randomUUID(),
      input.userId,
      input.context.sessionId ?? null,
      input.eventType,
      ip,
      input.context.userAgent?.slice(0, 512) ?? null,
      JSON.stringify(input.metadata ?? {}),
      input.at,
    ],
  );
}

/**
 * L-02 / G-02: personal-data export (D-46), erasure workflow (D-11, D-33) and the retention jobs.
 * The API owns it because it holds the export and KYC keys and writes the export files. The
 * Worker only triggers `processBatch`.
 */
export class PrivacyService {
  readonly #exportCipher: ExportCipher;
  readonly #kycCipher: FieldCipher;
  readonly #payoutCipher: FieldCipher;
  readonly #exportRoot: string;
  readonly #kycRoot: string;

  constructor(
    private readonly database: DatabaseClient,
    config: ApiConfig = loadApiConfig(),
    private readonly now: () => Date = () => new Date(),
    private readonly profit?: FundedProfitEligibility,
  ) {
    this.#exportCipher = new ExportCipher(config.dataProtection.dsarExport.keyring);
    this.#kycCipher = new FieldCipher(config.dataProtection.kyc.keyring, "base64");
    this.#payoutCipher = new FieldCipher(
      config.dataProtection.payoutDestination.keyring,
      "base64url",
    );
    this.#exportRoot = config.dataProtection.dsarExport.storageRoot;
    this.#kycRoot = config.dataProtection.kyc.storageRoot;
  }

  // ---- Trader: personal-data export -----------------------------------------------------------

  /** One export at a time; asking again while one is queued returns that one. */
  async requestExport(userId: string, context: PrivacyRequestContext) {
    return withTransaction(this.database.pool, async (transaction) => {
      const at = this.now();
      const user = await transaction.query<{ status: string } & QueryResultRow>(
        "SELECT status FROM users WHERE id=$1 FOR UPDATE",
        [userId],
      );
      if (user.rows[0] === undefined || user.rows[0].status === "ERASED")
        throw new Error("DATA_EXPORT_NOT_FOUND");
      const existing = await transaction.query<ExportRow>(
        `SELECT id,user_id,status,requested_at,ready_at,expires_at,storage_file_name,encrypted_sha256,
                failure_code,download_count
           FROM data_export_requests
          WHERE user_id=$1 AND (status IN ('REQUESTED','PROCESSING')
                                OR (status='READY' AND expires_at > $2))
          ORDER BY requested_at DESC LIMIT 1`,
        [userId, at],
      );
      const current = existing.rows[0];
      if (current?.status === "READY") throw new Error("DATA_EXPORT_ALREADY_READY");
      if (current !== undefined) return exportDto(current);
      const id = randomUUID();
      await transaction.query(
        `INSERT INTO data_export_requests(id,user_id,status,requested_at,updated_at)
         VALUES ($1,$2,'REQUESTED',$3,$3)`,
        [id, userId, at],
      );
      await securityEvent(transaction, {
        userId,
        eventType: "DATA_EXPORT_REQUESTED",
        at,
        context,
        metadata: { exportId: id },
      });
      return Object.freeze({
        id,
        status: "REQUESTED",
        requestedAt: at.toISOString(),
        readyAt: null,
        expiresAt: null,
        downloadCount: 0,
        failureCode: null,
      });
    });
  }

  async listExports(userId: string) {
    const result = await this.database.query<ExportRow>(
      `SELECT id,user_id,status,requested_at,ready_at,expires_at,storage_file_name,encrypted_sha256,
              failure_code,download_count
         FROM data_export_requests WHERE user_id=$1 ORDER BY requested_at DESC, id LIMIT ${LIST_LIMIT}`,
      [userId],
    );
    return Object.freeze(result.rows.map(exportDto));
  }

  /** The owner's logged-in download: ready, not expired, decrypts and matches its digest. */
  async downloadExport(userId: string, exportId: string, context: PrivacyRequestContext) {
    const at = this.now();
    const result = await this.database.query<ExportRow>(
      `SELECT id,user_id,status,requested_at,ready_at,expires_at,storage_file_name,encrypted_sha256,
              failure_code,download_count
         FROM data_export_requests WHERE id=$1 AND user_id=$2`,
      [exportId, userId],
    );
    const row = result.rows[0];
    // Another trader's export is indistinguishable from none.
    if (row === undefined) throw new Error("DATA_EXPORT_NOT_FOUND");
    if (row.status === "EXPIRED" || (row.status === "READY" && row.expires_at! <= at))
      throw new Error("DATA_EXPORT_EXPIRED");
    if (row.status !== "READY") throw new Error("DATA_EXPORT_NOT_READY");
    if (
      row.storage_file_name === null ||
      !EXPORT_FILE_NAME.test(row.storage_file_name) ||
      row.encrypted_sha256 === null
    )
      throw new Error("DATA_EXPORT_UNAVAILABLE");
    let encrypted: Buffer;
    try {
      encrypted = await readFile(path.join(this.#exportRoot, row.storage_file_name));
    } catch {
      throw new Error("DATA_EXPORT_UNAVAILABLE");
    }
    if (createHash("sha256").update(encrypted).digest("hex") !== row.encrypted_sha256)
      throw new Error("DATA_EXPORT_UNAVAILABLE");
    let bytes: Buffer;
    try {
      bytes = this.#exportCipher.decrypt(encrypted, `${row.id}:${row.user_id}`);
    } catch {
      throw new Error("DATA_EXPORT_UNAVAILABLE");
    }
    await withTransaction(this.database.pool, async (transaction) => {
      await transaction.query(
        `UPDATE data_export_requests
            SET download_count=download_count+1,last_downloaded_at=$2,updated_at=$2,version=version+1
          WHERE id=$1`,
        [row.id, at],
      );
      await securityEvent(transaction, {
        userId,
        eventType: "DATA_EXPORT_DOWNLOADED",
        at,
        context,
        metadata: { exportId: row.id },
      });
    });
    return Object.freeze({
      bytes,
      fileName: `prop-venturas-data-export-${at.toISOString().slice(0, 10)}.zip`,
    });
  }

  /** Admin view: status and counters only. Admins never download a trader's export. */
  async listExportsForAdmin() {
    const result = await this.database.query<
      ExportRow & { display_number: string } & QueryResultRow
    >(
      `SELECT request.id,request.user_id,users.display_number::text AS display_number,request.status,
              request.requested_at,request.ready_at,request.expires_at,request.storage_file_name,
              request.encrypted_sha256,request.failure_code,request.download_count
         FROM data_export_requests request JOIN users ON users.id=request.user_id
        ORDER BY request.requested_at DESC, request.id LIMIT ${LIST_LIMIT}`,
      [],
    );
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          ...exportDto(row),
          userId: row.user_id,
          displayNumber: row.display_number,
        }),
      ),
    );
  }

  // ---- Erasure ---------------------------------------------------------------------------------

  /** A trader (own account) or an admin (on a trader's behalf) asks; an admin must approve. */
  async requestErasure(input: {
    readonly userId: string;
    readonly requestedBy: "TRADER" | "ADMIN";
    readonly adminId?: string | undefined;
    readonly note?: string | undefined;
    readonly context: PrivacyRequestContext;
  }) {
    return withTransaction(this.database.pool, async (transaction) => {
      const at = this.now();
      const user = await transaction.query<{ status: string } & QueryResultRow>(
        "SELECT status FROM users WHERE id=$1 FOR UPDATE",
        [input.userId],
      );
      if (user.rows[0] === undefined) throw new Error("PRIVACY_USER_NOT_FOUND");
      if (user.rows[0].status === "ERASED") throw new Error("PRIVACY_ACCOUNT_ALREADY_ERASED");
      const open = await transaction.query<ErasureRow>(
        `${ERASURE_SELECT} WHERE request.user_id=$1 AND request.status IN ('REQUESTED','APPROVED')`,
        [input.userId],
      );
      let requestId = open.rows[0]?.id;
      if (requestId === undefined) {
        requestId = randomUUID();
        await transaction.query(
          `INSERT INTO data_erasure_requests
             (id,user_id,requested_by,requested_by_admin_id,request_note,status,requested_at,updated_at)
           VALUES ($1,$2,$3,$4,$5,'REQUESTED',$6,$6)`,
          [
            requestId,
            input.userId,
            input.requestedBy,
            input.requestedBy === "ADMIN" ? (input.adminId ?? null) : null,
            input.note ?? null,
            at,
          ],
        );
        if (input.requestedBy === "TRADER") {
          await securityEvent(transaction, {
            userId: input.userId,
            eventType: "DATA_ERASURE_REQUESTED",
            at,
            context: input.context,
            metadata: { erasureRequestId: requestId },
          });
        }
        await recordAdminAuditEvent(transaction, {
          targetId: requestId,
          after: { erasureRequestId: requestId, userId: input.userId, status: "REQUESTED" },
        });
      }
      return this.erasureById(transaction, requestId);
    });
  }

  /** The trader's own open or latest erasure request (no staff fields). */
  async traderErasureStatus(userId: string) {
    const result = await this.database.query<ErasureRow>(
      `${ERASURE_SELECT} WHERE request.user_id=$1 ORDER BY request.requested_at DESC LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined
      ? null
      : Object.freeze({
          id: row.id,
          status: row.status,
          requestedAt: row.requested_at.toISOString(),
          completedAt: row.completed_at?.toISOString() ?? null,
        });
  }

  async listErasures(status?: string) {
    const result = await this.database.query<ErasureRow>(
      `${ERASURE_SELECT} WHERE ($1::text IS NULL OR request.status=$1)
        ORDER BY request.requested_at DESC, request.id LIMIT ${LIST_LIMIT}`,
      [status ?? null],
    );
    return Object.freeze(
      await Promise.all(result.rows.map((row) => this.erasureDto(this.database, row))),
    );
  }

  /** Approve or reject with a written reason; the requesting admin can never be the reviewer. */
  async reviewErasure(input: {
    readonly requestId: string;
    readonly adminId: string;
    readonly decision: "APPROVE" | "REJECT";
    readonly reason: string;
  }) {
    return withTransaction(this.database.pool, async (transaction) => {
      const at = this.now();
      const locked = await transaction.query<
        { status: string; user_id: string; requested_by_admin_id: string | null } & QueryResultRow
      >(
        `SELECT status,user_id,requested_by_admin_id FROM data_erasure_requests WHERE id=$1 FOR UPDATE`,
        [input.requestId],
      );
      const request = locked.rows[0];
      if (request === undefined) throw new Error("PRIVACY_ERASURE_NOT_FOUND");
      if (request.status !== "REQUESTED") throw new Error("PRIVACY_ERASURE_NOT_PENDING");
      if (request.requested_by_admin_id === input.adminId)
        throw new Error("PRIVACY_ERASURE_SEPARATION_OF_DUTIES");
      // Nothing is approved that could not be executed (D-54, D-55); rejecting is always possible.
      if (input.decision === "APPROVE") await this.assertErasable(request.user_id);
      await transaction.query(
        `UPDATE data_erasure_requests
            SET status=$2,reviewed_by_admin_id=$3,review_reason=$4,reviewed_at=$5,updated_at=$5,
                version=version+1
          WHERE id=$1`,
        [
          input.requestId,
          input.decision === "APPROVE" ? "APPROVED" : "REJECTED",
          input.adminId,
          input.reason,
          at,
        ],
      );
      await recordAdminAuditEvent(transaction, {
        before: { status: "REQUESTED" },
        after: {
          status: input.decision === "APPROVE" ? "APPROVED" : "REJECTED",
          reason: input.reason,
        },
      });
      return this.erasureById(transaction, input.requestId);
    });
  }

  /**
   * Runs the database erasure for an APPROVED request. The function anonymises the person and
   * the free text in the evidence tables, keeps financial records and writes its own audit
   * event; this adds the route-level audit row. Refused while payouts or trading are open.
   */
  async executeErasure(input: { readonly requestId: string; readonly adminId: string }) {
    const result = await withTransaction(this.database.pool, async (transaction) => {
      const locked = await transaction.query<{ status: string; user_id: string } & QueryResultRow>(
        `SELECT status,user_id FROM data_erasure_requests WHERE id=$1 FOR UPDATE`,
        [input.requestId],
      );
      const request = locked.rows[0];
      if (request === undefined) throw new Error("PRIVACY_ERASURE_NOT_FOUND");
      if (request.status !== "APPROVED") throw new Error("PRIVACY_ERASURE_NOT_APPROVED");
      // The situation may have changed since the approval.
      await this.assertErasable(request.user_id);
      try {
        await transaction.query("SELECT public.erase_data_subject($1,$2,$3)", [
          request.user_id,
          input.requestId,
          input.adminId,
        ]);
      } catch (error: unknown) {
        privacyError(error);
      }
      await recordAdminAuditEvent(transaction, {
        before: { status: "APPROVED" },
        after: { status: "COMPLETED", erasureRequestId: input.requestId },
      });
      return { userId: request.user_id, dto: await this.erasureById(transaction, input.requestId) };
    });
    return result.dto;
  }

  /**
   * D-54: an OPEN risk flag naming the trader (as subject or related user) blocks erasure until an
   * admin clears or confirms it: erasing would delete the linkage signals the investigation needs.
   * D-55: so does an ACTIVE funded account that still holds unpaid profit (positive eligible gross
   * from the payout eligibility); anything that cannot be evaluated is refused, not assumed fine.
   */
  private async assertErasable(userId: string): Promise<void> {
    const state = await this.erasureHolds(userId);
    if (state.openRiskFlags > 0) throw new Error("PRIVACY_ERASURE_RISK_FLAG_OPEN");
    if (state.unpaidProfitAccounts > 0) throw new Error("PRIVACY_ERASURE_UNPAID_PROFIT");
    if (state.unverifiedAccounts > 0) throw new Error("PRIVACY_ERASURE_PROFIT_UNVERIFIED");
  }

  private async erasureHolds(userId: string) {
    const flags = await this.database.query<{ count: number } & QueryResultRow>(
      `SELECT count(*)::int AS count FROM risk_flags
        WHERE status='OPEN' AND (subject_user_id=$1 OR $1=ANY(related_user_ids))`,
      [userId],
    );
    const accounts = await this.database.query<{ id: string } & QueryResultRow>(
      "SELECT id FROM funded_accounts WHERE user_id=$1 AND status='ACTIVE' ORDER BY id",
      [userId],
    );
    let unpaidProfitAccounts = 0;
    let unverifiedAccounts = 0;
    for (const account of accounts.rows) {
      try {
        if (this.profit === undefined) throw new Error("PROFIT_CHECK_UNAVAILABLE");
        const result = await this.profit.eligibility(userId, account.id, this.now());
        if (decimalFromString(result.eligibleGrossAmount).greaterThan(0)) unpaidProfitAccounts += 1;
      } catch {
        unverifiedAccounts += 1;
      }
    }
    return { openRiskFlags: flags.rows[0]?.count ?? 0, unpaidProfitAccounts, unverifiedAccounts };
  }

  private async erasureById(executor: Pick<DatabaseTransaction, "query">, id: string) {
    const result = await executor.query<ErasureRow>(`${ERASURE_SELECT} WHERE request.id=$1`, [id]);
    const row = result.rows[0];
    if (row === undefined) throw new Error("PRIVACY_ERASURE_NOT_FOUND");
    return this.erasureDto(executor, row);
  }

  /** What would stop (blockers) or deserve a look (warnings) before an erasure runs. */
  private async erasureDto(executor: Pick<DatabaseTransaction, "query">, row: ErasureRow) {
    const checks = await executor.query<ErasureChecks>(
      `SELECT
         (SELECT count(*)::int FROM payout_requests WHERE user_id=$1
            AND status IN ('REQUESTED','UNDER_REVIEW','APPROVED','PROCESSING')) AS open_payouts,
         (SELECT count(*)::int FROM positions p JOIN trading_accounts a ON a.id=p.trading_account_id
           WHERE a.user_id=$1 AND p.status IN ('OPEN','CLOSING')) AS open_positions,
         (SELECT count(*)::int FROM orders o JOIN trading_accounts a ON a.id=o.trading_account_id
           WHERE a.user_id=$1 AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS working_orders,
         (SELECT count(*)::int FROM funded_accounts WHERE user_id=$1 AND status='ACTIVE') AS active_funded_accounts,
         (SELECT count(*)::int FROM trading_accounts WHERE user_id=$1 AND status='ACTIVE') AS active_trading_accounts`,
      [row.user_id],
    );
    const counts: Partial<ErasureChecks> = checks.rows[0] ?? {};
    // Finished requests have nothing left to hold; the flag and profit checks are for open ones.
    const holds =
      row.status === "REQUESTED" || row.status === "APPROVED"
        ? await this.erasureHolds(row.user_id)
        : { openRiskFlags: 0, unpaidProfitAccounts: 0, unverifiedAccounts: 0 };
    return Object.freeze({
      id: row.id,
      userId: row.user_id,
      displayNumber: row.display_number,
      userStatus: row.user_status,
      requestedBy: row.requested_by,
      requestNote: row.request_note,
      status: row.status,
      requestedAt: row.requested_at.toISOString(),
      reviewedByAdminId: row.reviewed_by_admin_id,
      reviewReason: row.review_reason,
      reviewedAt: row.reviewed_at?.toISOString() ?? null,
      executedByAdminId: row.executed_by_admin_id,
      completedAt: row.completed_at?.toISOString() ?? null,
      recordsAnonymised: row.summary,
      financialRetentionUntil: row.financial_retention_until,
      kycRetentionUntil: row.kyc_retention_until,
      kycFilesDeletedAt: row.kyc_files_deleted_at?.toISOString() ?? null,
      // Approval and execution are refused while these are non-zero.
      blockers: Object.freeze({
        openPayouts: counts.open_payouts ?? 0,
        openPositions: counts.open_positions ?? 0,
        workingOrders: counts.working_orders ?? 0,
        openRiskFlags: holds.openRiskFlags,
        unpaidProfitAccounts: holds.unpaidProfitAccounts,
        unverifiedAccounts: holds.unverifiedAccounts,
      }),
      // Erasing closes the account for good, whatever is still on it.
      warnings: Object.freeze({
        activeFundedAccounts: counts.active_funded_accounts ?? 0,
        activeTradingAccounts: counts.active_trading_accounts ?? 0,
      }),
    });
  }

  // ---- Worker-triggered jobs -------------------------------------------------------------------

  /** One scheduled run: build queued exports, expire old ones, delete KYC files past retention, clear old session network data (D-84). */
  async processBatch(): Promise<PrivacyBatchResult> {
    const result = {
      exportsBuilt: 0,
      exportsRetried: 0,
      exportsFailed: 0,
      exportsExpired: 0,
      kycPurged: 0,
      kycPurgeFailed: 0,
      sessionNetworkDataCleared: 0,
      sessionNetworkClearFailed: 0,
    };
    await this.recoverStaleExports();
    for (const job of await this.claimExports()) {
      const outcome = await this.buildExport(job);
      if (outcome === "READY") result.exportsBuilt += 1;
      else if (outcome === "RETRY") result.exportsRetried += 1;
      else result.exportsFailed += 1;
    }
    result.exportsExpired = await this.expireExports();
    const purge = await this.purgeKycPastRetention();
    result.kycPurged = purge.purged;
    result.kycPurgeFailed = purge.failed;
    try {
      result.sessionNetworkDataCleared = await clearEndedSessionNetworkData(
        this.database,
        this.now(),
      );
    } catch (error: unknown) {
      result.sessionNetworkClearFailed = 1;
      const code = (error as { code?: unknown } | null)?.code;
      const sqlState = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
      console.error(
        JSON.stringify({
          event: "privacy_session_network_clear_failed",
          error: error instanceof Error ? error.name : "UnknownError",
          ...(sqlState === undefined ? {} : { sqlstate: sqlState }),
        }),
      );
    }
    return Object.freeze(result);
  }

  private async recoverStaleExports(): Promise<void> {
    await this.database.query(
      `UPDATE data_export_requests
          SET status=CASE WHEN attempt_count >= ${MAX_BUILD_ATTEMPTS} THEN 'FAILED' ELSE 'REQUESTED' END,
              failure_code=CASE WHEN attempt_count >= ${MAX_BUILD_ATTEMPTS} THEN 'EXPORT_TIMED_OUT' END,
              updated_at=$1,version=version+1
        WHERE status='PROCESSING' AND processing_started_at < $1::timestamptz - $2::interval`,
      [this.now(), `${STALE_PROCESSING_MILLISECONDS} milliseconds`],
    );
  }

  private async claimExports() {
    const claimed = await this.database.query<
      { id: string; user_id: string; attempt_count: number } & QueryResultRow
    >(
      `WITH due AS (
         SELECT id FROM data_export_requests WHERE status='REQUESTED'
          ORDER BY requested_at, id LIMIT ${BATCH_LIMIT} FOR UPDATE SKIP LOCKED)
       UPDATE data_export_requests request
          SET status='PROCESSING',processing_started_at=$1,attempt_count=request.attempt_count+1,
              updated_at=$1,version=request.version+1
         FROM due WHERE request.id=due.id
       RETURNING request.id,request.user_id,request.attempt_count`,
      [this.now()],
    );
    return claimed.rows;
  }

  private async buildExport(job: {
    readonly id: string;
    readonly user_id: string;
    readonly attempt_count: number;
  }): Promise<"READY" | "RETRY" | "FAILED"> {
    let fileName: string | null = null;
    try {
      const generatedAt = this.now();
      const entries = await withTransaction(this.database.pool, async (transaction) => {
        await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", []);
        return buildExportEntries(
          transaction,
          job.user_id,
          { kyc: this.#kycCipher, payoutDestination: this.#payoutCipher },
          generatedAt,
        );
      });
      const encrypted = this.#exportCipher.encrypt(createZip(entries), `${job.id}:${job.user_id}`);
      fileName = `${randomBytes(16).toString("hex")}.zip.enc`;
      await mkdir(this.#exportRoot, { recursive: true, mode: 0o700 });
      const handle = await open(path.join(this.#exportRoot, fileName), "wx", 0o600);
      try {
        await handle.writeFile(encrypted);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const readyAt = this.now();
      await withTransaction(this.database.pool, async (transaction) => {
        const updated = await transaction.query(
          `UPDATE data_export_requests
              SET status='READY',ready_at=$2,expires_at=$3,storage_file_name=$4,
                  encrypted_size_bytes=$5,encrypted_sha256=$6,encryption_key_id=$7,
                  updated_at=$2,version=version+1
            WHERE id=$1 AND status='PROCESSING'`,
          [
            job.id,
            readyAt,
            new Date(readyAt.getTime() + EXPORT_LIFETIME_MILLISECONDS),
            fileName,
            encrypted.length,
            createHash("sha256").update(encrypted).digest("hex"),
            this.#exportCipher.keyId,
          ],
        );
        if (updated.rowCount !== 1) throw new Error("DATA_EXPORT_STATE_CHANGED");
        await securityEvent(transaction, {
          userId: job.user_id,
          eventType: "DATA_EXPORT_READY",
          at: readyAt,
          context: {},
          metadata: { exportId: job.id },
        });
      });
      return "READY";
    } catch (error: unknown) {
      if (fileName !== null)
        await unlink(path.join(this.#exportRoot, fileName)).catch(() => undefined);
      const code =
        error instanceof Error && error.message === "DATA_EXPORT_TOO_LARGE"
          ? "DATA_EXPORT_TOO_LARGE"
          : "EXPORT_BUILD_FAILED";
      console.error(
        JSON.stringify({
          event: "privacy_export_build_failed",
          exportId: job.id,
          attempt: job.attempt_count,
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
      const final = code === "DATA_EXPORT_TOO_LARGE" || job.attempt_count >= MAX_BUILD_ATTEMPTS;
      await this.database.query(
        `UPDATE data_export_requests
            SET status=$2,failure_code=$3,updated_at=$4,version=version+1
          WHERE id=$1 AND status='PROCESSING'`,
        [job.id, final ? "FAILED" : "REQUESTED", final ? code : null, this.now()],
      );
      return final ? "FAILED" : "RETRY";
    }
  }

  /** Deletes the encrypted file of every export whose link has expired. */
  private async expireExports(): Promise<number> {
    const at = this.now();
    const due = await this.database.query<
      { id: string; storage_file_name: string } & QueryResultRow
    >(
      `SELECT id,storage_file_name FROM data_export_requests
        WHERE status='READY' AND expires_at <= $1 ORDER BY expires_at LIMIT 50`,
      [at],
    );
    let expired = 0;
    for (const row of due.rows) {
      if (!EXPORT_FILE_NAME.test(row.storage_file_name)) continue;
      try {
        await unlink(path.join(this.#exportRoot, row.storage_file_name));
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") continue;
      }
      await this.database.query(
        `UPDATE data_export_requests
            SET status='EXPIRED',file_deleted_at=$2,updated_at=$2,version=version+1
          WHERE id=$1 AND status='READY'`,
        [row.id, at],
      );
      expired += 1;
    }
    return expired;
  }

  /**
   * D-11: KYC documents are deleted 5 years after the account was closed. Today the only closure
   * is a completed erasure, whose `kyc_retention_until` was fixed when it ran. Past that date the
   * files and document rows go, and the encrypted identity fields are overwritten with a
   * constant. Nothing else is deleted: the KYC case and the review decisions stay.
   */
  private async purgeKycPastRetention(): Promise<{ purged: number; failed: number }> {
    const due = await this.database.query<{ id: string; user_id: string } & QueryResultRow>(
      `SELECT id,user_id FROM data_erasure_requests
        WHERE status='COMPLETED' AND kyc_files_deleted_at IS NULL AND kyc_retention_until <= $1::date
        ORDER BY kyc_retention_until LIMIT 20`,
      [this.now()],
    );
    let purged = 0;
    let failed = 0;
    for (const request of due.rows) {
      try {
        await this.purgeKycOf(request.id, request.user_id);
        purged += 1;
      } catch (error: unknown) {
        failed += 1;
        console.error(
          JSON.stringify({
            event: "privacy_kyc_purge_failed",
            erasureRequestId: request.id,
            error: error instanceof Error ? error.name : "UnknownError",
          }),
        );
      }
    }
    return { purged, failed };
  }

  private async purgeKycOf(requestId: string, userId: string): Promise<void> {
    const documents = await this.database.query<
      { id: string; storage_object_ref: string } & QueryResultRow
    >(
      `SELECT document.id,document.storage_object_ref
         FROM kyc_documents document
         JOIN kyc_submissions submission ON submission.id=document.kyc_submission_id
         JOIN kyc_cases kyc_case ON kyc_case.id=submission.kyc_case_id
        WHERE kyc_case.user_id=$1`,
      [userId],
    );
    const root = path.resolve(this.#kycRoot);
    for (const document of documents.rows) {
      const target = path.resolve(root, document.storage_object_ref);
      // A stored reference never leaves the KYC root.
      if (!target.startsWith(`${root}${path.sep}`))
        throw new Error("KYC_STORAGE_REFERENCE_INVALID");
      await unlink(target).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
    }
    const blank = this.#kycCipher.encrypt(ERASURE_BLANK_TEXT);
    const at = this.now();
    await withTransaction(this.database.pool, async (transaction) => {
      const ids = documents.rows.map((document) => document.id);
      await transaction.query(
        "DELETE FROM kyc_document_access_tokens WHERE document_id=ANY($1::uuid[])",
        [ids],
      );
      await transaction.query("DELETE FROM kyc_documents WHERE id=ANY($1::uuid[])", [ids]);
      await transaction.query(
        `UPDATE kyc_submissions
            SET first_name_encrypted=$2,last_name_encrypted=$2,date_of_birth_encrypted=$2,
                residential_address_encrypted=$2,phone_encrypted=$2,country_code='ZZ'
          WHERE kyc_case_id IN (SELECT id FROM kyc_cases WHERE user_id=$1)`,
        [userId, blank],
      );
      await transaction.query(
        `UPDATE data_erasure_requests SET kyc_files_deleted_at=$2,updated_at=$2,version=version+1
          WHERE id=$1 AND kyc_files_deleted_at IS NULL`,
        [requestId, at],
      );
    });
  }
}
