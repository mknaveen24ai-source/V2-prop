/**
 * PV-PROD-READY-001 P0-9: parallel rolling purchases by ONE trader must never freeze the API pool.
 *
 * Captured on the security stack: 20 parallel `POST /billing/subscriptions` by one trader left one
 * transaction `idle in transaction` holding the buyer's `users` row lock while it waited for a second
 * pool connection, and the other nine pool connections waited on that row lock. Postgres cannot see
 * that cycle (one edge is inside the Node pool), so nothing ever recovered.
 *
 * The service is constructed plainly, with the same collaborators `RollingBillingModule` builds and
 * no special option, on a pool smaller than the burst. More purchases than pool connections start
 * together; the test fails fast with `pg_stat_activity` evidence when they freeze,
 * and otherwise checks the business outcome: accepted purchases never exceed the per-trader capacity,
 * every refusal carries the existing `ACCOUNT_CAPACITY_EXCEEDED` code, and the rows match.
 */
import { randomUUID } from "node:crypto";
import { createDatabaseClient, type DatabaseClient } from "@propfirm/database";
import { type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { SystemClock } from "@propfirm/shared/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openFactoryDatabase, seedUser } from "../affiliates/affiliate-test-fixtures.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { deployRollingCatalog } from "../commerce/testing/payment-test-database.js";
import { RollingBillingService } from "./rolling-billing-service.js";

const APPLICATION = "p0-9-purchase-pool";
const POOL_MAX = 3;
/** A healthy burst finishes in well under a second per purchase; a freeze never finishes. */
const FREEZE_DEADLINE_MS = 15_000;

/** A plainly constructed service (the module's constructions, no special option) on `database`. */
function plainRollingService(database: DatabaseClient): RollingBillingService {
  const clock = new SystemClock();
  const creation = new CreateChallengeUseCase(
    new DrizzleChallengeLifecyclePersistence(database),
    new DrizzleChallengeRiskBootstrap(),
    new UtcEvaluationTradingDay(),
    clock,
    { generate: randomUUID },
  );
  const commerce = new DrizzleCommercePersistence(database);
  return new RollingBillingService({
    database,
    clock,
    orders: new CreateChallengeOrderUseCase(
      commerce,
      creation,
      new DrizzleActiveChallengeRuleResolver(database),
      clock,
      { generate: randomUUID },
    ),
    fulfillment: new FulfillPaidChallengeOrderUseCase(commerce, creation, clock),
  });
}

describe("rolling purchase pool safety (P0-9)", () => {
  let db: IsolatedTestDatabase;
  let productId: string;

  const row = async <T extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<T> => {
    const found = (await db.client.query<T>(sql, [...params])).rows[0];
    if (found === undefined) throw new Error(`ROW_EXPECTED: ${sql.slice(0, 80)}`);
    return found;
  };

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await deployRollingCatalog(db);
    await db.client.query(
      "UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'",
      [new Date("2026-01-01T00:00:00Z")],
    );
    productId = (
      await row<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND challenge_type='ONE_STEP' AND account_size=10000 AND status='ACTIVE'",
      )
    ).id;
  }, 120_000);

  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  /** The small pool's sessions, for the failure message. */
  async function poolSessions() {
    return (
      await db.client.query<{ state: string; wait: string | null; query: string }>(
        `SELECT state, wait_event_type AS wait, left(query, 120) AS query FROM pg_stat_activity
          WHERE datname = current_database() AND application_name = $1 ORDER BY state`,
        [APPLICATION],
      )
    ).rows;
  }

  it("more parallel purchases by one trader than pool connections all finish within capacity", async () => {
    const userId = await seedUser(db, new Date());
    const capacity = Number(
      (
        await row<{ cap: number }>(
          "SELECT max_active_challenges_per_user AS cap FROM platform_limits WHERE id = 1",
        )
      ).cap,
    );
    const attempts = Math.max(capacity + 2, POOL_MAX * 2);
    const connectionString = db.client.pool.options.connectionString;
    if (connectionString === undefined) throw new Error("ISOLATED_DATABASE_URL_MISSING");
    const small = createDatabaseClient({
      databaseUrl: connectionString,
      pool: { max: POOL_MAX, application_name: APPLICATION },
    });
    // Only the freeze cleanup terminates sessions; an idle client's error must not crash the run.
    small.pool.on("error", () => undefined);
    small.pool.on("connect", (client) => client.on("error", () => undefined));
    try {
      const rolling = plainRollingService(small);
      const settled = Promise.allSettled(
        Array.from({ length: attempts }, () =>
          rolling.issue({
            userId,
            kind: "PURCHASE",
            productId,
            weeks: 1,
            idempotencyKey: randomUUID(),
          }),
        ),
      );
      let timer: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([
        settled,
        new Promise<"FROZEN">((resolve) => {
          timer = setTimeout(() => resolve("FROZEN"), FREEZE_DEADLINE_MS);
        }),
      ]);
      clearTimeout(timer);
      if (outcome === "FROZEN") {
        const sessions = await poolSessions();
        // Unblock the cycle (it re-forms on fresh connections) until the burst settles, so the
        // isolated database can be dropped.
        let done = false;
        void settled.then(() => {
          done = true;
        });
        for (let round = 0; !done && round < 50; round += 1) {
          await db.client.query(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1",
            [APPLICATION],
          );
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error(
          `POOL_FROZEN: ${attempts} purchases on a ${POOL_MAX}-connection pool did not finish in ${FREEZE_DEADLINE_MS} ms; sessions=${JSON.stringify(sessions)}`,
        );
      }

      const issued = outcome.filter(
        (result) => result.status === "fulfilled" && result.value.outcome === "ISSUED",
      );
      const refusedCodes = outcome
        .filter((result) => result.status === "rejected")
        .map((result) => (result.reason as { code?: string }).code ?? String(result.reason));
      expect(issued.length + refusedCodes.length).toBe(attempts);
      expect(issued.length).toBeLessThanOrEqual(capacity);
      // The buyer's row lock serializes the burst, so every free slot is taken and the rest refused.
      expect(issued.length).toBe(Math.min(capacity, attempts));
      expect(new Set(refusedCodes)).toEqual(
        new Set(refusedCodes.length === 0 ? [] : ["ACCOUNT_CAPACITY_EXCEEDED"]),
      );

      const counts = await row<{
        subscriptions: number;
        obligations: number;
        checkouts: number;
        reserved: number;
      }>(
        `SELECT (SELECT count(*)::int FROM weekly_subscriptions WHERE user_id = $1) AS subscriptions,
                (SELECT count(*)::int FROM billing_obligations o JOIN weekly_subscriptions s ON s.id = o.subscription_id
                  WHERE s.user_id = $1) AS obligations,
                (SELECT count(*)::int FROM challenge_checkouts WHERE user_id = $1) AS checkouts,
                (SELECT COALESCE(sum(quantity), 0)::int FROM challenge_checkouts
                  WHERE user_id = $1 AND status = 'AWAITING_PAYMENT') AS reserved`,
        [userId],
      );
      expect(counts).toEqual({
        subscriptions: issued.length,
        obligations: issued.length,
        checkouts: issued.length,
        reserved: issued.length,
      });
      expect((await poolSessions()).filter((s) => s.state === "idle in transaction")).toEqual([]);
    } finally {
      // Bounded: after a freeze a terminated client may never be returned to the pool.
      await Promise.race([small.close(), new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
  }, 60_000);
});
