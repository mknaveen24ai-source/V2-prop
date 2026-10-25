import { createHash, randomUUID } from "node:crypto";
import {
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { PROP_VENTURAS_ACCOUNT_SIZES } from "@propfirm/shared/challenge-products";
import { decimalFromString } from "@propfirm/shared/decimal";

export interface InventoryReservationLine {
  readonly modelId: string;
  readonly accountSize: string;
  readonly quantity: number;
}

export interface InventoryReservationAllocation extends InventoryReservationLine {
  readonly windowId: string;
}

export interface InventoryReservationResult {
  readonly reservationId: string;
  readonly status: "ACTIVE" | "CONSUMED" | "EXPIRED" | "RELEASED";
  readonly expiresAt: Date;
  readonly allocations: readonly InventoryReservationAllocation[];
  readonly replayed: boolean;
}

export class ChallengeInventoryError extends Error {
  constructor(
    readonly code:
      | "INVALID_INVENTORY_REQUEST"
      | "IDEMPOTENCY_KEY_CONFLICT"
      | "INVENTORY_UNAVAILABLE"
      | "EXCLUSIVE_WINDOW_AMBIGUOUS"
      | "RESERVATION_NOT_FOUND"
      | "RESERVATION_NOT_ACTIVE"
      | "RESERVATION_EXPIRED",
    message: string,
  ) {
    super(message);
    this.name = "ChallengeInventoryError";
  }
}

interface ReservationRow extends QueryResultRow {
  readonly id: string;
  readonly request_fingerprint: string;
  readonly status: InventoryReservationResult["status"];
  readonly expires_at: Date;
}

interface ReservationItemRow extends QueryResultRow {
  readonly window_id: string;
  readonly model_id: string;
  readonly account_size: string;
  readonly quantity: number;
}

interface WindowRow extends QueryResultRow {
  readonly id: string;
  readonly model_id: string;
  readonly account_size: string;
  readonly mode: "LIMITED" | "UNLIMITED";
  readonly overlap_mode: "ADDITIVE" | "EXCLUSIVE";
  readonly priority_rank: number | null;
  readonly allocated_quantity: number | null;
  readonly sold_quantity: number;
  readonly reserved_quantity: number;
  readonly reservation_duration_minutes: number;
}

interface ReapReservationRow extends ReservationRow {
  readonly user_id: string;
}

function canonicalSize(value: string): string {
  const parsed = decimalFromString(value);
  const canonical = parsed.toFixed(8);
  if (parsed.equals(canonical) && PROP_VENTURAS_ACCOUNT_SIZES.some((size) => size === canonical)) {
    return parsed.toFixed(0);
  }
  throw new ChallengeInventoryError(
    "INVALID_INVENTORY_REQUEST",
    "Inventory account size must be a current weekly tier",
  );
}

function normalizeLines(
  lines: readonly InventoryReservationLine[],
): readonly InventoryReservationLine[] {
  if (lines.length === 0) {
    throw new ChallengeInventoryError(
      "INVALID_INVENTORY_REQUEST",
      "At least one inventory line is required",
    );
  }
  const combined = new Map<string, InventoryReservationLine>();
  for (const line of lines) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(line.modelId)) {
      throw new ChallengeInventoryError("INVALID_INVENTORY_REQUEST", "Invalid model ID");
    }
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 10) {
      throw new ChallengeInventoryError(
        "INVALID_INVENTORY_REQUEST",
        "Inventory quantity must be an integer from 1 through 10",
      );
    }
    const accountSize = canonicalSize(line.accountSize);
    const key = `${line.modelId}:${accountSize}`;
    const prior = combined.get(key);
    combined.set(key, {
      modelId: line.modelId,
      accountSize,
      quantity: (prior?.quantity ?? 0) + line.quantity,
    });
  }
  const normalized = [...combined.values()].sort(
    (left, right) =>
      left.modelId.localeCompare(right.modelId) ||
      left.accountSize.localeCompare(right.accountSize),
  );
  const total = normalized.reduce((sum, line) => sum + line.quantity, 0);
  if (total > 10 || normalized.some((line) => line.quantity > 10)) {
    throw new ChallengeInventoryError(
      "INVALID_INVENTORY_REQUEST",
      "An inventory reservation cannot exceed 10 challenge accounts",
    );
  }
  return Object.freeze(normalized.map((line) => Object.freeze(line)));
}

function fingerprint(lines: readonly InventoryReservationLine[]): string {
  return createHash("sha256").update(JSON.stringify(lines)).digest("hex");
}

function available(window: WindowRow): number | null {
  return window.mode === "UNLIMITED"
    ? null
    : (window.allocated_quantity ?? 0) - window.sold_quantity - window.reserved_quantity;
}

async function loadAllocations(
  transaction: DatabaseTransaction,
  reservationId: string,
): Promise<readonly InventoryReservationAllocation[]> {
  const items = await transaction.query<ReservationItemRow>(
    `SELECT window_id,model_id,account_size,quantity
       FROM challenge_inventory_reservation_items
      WHERE reservation_id=$1 ORDER BY model_id,account_size,window_id`,
    [reservationId],
  );
  return Object.freeze(
    items.rows.map((item) =>
      Object.freeze({
        windowId: item.window_id,
        modelId: item.model_id,
        accountSize: item.account_size,
        quantity: item.quantity,
      }),
    ),
  );
}

async function appendInventoryOutbox(
  transaction: DatabaseTransaction,
  input: {
    readonly eventType:
      "ChallengeInventoryReserved" | "ChallengeInventoryConsumed" | "ChallengeInventoryReleased";
    readonly reservationId: string;
    readonly occurredAt: Date;
    readonly payload: Record<string, unknown>;
  },
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at,attempt_count)
     VALUES ($1,$2,'ChallengeInventoryReservation',$3,$4::jsonb,$5,$5,NULL,0)`,
    [
      randomUUID(),
      input.eventType,
      input.reservationId,
      JSON.stringify(input.payload),
      input.occurredAt,
    ],
  );
}

function reservationResult(
  reservation: ReservationRow,
  allocations: readonly InventoryReservationAllocation[],
): Omit<InventoryReservationResult, "replayed"> {
  return {
    reservationId: reservation.id,
    status: reservation.status,
    expiresAt: reservation.expires_at,
    allocations,
  };
}

export class DrizzleChallengeInventory {
  constructor(private readonly database: DatabaseClient) {}

  reserve(input: {
    readonly userId: string;
    readonly idempotencyKey: string;
    readonly lines: readonly InventoryReservationLine[];
    readonly reservedAt: Date;
  }): Promise<InventoryReservationResult> {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(input.idempotencyKey)) {
      throw new ChallengeInventoryError(
        "INVALID_INVENTORY_REQUEST",
        "Invalid inventory idempotency key",
      );
    }
    if (!Number.isFinite(input.reservedAt.getTime())) {
      throw new ChallengeInventoryError("INVALID_INVENTORY_REQUEST", "Invalid reservation time");
    }
    const lines = normalizeLines(input.lines);
    const requestFingerprint = fingerprint(lines);
    return withTransaction(this.database.pool, async (transaction) => {
      await transaction.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [
        `${input.userId}:${input.idempotencyKey}`,
      ]);
      const replay = await transaction.query<ReservationRow>(
        `SELECT id,request_fingerprint,status,expires_at
           FROM challenge_inventory_reservations
          WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE`,
        [input.userId, input.idempotencyKey],
      );
      const existing = replay.rows[0];
      if (existing !== undefined) {
        if (existing.request_fingerprint !== requestFingerprint) {
          throw new ChallengeInventoryError(
            "IDEMPOTENCY_KEY_CONFLICT",
            "Inventory idempotency key was reused for different items",
          );
        }
        return Object.freeze({
          reservationId: existing.id,
          status: existing.status,
          expiresAt: existing.expires_at,
          allocations: await loadAllocations(transaction, existing.id),
          replayed: true,
        });
      }

      await transaction.query(
        `UPDATE challenge_inventory_windows
            SET status='ENDED',updated_at=$1,version=version+1
          WHERE status IN ('SCHEDULED','ACTIVE','SOLD_OUT') AND end_at IS NOT NULL AND end_at <= $1`,
        [input.reservedAt],
      );
      await transaction.query(
        `UPDATE challenge_inventory_windows
            SET status=CASE
                  WHEN mode='LIMITED' AND allocated_quantity=sold_quantity+reserved_quantity
                    THEN 'SOLD_OUT'
                  ELSE 'ACTIVE'
                END,
                updated_at=$1,version=version+1
          WHERE status='SCHEDULED' AND start_at <= $1 AND (end_at IS NULL OR end_at > $1)`,
        [input.reservedAt],
      );

      const allocations: InventoryReservationAllocation[] = [];
      const usedWindows = new Map<string, WindowRow>();
      let durationMinutes = 60;
      for (const line of lines) {
        const selected = await transaction.query<WindowRow>(
          `SELECT id,model_id,account_size,mode,overlap_mode,priority_rank,
                  allocated_quantity,sold_quantity,reserved_quantity,reservation_duration_minutes
             FROM challenge_inventory_windows
            WHERE model_id=$1 AND account_size=$2 AND status='ACTIVE'
              AND start_at <= $3 AND (end_at IS NULL OR end_at > $3)
            ORDER BY CASE WHEN overlap_mode='EXCLUSIVE' THEN 0 ELSE 1 END,
                     priority_rank NULLS LAST,start_at,id
            FOR UPDATE`,
          [line.modelId, line.accountSize, input.reservedAt],
        );
        const exclusives = selected.rows.filter((window) => window.overlap_mode === "EXCLUSIVE");
        let windows: readonly WindowRow[];
        if (exclusives.length > 0) {
          const winningRank = exclusives[0]?.priority_rank;
          const winners = exclusives.filter((window) => window.priority_rank === winningRank);
          if (winners.length !== 1) {
            throw new ChallengeInventoryError(
              "EXCLUSIVE_WINDOW_AMBIGUOUS",
              "Exclusive inventory windows require one explicit winning priority",
            );
          }
          windows = winners;
        } else {
          windows = selected.rows.filter((window) => window.overlap_mode === "ADDITIVE");
        }
        let needed = line.quantity;
        for (const window of windows) {
          const remaining = available(window);
          const quantity = remaining === null ? needed : Math.min(needed, Math.max(0, remaining));
          if (quantity === 0) continue;
          allocations.push({
            windowId: window.id,
            modelId: line.modelId,
            accountSize: line.accountSize,
            quantity,
          });
          usedWindows.set(window.id, window);
          durationMinutes = Math.min(durationMinutes, window.reservation_duration_minutes);
          needed -= quantity;
          if (needed === 0) break;
        }
        if (needed !== 0) {
          throw new ChallengeInventoryError(
            "INVENTORY_UNAVAILABLE",
            `Insufficient inventory for ${line.modelId} ${line.accountSize}`,
          );
        }
      }

      const reservationId = randomUUID();
      const expiresAt = new Date(input.reservedAt.getTime() + durationMinutes * 60_000);
      await transaction.query(
        `INSERT INTO challenge_inventory_reservations
           (id,user_id,idempotency_key,request_fingerprint,status,expires_at,created_at,updated_at,
            consumed_at,released_at)
         VALUES ($1,$2,$3,$4,'ACTIVE',$5,$6,$6,NULL,NULL)`,
        [
          reservationId,
          input.userId,
          input.idempotencyKey,
          requestFingerprint,
          expiresAt,
          input.reservedAt,
        ],
      );
      for (const allocation of allocations) {
        if (!usedWindows.has(allocation.windowId))
          throw new Error("Locked inventory window is missing");
        await transaction.query(
          `UPDATE challenge_inventory_windows
              SET reserved_quantity=reserved_quantity+$2,
                  status=CASE
                    WHEN mode='LIMITED' AND allocated_quantity=sold_quantity+reserved_quantity+$2
                      THEN 'SOLD_OUT'
                    ELSE status
                  END,
                  updated_at=$3,version=version+1
            WHERE id=$1`,
          [allocation.windowId, allocation.quantity, input.reservedAt],
        );
        await transaction.query(
          `INSERT INTO challenge_inventory_reservation_items
             (id,reservation_id,window_id,model_id,account_size,quantity,created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            randomUUID(),
            reservationId,
            allocation.windowId,
            allocation.modelId,
            allocation.accountSize,
            allocation.quantity,
            input.reservedAt,
          ],
        );
      }
      await appendInventoryOutbox(transaction, {
        eventType: "ChallengeInventoryReserved",
        reservationId,
        occurredAt: input.reservedAt,
        payload: {
          reservationId,
          userId: input.userId,
          expiresAt: expiresAt.toISOString(),
          allocations,
        },
      });
      return Object.freeze({
        reservationId,
        status: "ACTIVE" as const,
        expiresAt,
        allocations: Object.freeze(allocations.map((allocation) => Object.freeze(allocation))),
        replayed: false,
      });
    });
  }

  consume(reservationId: string, consumedAt: Date): Promise<InventoryReservationResult> {
    return withTransaction(this.database.pool, (transaction) =>
      this.consumeInTransaction(transaction, reservationId, consumedAt),
    );
  }

  async consumeInTransaction(
    transaction: DatabaseTransaction,
    reservationId: string,
    consumedAt: Date,
  ): Promise<InventoryReservationResult> {
    const selected = await transaction.query<ReservationRow>(
      `SELECT id,request_fingerprint,status,expires_at
           FROM challenge_inventory_reservations WHERE id=$1 FOR UPDATE`,
      [reservationId],
    );
    const reservation = selected.rows[0];
    if (reservation === undefined) {
      throw new ChallengeInventoryError("RESERVATION_NOT_FOUND", "Inventory reservation not found");
    }
    const allocations = await loadAllocations(transaction, reservation.id);
    if (reservation.status === "CONSUMED") {
      return Object.freeze({ ...reservationResult(reservation, allocations), replayed: true });
    }
    if (reservation.status !== "ACTIVE") {
      throw new ChallengeInventoryError(
        "RESERVATION_NOT_ACTIVE",
        "Inventory reservation is not active",
      );
    }
    if (consumedAt >= reservation.expires_at) {
      throw new ChallengeInventoryError(
        "RESERVATION_EXPIRED",
        "Inventory reservation expired before payment confirmation",
      );
    }
    for (const allocation of [...allocations].sort((a, b) =>
      a.windowId.localeCompare(b.windowId),
    )) {
      await transaction.query(`SELECT id FROM challenge_inventory_windows WHERE id=$1 FOR UPDATE`, [
        allocation.windowId,
      ]);
      const updated = await transaction.query(
        `UPDATE challenge_inventory_windows
              SET reserved_quantity=reserved_quantity-$2,sold_quantity=sold_quantity+$2,
                  updated_at=$3,version=version+1
            WHERE id=$1 AND reserved_quantity >= $2`,
        [allocation.windowId, allocation.quantity, consumedAt],
      );
      if (updated.rowCount !== 1) throw new Error("Reserved inventory counter is inconsistent");
    }
    await transaction.query(
      `UPDATE challenge_inventory_reservations
            SET status='CONSUMED',consumed_at=$2,updated_at=$2
          WHERE id=$1 AND status='ACTIVE'`,
      [reservation.id, consumedAt],
    );
    await appendInventoryOutbox(transaction, {
      eventType: "ChallengeInventoryConsumed",
      reservationId: reservation.id,
      occurredAt: consumedAt,
      payload: { reservationId: reservation.id, allocations },
    });
    return Object.freeze({
      reservationId: reservation.id,
      status: "CONSUMED",
      expiresAt: reservation.expires_at,
      allocations,
      replayed: false,
    });
  }

  release(reservationId: string, releasedAt: Date): Promise<InventoryReservationResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<ReservationRow>(
        `SELECT id,request_fingerprint,status,expires_at
           FROM challenge_inventory_reservations WHERE id=$1 FOR UPDATE`,
        [reservationId],
      );
      const reservation = selected.rows[0];
      if (reservation === undefined) {
        throw new ChallengeInventoryError(
          "RESERVATION_NOT_FOUND",
          "Inventory reservation not found",
        );
      }
      const allocations = await loadAllocations(transaction, reservation.id);
      if (reservation.status === "RELEASED" || reservation.status === "EXPIRED") {
        return Object.freeze({ ...reservationResult(reservation, allocations), replayed: true });
      }
      if (reservation.status !== "ACTIVE") {
        throw new ChallengeInventoryError(
          "RESERVATION_NOT_ACTIVE",
          "Inventory reservation is not active",
        );
      }
      for (const allocation of [...allocations].sort((a, b) =>
        a.windowId.localeCompare(b.windowId),
      )) {
        await transaction.query(
          `SELECT id FROM challenge_inventory_windows WHERE id=$1 FOR UPDATE`,
          [allocation.windowId],
        );
        const updated = await transaction.query(
          `UPDATE challenge_inventory_windows
              SET reserved_quantity=reserved_quantity-$2,
                  status=CASE WHEN status='SOLD_OUT' AND (end_at IS NULL OR end_at>$3)
                    THEN 'ACTIVE' ELSE status END,
                  updated_at=$3,version=version+1
            WHERE id=$1 AND reserved_quantity >= $2`,
          [allocation.windowId, allocation.quantity, releasedAt],
        );
        if (updated.rowCount !== 1) throw new Error("Reserved inventory counter is inconsistent");
      }
      await transaction.query(
        `UPDATE challenge_inventory_reservations
            SET status='RELEASED',released_at=$2,updated_at=$2
          WHERE id=$1 AND status='ACTIVE'`,
        [reservation.id, releasedAt],
      );
      await appendInventoryOutbox(transaction, {
        eventType: "ChallengeInventoryReleased",
        reservationId: reservation.id,
        occurredAt: releasedAt,
        payload: { reservationId: reservation.id, reason: "CHECKOUT_FAILED", allocations },
      });
      return Object.freeze({
        reservationId: reservation.id,
        status: "RELEASED",
        expiresAt: reservation.expires_at,
        allocations,
        replayed: false,
      });
    });
  }

  async reapExpired(reapedAt: Date, limit = 100): Promise<number> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
      throw new ChallengeInventoryError("INVALID_INVENTORY_REQUEST", "Invalid reaper batch size");
    }
    return withTransaction(
      this.database.pool,
      async (transaction) => {
        const selected = await transaction.query<ReapReservationRow>(
          `SELECT id,user_id,request_fingerprint,status,expires_at
           FROM challenge_inventory_reservations
          WHERE status='ACTIVE' AND expires_at <= $1
          ORDER BY expires_at,id FOR UPDATE SKIP LOCKED LIMIT $2`,
          [reapedAt, limit],
        );
        const allocationsByReservation = new Map<
          string,
          readonly InventoryReservationAllocation[]
        >();
        const windowIds = new Set<string>();
        for (const reservation of selected.rows) {
          const allocations = await loadAllocations(transaction, reservation.id);
          allocationsByReservation.set(reservation.id, allocations);
          for (const allocation of allocations) windowIds.add(allocation.windowId);
        }
        for (const windowId of [...windowIds].sort()) {
          await transaction.query(
            `SELECT id FROM challenge_inventory_windows WHERE id=$1 FOR UPDATE`,
            [windowId],
          );
        }
        for (const reservation of selected.rows) {
          const allocations = allocationsByReservation.get(reservation.id) ?? [];
          for (const allocation of allocations) {
            const updated = await transaction.query(
              `UPDATE challenge_inventory_windows
                SET reserved_quantity=reserved_quantity-$2,
                    status=CASE
                      WHEN status='SOLD_OUT' AND (end_at IS NULL OR end_at>$3) THEN 'ACTIVE'
                      ELSE status
                    END,
                    updated_at=$3,version=version+1
              WHERE id=$1 AND reserved_quantity >= $2`,
              [allocation.windowId, allocation.quantity, reapedAt],
            );
            if (updated.rowCount !== 1)
              throw new Error("Reserved inventory counter is inconsistent");
          }
          await transaction.query(
            `UPDATE challenge_inventory_reservations
              SET status='EXPIRED',released_at=$2,updated_at=$2
            WHERE id=$1 AND status='ACTIVE'`,
            [reservation.id, reapedAt],
          );
          await appendInventoryOutbox(transaction, {
            eventType: "ChallengeInventoryReleased",
            reservationId: reservation.id,
            occurredAt: reapedAt,
            payload: { reservationId: reservation.id, reason: "EXPIRED", allocations },
          });
        }
        return selected.rows.length;
      },
      {
        maximumAttempts: 3,
        initialRetryDelayMilliseconds: 25,
        lockTimeoutMilliseconds: 2_000,
        statementTimeoutMilliseconds: 15_000,
      },
    );
  }
}
