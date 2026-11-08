import { createHash } from "node:crypto";
import { HttpException, Inject, Injectable } from "@nestjs/common";
import type {
  SubscriptionPricePublishRequest,
  SubscriptionPricePublishResult,
} from "@propfirm/contracts/admin-operations";
import { withTransaction, type DatabaseTransaction } from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { SubscriptionPriceService, type PublishedPrice } from "./subscription-price-service.js";

const SCOPE = "billing-admin:price-publish";

export interface PricePublishActor {
  readonly adminId: string;
  readonly recordAudit: (tx: DatabaseTransaction, after: Record<string, unknown>) => Promise<void>;
  readonly recordReplay: (tx: DatabaseTransaction) => Promise<void>;
}

function conflict(code: string): HttpException {
  return new HttpException({ code, message: "Request could not be completed" }, 409);
}

export function toPublishResult(price: PublishedPrice): SubscriptionPricePublishResult {
  return {
    id: price.id,
    plan: price.plan,
    accountSize: price.accountSize,
    version: price.version,
    unitPrice: price.unitPrice,
    effectiveFrom: price.effectiveFrom.toISOString(),
    reason: price.reason,
  };
}

/**
 * Atomic, idempotent price publication (design 4.6). One transaction holds the idempotency claim,
 * the audit event and `SubscriptionPriceService.publishWithin` (catalog lock, retire, insert), so a
 * failed publication leaves no audit row, no claim and the previous price in force. An
 * already-issued obligation keeps its stored price (D14); nothing here reprices an invoice.
 */
@Injectable()
export class AdminSubscriptionPricePublisher {
  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(SubscriptionPriceService) private readonly prices: SubscriptionPriceService,
  ) {}

  publish(
    input: SubscriptionPricePublishRequest,
    idempotencyKey: string,
    actor: PricePublishActor,
  ): Promise<{ readonly result: SubscriptionPricePublishResult; readonly replayed: boolean }> {
    const print = createHash("sha256").update(JSON.stringify(input), "utf8").digest("hex");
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
            response_snapshot: SubscriptionPricePublishResult | null;
          }>(
            `SELECT request_fingerprint, status, response_snapshot FROM idempotency_records
              WHERE scope = $1 AND idempotency_key = $2 FOR UPDATE`,
            [SCOPE, key],
          )
        ).rows[0];
        if (existing === undefined || existing.request_fingerprint !== print)
          throw conflict("IDEMPOTENCY_CONFLICT");
        if (existing.status !== "COMPLETED" || existing.response_snapshot === null)
          throw conflict("IDEMPOTENCY_REQUEST_IN_PROGRESS");
        await actor.recordReplay(tx);
        return { result: existing.response_snapshot, replayed: true };
      }
      await actor.recordAudit(tx, {
        plan: input.plan,
        size: input.size,
        unitPrice: input.unitPrice,
        expectedVersion: input.expectedVersion,
        reason: input.reason,
      });
      const price = await this.prices.publishWithin(tx, actor.adminId, {
        plan: input.plan,
        size: input.size,
        unitPrice: input.unitPrice,
        reason: input.reason,
        expectedVersion: input.expectedVersion,
      });
      const result = toPublishResult(price);
      await tx.query(
        `UPDATE idempotency_records
            SET status = 'COMPLETED', response_snapshot = $3::jsonb, updated_at = clock_timestamp()
          WHERE scope = $1 AND idempotency_key = $2`,
        [SCOPE, key, JSON.stringify(result)],
      );
      return { result, replayed: false };
    });
  }
}
