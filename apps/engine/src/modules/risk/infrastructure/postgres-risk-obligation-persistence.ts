import { createHash, randomUUID } from "node:crypto";
import {
  insertAccountRiskHold,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type {
  RiskBreachCandidate,
  RiskObligationCaptureResult,
  RiskObligationPersistencePort,
  RiskObligationResolution,
  StoredRiskObligation,
} from "../application/ports.js";

/** One breach candidate per account version, held in the generic idempotency store.
 * IN_PROGRESS fences the account until its claim; COMPLETED requires the account to have
 * durably left ACTIVE; FAILED_FINAL retains superseded evidence, and the same transaction creates
 * the shared account risk hold that blocks every favorable transition until an authorized
 * resolution (migration 0048). Rows never expire. */
export const RISK_OBLIGATION_SCOPE = "ENGINE_RISK_OBLIGATION";

interface ObligationRow extends QueryResultRow {
  readonly status: string;
  readonly response_snapshot: (RiskBreachCandidate & { resolution?: unknown }) | null;
}

function storedStatus(status: string): "PENDING" | "RESOLVED" | "SUPERSEDED" {
  if (status === "IN_PROGRESS") return "PENDING";
  if (status === "FAILED_FINAL") return "SUPERSEDED";
  return "RESOLVED";
}

function candidateOf(row: ObligationRow): RiskBreachCandidate {
  const snapshot = row.response_snapshot;
  if (snapshot === null || typeof snapshot.accountId !== "string")
    throw new Error("Risk obligation evidence is missing");
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { resolution, ...candidate } = snapshot;
  return Object.freeze(candidate);
}

async function existing(
  transaction: DatabaseTransaction,
  key: string,
): Promise<ObligationRow | undefined> {
  const selected = await transaction.query<ObligationRow>(
    `SELECT status,response_snapshot FROM idempotency_records
      WHERE scope=$1 AND idempotency_key=$2`,
    [RISK_OBLIGATION_SCOPE, key],
  );
  return selected.rows[0];
}

/** The shared hold for evidence whose account epoch moved before it could be claimed. Called
 * after the account row is locked in the same transaction as the FAILED_FINAL record. */
async function holdSuperseded(
  transaction: DatabaseTransaction,
  candidate: RiskBreachCandidate,
  supersession: Readonly<Record<string, string>>,
  at: Date,
): Promise<void> {
  await insertAccountRiskHold(transaction, {
    id: randomUUID(),
    tradingAccountId: candidate.accountId,
    holdKind: "EPOCH_SUPERSEDED_BREACH",
    sourceKey: candidate.key,
    continuityEpochId: null,
    affectedFrom: new Date(candidate.observedAt),
    affectedUntil: null,
    evidence: { kind: "EPOCH_SUPERSEDED_BREACH", candidate, supersession },
    createdAt: at,
  });
}

function fingerprint(candidate: RiskBreachCandidate): string {
  return createHash("sha256")
    .update(JSON.stringify({ scope: RISK_OBLIGATION_SCOPE, key: candidate.key }))
    .digest("hex");
}

export class PostgresRiskObligationPersistence implements RiskObligationPersistencePort {
  constructor(private readonly database: DatabaseClient) {}

  capture(candidate: RiskBreachCandidate): Promise<RiskObligationCaptureResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      // Account first, matching every claim and settlement transaction.
      const account = await transaction.query<{ status: string; version: string } & QueryResultRow>(
        "SELECT status,version::text AS version FROM trading_accounts WHERE id=$1 FOR SHARE",
        [candidate.accountId],
      );
      const row = account.rows[0];
      if (row === undefined) return { outcome: "ACCOUNT_NOT_ACTIVE" };
      const previous = await existing(transaction, candidate.key);
      if (previous !== undefined)
        return { outcome: "EXISTING", status: storedStatus(previous.status) };
      if (row.status !== "ACTIVE") return { outcome: "ACCOUNT_NOT_ACTIVE" };
      // Durable truth moved past the observed epoch: retain the evidence, never claim it.
      const superseded = row.version !== candidate.accountVersion;
      const inserted = await transaction.query(
        `INSERT INTO idempotency_records
           (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,
            response_snapshot,created_at,updated_at,expires_at)
         VALUES ($1,$2,'SYSTEM',$3,$4,$5,$6::jsonb,$7,$7,NULL)
         ON CONFLICT (scope,idempotency_key) DO NOTHING`,
        [
          RISK_OBLIGATION_SCOPE,
          candidate.key,
          candidate.accountId,
          fingerprint(candidate),
          superseded ? "FAILED_FINAL" : "IN_PROGRESS",
          JSON.stringify(
            superseded
              ? {
                  ...candidate,
                  resolution: {
                    kind: "EPOCH_SUPERSEDED",
                    reason: "ACCOUNT_VERSION_CHANGED_BEFORE_CAPTURE",
                    durableVersion: row.version,
                  },
                }
              : candidate,
          ),
          new Date(candidate.observedAt),
        ],
      );
      if (inserted.rowCount === 1 && superseded)
        await holdSuperseded(
          transaction,
          candidate,
          {
            kind: "EPOCH_SUPERSEDED",
            reason: "ACCOUNT_VERSION_CHANGED_BEFORE_CAPTURE",
            durableVersion: row.version,
          },
          new Date(candidate.observedAt),
        );
      if (inserted.rowCount === 1)
        return superseded ? { outcome: "SUPERSEDED" } : { outcome: "CAPTURED" };
      const concurrent = await existing(transaction, candidate.key);
      if (concurrent === undefined) throw new Error("Risk obligation capture is ambiguous");
      return { outcome: "EXISTING", status: storedStatus(concurrent.status) };
    });
  }

  /** Unclaimed candidates only, keyset-paged: at most one per account, because a pending
   * candidate fences every version change of its account until claimed or superseded.
   * Superseded evidence is no longer reloaded here; its shared hold is the restriction. */
  async listOpen(): Promise<readonly StoredRiskObligation[]> {
    await this.#liftUnheldSupersededEvidence();
    const open: StoredRiskObligation[] = [];
    let after = "";
    for (;;) {
      const page = await this.database.query<ObligationRow & { idempotency_key: string }>(
        `SELECT idempotency_key,status,response_snapshot FROM idempotency_records
          WHERE scope=$1 AND status='IN_PROGRESS' AND idempotency_key > $2
          ORDER BY idempotency_key LIMIT 1000`,
        [RISK_OBLIGATION_SCOPE, after],
      );
      for (const row of page.rows)
        open.push(Object.freeze({ status: "PENDING" as const, candidate: candidateOf(row) }));
      if (page.rows.length < 1000) return Object.freeze(open);
      after = page.rows[page.rows.length - 1]!.idempotency_key;
    }
  }

  /** Superseded evidence recorded before migration 0048 (or by a process that crashed between
   * statements of an older build) is promoted to its shared hold exactly once. */
  async #liftUnheldSupersededEvidence(): Promise<void> {
    for (;;) {
      const page = await this.database.query<ObligationRow>(
        `SELECT r.status,r.response_snapshot FROM idempotency_records r
          WHERE r.scope=$1 AND r.status='FAILED_FINAL'
            AND NOT EXISTS (SELECT 1 FROM account_risk_holds h
                             WHERE h.source_scope=$1 AND h.source_key=r.idempotency_key)
          ORDER BY r.idempotency_key LIMIT 200`,
        [RISK_OBLIGATION_SCOPE],
      );
      for (const row of page.rows) {
        const candidate = candidateOf(row);
        const resolution = row.response_snapshot?.resolution;
        await withTransaction(this.database.pool, (transaction) =>
          holdSuperseded(
            transaction,
            candidate,
            {
              kind: "EPOCH_SUPERSEDED",
              reason: "LIFTED_FROM_RETAINED_EVIDENCE",
              retainedResolution: JSON.stringify(resolution ?? null),
            },
            new Date(),
          ),
        );
      }
      if (page.rows.length < 200) return;
    }
  }

  resolve(
    candidate: RiskBreachCandidate,
    resolution: RiskObligationResolution,
  ): Promise<"RESOLVED" | "ALREADY_RESOLVED" | "ACCOUNT_ACTIVE"> {
    const claimed = resolution.kind === "CLAIMED";
    return withTransaction(this.database.pool, async (transaction) => {
      // Completion and the durable proof that the account left ACTIVE are one statement.
      const updated = await transaction.query(
        `UPDATE idempotency_records
            SET status='COMPLETED',result_reference_type=$4,result_reference_id=$5,
                response_snapshot=response_snapshot || jsonb_build_object('resolution',$6::jsonb),
                updated_at=$7
          WHERE scope=$1 AND idempotency_key=$2 AND status='IN_PROGRESS'
            AND EXISTS (SELECT 1 FROM trading_accounts WHERE id=$3::uuid AND status<>'ACTIVE')`,
        [
          RISK_OBLIGATION_SCOPE,
          candidate.key,
          candidate.accountId,
          claimed ? "RISK_BREACH" : null,
          claimed ? resolution.riskBreachId : null,
          JSON.stringify({
            kind: resolution.kind,
            resolvedAt: resolution.resolvedAt.toISOString(),
            ...(claimed ? { riskBreachId: resolution.riskBreachId } : {}),
          }),
          resolution.resolvedAt,
        ],
      );
      if (updated.rowCount === 1) return "RESOLVED";
      const current = await existing(transaction, candidate.key);
      return current?.status === "IN_PROGRESS" ? "ACCOUNT_ACTIVE" : "ALREADY_RESOLVED";
    });
  }

  supersede(candidate: RiskBreachCandidate, reason: string, at: Date): Promise<void> {
    return withTransaction(this.database.pool, async (transaction) => {
      // Account first, as every hold writer and favorable gate does.
      await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR SHARE", [
        candidate.accountId,
      ]);
      const resolution = JSON.stringify({
        kind: "EPOCH_SUPERSEDED",
        reason,
        at: at.toISOString(),
      });
      const updated = await transaction.query(
        `UPDATE idempotency_records
            SET status='FAILED_FINAL',
                response_snapshot=response_snapshot || jsonb_build_object('resolution',$3::jsonb),
                updated_at=$4
          WHERE scope=$1 AND idempotency_key=$2 AND status='IN_PROGRESS'`,
        [RISK_OBLIGATION_SCOPE, candidate.key, resolution, at],
      );
      if (updated.rowCount === 1) {
        await holdSuperseded(transaction, candidate, { kind: "EPOCH_SUPERSEDED", reason }, at);
        return;
      }
      // Never-persisted evidence is still retained durably.
      await transaction.query(
        `INSERT INTO idempotency_records
           (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,
            response_snapshot,created_at,updated_at,expires_at)
         VALUES ($1,$2,'SYSTEM',$3,$4,'FAILED_FINAL',
                 $5::jsonb || jsonb_build_object('resolution',$6::jsonb),$7,$7,NULL)
         ON CONFLICT (scope,idempotency_key) DO NOTHING`,
        [
          RISK_OBLIGATION_SCOPE,
          candidate.key,
          candidate.accountId,
          fingerprint(candidate),
          JSON.stringify(candidate),
          resolution,
          at,
        ],
      );
      await holdSuperseded(transaction, candidate, { kind: "EPOCH_SUPERSEDED", reason }, at);
    });
  }
}
