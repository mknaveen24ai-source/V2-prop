import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { challengeModelDisplayName } from "@propfirm/shared/challenge-products";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { commerceError } from "../domain/index.js";

interface InventoryWindowAuthority extends QueryResultRow {
  readonly id: string;
  readonly name: string;
  readonly model_id: string;
  readonly account_size: string;
  readonly mode: "LIMITED" | "UNLIMITED";
  readonly overlap_mode: "ADDITIVE" | "EXCLUSIVE";
  readonly priority_rank: number | null;
  readonly allocated_quantity: number | null;
  readonly sold_quantity: number;
  readonly reserved_quantity: number;
  readonly start_at: Date;
  readonly end_at: Date | null;
  readonly reservation_duration_minutes: number;
  readonly low_stock_threshold_percent: string;
  readonly status: "SCHEDULED" | "ACTIVE" | "PAUSED" | "ENDED" | "SOLD_OUT";
  readonly visibility: "DISPLAYED" | "HIDDEN";
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly version: string | bigint;
}

function serializedWindow(row: InventoryWindowAuthority) {
  const remaining =
    row.mode === "UNLIMITED"
      ? null
      : (row.allocated_quantity ?? 0) - row.sold_quantity - row.reserved_quantity;
  const sellThroughPercent =
    row.mode === "LIMITED" && (row.allocated_quantity ?? 0) > 0
      ? ((row.sold_quantity / (row.allocated_quantity ?? 1)) * 100).toFixed(2)
      : null;
  return Object.freeze({
    id: row.id,
    name: row.name,
    modelId: row.model_id,
    accountSize: row.account_size,
    mode: row.mode,
    overlapMode: row.overlap_mode,
    priorityRank: row.priority_rank,
    allocatedQuantity: row.allocated_quantity,
    soldQuantity: row.sold_quantity,
    reservedQuantity: row.reserved_quantity,
    remainingQuantity: remaining,
    sellThroughPercent,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at?.toISOString() ?? null,
    reservationDurationMinutes: row.reservation_duration_minutes,
    lowStockThresholdPercent: row.low_stock_threshold_percent,
    lowStock:
      remaining !== null &&
      remaining > 0 &&
      (row.allocated_quantity ?? 0) > 0 &&
      (remaining / (row.allocated_quantity ?? 1)) * 100 <= Number(row.low_stock_threshold_percent),
    status: row.status,
    visibility: row.visibility,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version.toString(),
  });
}

const WINDOW_SELECT = `SELECT id,name,model_id,account_size::text,mode,overlap_mode,
       priority_rank,allocated_quantity,sold_quantity,reserved_quantity,start_at,end_at,
       reservation_duration_minutes,low_stock_threshold_percent::text,status,visibility,
       created_at,updated_at,version
  FROM challenge_inventory_windows`;

export interface CreateInventoryWindowInput {
  readonly adminId: string;
  readonly reason: string;
  readonly name: string;
  readonly modelId: string;
  readonly accountSize: "10000" | "25000" | "50000" | "100000" | "200000";
  readonly mode: "LIMITED" | "UNLIMITED";
  readonly overlapMode: "ADDITIVE" | "EXCLUSIVE";
  readonly priorityRank: number | null;
  readonly allocatedQuantity: number | null;
  readonly startAt: Date;
  readonly endAt: Date | null;
  readonly reservationDurationMinutes: number;
  readonly lowStockThresholdPercent: string;
  readonly visibility: "DISPLAYED" | "HIDDEN";
  readonly createdAt: Date;
}

export interface UpdateInventoryWindowInput {
  readonly adminId: string;
  readonly reason: string;
  readonly windowId: string;
  readonly expectedVersion: string;
  readonly updatedAt: Date;
  readonly patch: Readonly<{
    name?: string | undefined;
    mode?: "LIMITED" | "UNLIMITED" | undefined;
    overlapMode?: "ADDITIVE" | "EXCLUSIVE" | undefined;
    priorityRank?: number | null | undefined;
    allocatedQuantity?: number | null | undefined;
    endAt?: Date | null | undefined;
    reservationDurationMinutes?: number | undefined;
    lowStockThresholdPercent?: string | undefined;
    status?: "ACTIVE" | "PAUSED" | "ENDED" | undefined;
    visibility?: "DISPLAYED" | "HIDDEN" | undefined;
  }>;
}

export class DrizzleInventoryAdministration {
  constructor(private readonly database: DatabaseClient) {}

  async list() {
    const [windows, reservations, model] = await Promise.all([
      this.database.query<InventoryWindowAuthority>(
        `${WINDOW_SELECT} ORDER BY start_at DESC,id`,
        [],
      ),
      this.database.query<
        {
          id: string;
          user_id: string;
          status: string;
          expires_at: Date;
          created_at: Date;
          item_count: number;
          quantity: number;
        } & QueryResultRow
      >(
        `SELECT reservation.id,reservation.user_id,reservation.status,reservation.expires_at,
                reservation.created_at,COUNT(item.id)::int AS item_count,
                COALESCE(SUM(item.quantity),0)::int AS quantity
           FROM challenge_inventory_reservations reservation
           LEFT JOIN challenge_inventory_reservation_items item
             ON item.reservation_id=reservation.id
          GROUP BY reservation.id
          ORDER BY reservation.created_at DESC LIMIT 500`,
        [],
      ),
      this.database.query<{ id: string; name: string } & QueryResultRow>(
        "SELECT id,model_name AS name FROM challenge_models WHERE model_code='PIPZORA_ONE_STEP' AND challenge_type='ONE_STEP' AND status='ACTIVE'",
        [],
      ),
    ]);
    if (model.rows.length !== 1) throw new Error("CHALLENGE_RULE_CONFIGURATION_INVALID");
    return Object.freeze({
      currentModel: Object.freeze({
        ...model.rows[0]!,
        name: challengeModelDisplayName(model.rows[0]!.name),
      }),
      windows: Object.freeze(windows.rows.map(serializedWindow)),
      reservations: Object.freeze(
        reservations.rows.map((row) =>
          Object.freeze({
            id: row.id,
            userId: row.user_id,
            status: row.status,
            expiresAt: row.expires_at.toISOString(),
            createdAt: row.created_at.toISOString(),
            lineCount: row.item_count,
            quantity: row.quantity,
          }),
        ),
      ),
    });
  }

  create(input: CreateInventoryWindowInput) {
    return withTransaction(this.database.pool, async (transaction) => {
      const permitted = await transaction.query(
        `SELECT product.id FROM challenge_products product JOIN challenge_models model ON model.id=product.model_id
          WHERE model.id=$1 AND model.model_code='PIPZORA_ONE_STEP' AND model.status='ACTIVE'
            AND model.challenge_type='ONE_STEP' AND product.status='ACTIVE' AND product.billing_kind='WEEKLY'
            AND product.account_size=$2 FOR SHARE OF model,product`,
        [input.modelId, input.accountSize],
      );
      if (permitted.rowCount !== 1)
        throw commerceError("CHALLENGE_PRODUCT_NOT_FOUND", "A current weekly product is required");
      const id = randomUUID();
      const result = await transaction.query<InventoryWindowAuthority>(
        `INSERT INTO challenge_inventory_windows
           (id,name,model_id,account_size,mode,overlap_mode,priority_rank,allocated_quantity,
            sold_quantity,reserved_quantity,start_at,end_at,reservation_duration_minutes,
            low_stock_threshold_percent,status,visibility,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,$9,$10,$11,$12,
                 CASE WHEN $9>$13 THEN 'SCHEDULED' ELSE 'ACTIVE' END,$14,$13,$13,0)
         RETURNING id,name,model_id,account_size::text,mode,overlap_mode,priority_rank,
                   allocated_quantity,sold_quantity,reserved_quantity,start_at,end_at,
                   reservation_duration_minutes,low_stock_threshold_percent::text,status,
                   visibility,created_at,updated_at,version`,
        [
          id,
          input.name,
          input.modelId,
          input.accountSize,
          input.mode,
          input.overlapMode,
          input.priorityRank,
          input.allocatedQuantity,
          input.startAt,
          input.endAt,
          input.reservationDurationMinutes,
          input.lowStockThresholdPercent,
          input.createdAt,
          input.visibility,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error("Inventory window insert returned no row");
      await transaction.query(
        `INSERT INTO rule_audit_history
           (id,admin_id,target_entity,attribute_name,old_value,new_value,reason,
            effective_timestamp,affected_scope,rule_version,created_at)
         VALUES ($1,$2,$3,'inventory_window','null'::jsonb,$4::jsonb,$5,$6,
                 'ACTIVE_AND_FUTURE',1,$6)`,
        [
          randomUUID(),
          input.adminId,
          `challenge_inventory_window:${id}`,
          JSON.stringify(serializedWindow(row)),
          input.reason,
          input.createdAt,
        ],
      );
      await recordAdminAuditEvent(transaction, {
        targetId: id,
        after: { ...serializedWindow(row), reason: input.reason },
      });
      return serializedWindow(row);
    });
  }

  update(input: UpdateInventoryWindowInput) {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<InventoryWindowAuthority>(
        `${WINDOW_SELECT} WHERE id=$1 FOR UPDATE`,
        [input.windowId],
      );
      const old = selected.rows[0];
      if (old === undefined)
        throw commerceError("INVENTORY_WINDOW_NOT_FOUND", "Inventory window was not found");
      if (old.version.toString() !== input.expectedVersion) {
        throw commerceError("STALE_INVENTORY_WINDOW", "Inventory window version is stale");
      }
      const mode = input.patch.mode ?? old.mode;
      const overlapMode = input.patch.overlapMode ?? old.overlap_mode;
      const allocatedQuantity =
        mode === "UNLIMITED"
          ? null
          : input.patch.allocatedQuantity === undefined
            ? old.allocated_quantity
            : input.patch.allocatedQuantity;
      if (
        mode === "LIMITED" &&
        (allocatedQuantity === null ||
          allocatedQuantity < old.sold_quantity + old.reserved_quantity)
      ) {
        throw commerceError(
          "INVENTORY_ALLOCATION_TOO_LOW",
          "Allocation cannot be below sold plus reserved inventory",
        );
      }
      const priorityRank =
        overlapMode === "ADDITIVE"
          ? null
          : input.patch.priorityRank === undefined
            ? old.priority_rank
            : input.patch.priorityRank;
      if (overlapMode === "EXCLUSIVE" && priorityRank === null) {
        throw commerceError(
          "INVENTORY_PRIORITY_REQUIRED",
          "Exclusive windows require explicit priority",
        );
      }
      let status = input.patch.status ?? old.status;
      if (
        status === "ACTIVE" &&
        mode === "LIMITED" &&
        allocatedQuantity === old.sold_quantity + old.reserved_quantity
      ) {
        status = "SOLD_OUT";
      }
      const updated = await transaction.query<InventoryWindowAuthority>(
        `UPDATE challenge_inventory_windows SET
           name=$2,mode=$3,overlap_mode=$4,priority_rank=$5,allocated_quantity=$6,end_at=$7,
           reservation_duration_minutes=$8,low_stock_threshold_percent=$9,status=$10,
           visibility=$11,updated_at=$12,version=version+1
         WHERE id=$1 AND version=$13
         RETURNING id,name,model_id,account_size::text,mode,overlap_mode,priority_rank,
                   allocated_quantity,sold_quantity,reserved_quantity,start_at,end_at,
                   reservation_duration_minutes,low_stock_threshold_percent::text,status,
                   visibility,created_at,updated_at,version`,
        [
          input.windowId,
          input.patch.name ?? old.name,
          mode,
          overlapMode,
          priorityRank,
          allocatedQuantity,
          input.patch.endAt === undefined ? old.end_at : input.patch.endAt,
          input.patch.reservationDurationMinutes ?? old.reservation_duration_minutes,
          input.patch.lowStockThresholdPercent ?? old.low_stock_threshold_percent,
          status,
          input.patch.visibility ?? old.visibility,
          input.updatedAt,
          BigInt(input.expectedVersion),
        ],
      );
      const next = updated.rows[0];
      if (next === undefined)
        throw commerceError("STALE_INVENTORY_WINDOW", "Inventory window version changed");
      await transaction.query(
        `INSERT INTO rule_audit_history
           (id,admin_id,target_entity,attribute_name,old_value,new_value,reason,
            effective_timestamp,affected_scope,rule_version,created_at)
         VALUES ($1,$2,$3,'inventory_window',$4::jsonb,$5::jsonb,$6,$7,
                 'ACTIVE_AND_FUTURE',$8,$7)`,
        [
          randomUUID(),
          input.adminId,
          `challenge_inventory_window:${input.windowId}`,
          JSON.stringify(serializedWindow(old)),
          JSON.stringify(serializedWindow(next)),
          input.reason,
          input.updatedAt,
          Number(BigInt(next.version)),
        ],
      );
      await recordAdminAuditEvent(transaction, {
        before: serializedWindow(old),
        after: { ...serializedWindow(next), reason: input.reason },
      });
      return serializedWindow(next);
    });
  }
}
