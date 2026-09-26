import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ChallengeInventoryError,
  DrizzleChallengeInventory,
} from "./drizzle-challenge-inventory.js";

const USER_ONE = "61000000-0000-4000-8000-000000000001";
const USER_TWO = "61000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-09-20T12:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Day 48 challenge inventory against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let inventory: DrizzleChallengeInventory;
  let modelOne: string;
  let modelTwo: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    await resetDatabaseTables(testDatabase);
    inventory = new DrizzleChallengeInventory(testDatabase.client);
  }, 30_000);

  beforeEach(async () => {
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,161001,'inventory-one@example.test','inventory-one@example.test','ACTIVE',$3,$3),
              ($2,161002,'inventory-two@example.test','inventory-two@example.test','ACTIVE',$3,$3)`,
      [USER_ONE, USER_TWO, NOW],
    );
    modelOne = randomUUID();
    modelTwo = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO challenge_models
         (id,model_code,model_number,model_name,challenge_type,status,created_at,updated_at)
       VALUES ($1,'PIPZORA_PULSE',1,'Pipzora Pulse','ONE_STEP','ACTIVE',$3,$3),
              ($2,'PIPZORA_STRIKE',2,'Pipzora Strike','ONE_STEP','ACTIVE',$3,$3)`,
      [modelOne, modelTwo, NOW],
    );
  });

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function window(
    input: {
      readonly modelId?: string;
      readonly accountSize?: string;
      readonly mode?: "LIMITED" | "UNLIMITED";
      readonly overlapMode?: "ADDITIVE" | "EXCLUSIVE";
      readonly priorityRank?: number | null;
      readonly allocated?: number | null;
      readonly duration?: number;
    } = {},
  ): Promise<string> {
    const id = randomUUID();
    const mode = input.mode ?? "LIMITED";
    const overlapMode = input.overlapMode ?? "ADDITIVE";
    await testDatabase.client.query(
      `INSERT INTO challenge_inventory_windows
         (id,name,model_id,account_size,mode,overlap_mode,priority_rank,allocated_quantity,
          sold_quantity,reserved_quantity,start_at,end_at,reservation_duration_minutes,
          low_stock_threshold_percent,status,visibility,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,$9,NULL,$10,10,'ACTIVE','DISPLAYED',$9,$9,0)`,
      [
        id,
        `Window ${id}`,
        input.modelId ?? modelOne,
        input.accountSize ?? "5000",
        mode,
        overlapMode,
        overlapMode === "EXCLUSIVE" ? (input.priorityRank ?? 1) : null,
        mode === "LIMITED" ? (input.allocated ?? 1) : null,
        new Date(NOW.getTime() - 60_000),
        input.duration ?? 10,
      ],
    );
    return id;
  }

  it("aggregates additive windows, replays reservation, and converts reserved units to sold", async () => {
    const firstWindow = await window({ allocated: 1, duration: 12 });
    const secondWindow = await window({ allocated: 2, duration: 10 });
    const input = {
      userId: USER_ONE,
      idempotencyKey: "inventory-additive",
      lines: [{ modelId: modelOne, accountSize: "5000", quantity: 3 }],
      reservedAt: NOW,
    } as const;
    const reserved = await inventory.reserve(input);
    expect(reserved).toMatchObject({
      status: "ACTIVE",
      replayed: false,
      expiresAt: new Date("2026-09-20T12:10:00.000Z"),
    });
    expect(reserved.allocations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ windowId: firstWindow, quantity: 1 }),
        expect.objectContaining({ windowId: secondWindow, quantity: 2 }),
      ]),
    );
    await expect(inventory.reserve(input)).resolves.toMatchObject({
      reservationId: reserved.reservationId,
      replayed: true,
    });
    await expect(
      inventory.consume(reserved.reservationId, new Date("2026-09-20T12:05:00.000Z")),
    ).resolves.toMatchObject({ status: "CONSUMED", replayed: false });
    await expect(
      inventory.consume(reserved.reservationId, new Date("2026-09-20T12:06:00.000Z")),
    ).resolves.toMatchObject({ status: "CONSUMED", replayed: true });

    const state = await testDatabase.client.query<
      { reserved: string; sold: string; events: string } & Record<string, unknown>
    >(
      `SELECT SUM(reserved_quantity)::text AS reserved,SUM(sold_quantity)::text AS sold,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE aggregate_id=$1) AS events
         FROM challenge_inventory_windows WHERE model_id=$2`,
      [reserved.reservationId, modelOne],
    );
    expect(state.rows[0]).toEqual({ reserved: "0", sold: "3", events: "2" });
  });

  it("rolls back every line when one model-size line is unavailable", async () => {
    await window({ modelId: modelOne, allocated: 2 });
    await window({ modelId: modelTwo, allocated: 1 });
    await expect(
      inventory.reserve({
        userId: USER_ONE,
        idempotencyKey: "atomic-shortage",
        lines: [
          { modelId: modelOne, accountSize: "5000", quantity: 2 },
          { modelId: modelTwo, accountSize: "5000", quantity: 2 },
        ],
        reservedAt: NOW,
      }),
    ).rejects.toMatchObject({ code: "INVENTORY_UNAVAILABLE" });
    const state = await testDatabase.client.query<
      { reserved: string; reservations: string } & Record<string, unknown>
    >(
      `SELECT SUM(reserved_quantity)::text AS reserved,
              (SELECT COUNT(*)::text FROM challenge_inventory_reservations) AS reservations
         FROM challenge_inventory_windows`,
      [],
    );
    expect(state.rows[0]).toEqual({ reserved: "0", reservations: "0" });
  });

  it("rejects ambiguous exclusive precedence without reserving", async () => {
    await window({ overlapMode: "EXCLUSIVE", priorityRank: 1, allocated: 2 });
    await window({ overlapMode: "EXCLUSIVE", priorityRank: 1, allocated: 2 });
    await expect(
      inventory.reserve({
        userId: USER_ONE,
        idempotencyKey: "exclusive-ambiguous",
        lines: [{ modelId: modelOne, accountSize: "5000", quantity: 1 }],
        reservedAt: NOW,
      }),
    ).rejects.toBeInstanceOf(ChallengeInventoryError);
  });

  it("prevents overselling when two traders race for the final unit", async () => {
    await window({ allocated: 1 });
    const outcomes = await Promise.allSettled([
      inventory.reserve({
        userId: USER_ONE,
        idempotencyKey: "race-one",
        lines: [{ modelId: modelOne, accountSize: "5000", quantity: 1 }],
        reservedAt: NOW,
      }),
      inventory.reserve({
        userId: USER_TWO,
        idempotencyKey: "race-two",
        lines: [{ modelId: modelOne, accountSize: "5000", quantity: 1 }],
        reservedAt: NOW,
      }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const state = await testDatabase.client.query<
      { reserved_quantity: number; status: string; reservations: string } & Record<string, unknown>
    >(
      `SELECT reserved_quantity,status,
              (SELECT COUNT(*)::text FROM challenge_inventory_reservations) AS reservations
         FROM challenge_inventory_windows`,
      [],
    );
    expect(state.rows[0]).toEqual({
      reserved_quantity: 1,
      status: "SOLD_OUT",
      reservations: "1",
    });
  });

  it("reaps expired reservations and makes sold-out stock available again", async () => {
    await window({ allocated: 1 });
    const reservation = await inventory.reserve({
      userId: USER_ONE,
      idempotencyKey: "expires",
      lines: [{ modelId: modelOne, accountSize: "5000", quantity: 1 }],
      reservedAt: NOW,
    });
    await expect(inventory.reapExpired(new Date("2026-09-20T12:10:00.001Z"))).resolves.toBe(1);
    const state = await testDatabase.client.query<
      { reservation_status: string; reserved_quantity: number; window_status: string } & Record<
        string,
        unknown
      >
    >(
      `SELECT reservation.status AS reservation_status,inventory_window.reserved_quantity,
              inventory_window.status AS window_status
         FROM challenge_inventory_reservations reservation
         JOIN challenge_inventory_reservation_items item ON item.reservation_id=reservation.id
         JOIN challenge_inventory_windows inventory_window ON inventory_window.id=item.window_id
        WHERE reservation.id=$1`,
      [reservation.reservationId],
    );
    expect(state.rows[0]).toEqual({
      reservation_status: "EXPIRED",
      reserved_quantity: 0,
      window_status: "ACTIVE",
    });
  });
});
