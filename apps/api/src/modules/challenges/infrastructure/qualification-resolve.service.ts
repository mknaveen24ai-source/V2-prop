import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type {
  QualificationResolveRequest,
  QualificationResolveResult,
} from "@propfirm/contracts/admin-operations";
import { withTransaction, type DatabaseTransaction } from "@propfirm/database";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { challengeError } from "../domain/index.js";
import { resolveQualificationReview } from "./evaluation-qualification-persistence.js";

export interface QualificationResolveActor {
  readonly adminId: string;
  /** Transactional audit event of the resolution (the effect and the event commit together). */
  readonly recordAudit: (tx: DatabaseTransaction, after: Record<string, unknown>) => Promise<void>;
  readonly recordReplay: (tx: DatabaseTransaction) => Promise<void>;
}

const SCOPE = "QUALIFICATION_RESOLVE";

function fingerprint(attemptId: string, input: QualificationResolveRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        attemptId,
        qualificationId: input.qualificationId,
        expectedLifecycleVersion: input.expectedLifecycleVersion,
        expectedReconciliationSequence: input.expectedReconciliationSequence,
        reason: input.reason,
      }),
      "utf8",
    )
    .digest("hex");
}

/**
 * Durable, idempotent Admin resolution of a REVIEW_REQUIRED qualification (design 5.2). One
 * transaction holds the idempotency claim, the audit event and the append-only reconciliation, so a
 * refusal rolls all three back and the same key may be retried after a refresh. A replay returns the
 * stored result; the same key with another body is an IDEMPOTENCY_CONFLICT.
 */
@Injectable()
export class QualificationResolveService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  resolve(
    attemptId: string,
    input: QualificationResolveRequest,
    idempotencyKey: string,
    actor: QualificationResolveActor,
  ): Promise<QualificationResolveResult> {
    const print = fingerprint(attemptId, input);
    const key = `${actor.adminId}:${idempotencyKey}`;
    return withTransaction(this.clients.database.pool, async (tx) => {
      const claimed = await tx.query(
        `INSERT INTO idempotency_records
           (scope, idempotency_key, actor_type, actor_id, request_fingerprint, status,
            created_at, updated_at, expires_at)
         VALUES ($1, $2, 'ADMIN', $3, $4, 'IN_PROGRESS', clock_timestamp(), clock_timestamp(),
                 clock_timestamp() + interval '90 days')
         ON CONFLICT (scope, idempotency_key) DO NOTHING`,
        [SCOPE, key, actor.adminId, print],
      );
      if (claimed.rowCount === 0) {
        const existing = (
          await tx.query<{
            request_fingerprint: string;
            status: string;
            response_snapshot: QualificationResolveResult | null;
          }>(
            `SELECT request_fingerprint, status, response_snapshot FROM idempotency_records
              WHERE scope = $1 AND idempotency_key = $2 FOR UPDATE`,
            [SCOPE, key],
          )
        ).rows[0];
        if (existing === undefined || existing.request_fingerprint !== print)
          throw challengeError("IDEMPOTENCY_CONFLICT", "Idempotency key payload differs");
        if (existing.status !== "COMPLETED" || existing.response_snapshot === null)
          throw challengeError("IDEMPOTENCY_REQUEST_IN_PROGRESS", "The operation is in progress");
        await actor.recordReplay(tx);
        return { ...existing.response_snapshot, replayed: true };
      }
      await actor.recordAudit(tx, {
        qualificationId: input.qualificationId,
        expectedReconciliationSequence: input.expectedReconciliationSequence,
        reason: input.reason,
      });
      const resolution = await resolveQualificationReview(tx, {
        attemptId,
        qualificationId: input.qualificationId,
        expectedLifecycleVersion: input.expectedLifecycleVersion,
        expectedReconciliationSequence: input.expectedReconciliationSequence,
      });
      const result: QualificationResolveResult = { ...resolution, replayed: false };
      await tx.query(
        `UPDATE idempotency_records
            SET status = 'COMPLETED', response_snapshot = $3::jsonb, updated_at = clock_timestamp()
          WHERE scope = $1 AND idempotency_key = $2`,
        [SCOPE, key, JSON.stringify(result)],
      );
      return result;
    });
  }
}
