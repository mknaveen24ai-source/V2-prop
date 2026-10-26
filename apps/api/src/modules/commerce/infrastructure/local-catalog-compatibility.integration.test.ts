import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { ChallengeOrderId, UserId } from "@propfirm/contracts/ids";
import { applyHistoricalRetentionMigrations } from "@propfirm/database";
import {
  applyPropVenturasRenameMigration,
  authorizeDestructiveTestDatabase,
  createHistoricalMigrationFolder,
  createHistoricalRetentionV1Folder,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  protectedHistoricalEvidence,
  seedHistoricalCatalogFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { WeeklyBillingCalendar } from "@propfirm/shared/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { WeeklyBillingService } from "../../billing/weekly-billing-service.js";
import { CreateChallengeUseCase } from "../../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
} from "../../challenges/infrastructure/index.js";
import { CommerceApiUseCases, CreateChallengeOrderUseCase } from "../application/index.js";
import { CommerceApiController } from "../presentation/commerce-api.controller.js";
import { DrizzleActiveChallengeRuleResolver } from "./drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommercePersistence } from "./drizzle-commerce-persistence.js";
import { DrizzleCommerceReadPersistence } from "./drizzle-commerce-read-persistence.js";

const folder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("retained catalog uses unchanged production sale boundaries", () => {
  let database: IsolatedTestDatabase;
  let prefix: string;
  let ids: Awaited<ReturnType<typeof seedHistoricalCatalogFixture>>;
  let app: INestApplication;
  let url: string;
  let reads: DrizzleCommerceReadPersistence;
  let orders: CreateChallengeOrderUseCase;
  let billing: WeeklyBillingService;
  // The reviewed historical-retention-v1 lineage covers originals 0000-0047 only.
  let v1: string;
  beforeAll(async () => {
    v1 = await createHistoricalRetentionV1Folder(folder);
    prefix = await createHistoricalMigrationFolder(v1);
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: prefix,
    });
    ids = await seedHistoricalCatalogFixture(database);
    await applyHistoricalRetentionMigrations({
      database: database.client.db,
      migrationsFolder: v1,
    });
    // The compatibility lineage ends at original 0047 by design. Current code reads the renamed
    // catalog (PROP_VENTURAS_*, prop_venturas_risk_now), so the real 0057 file is replayed on top.
    await applyPropVenturasRenameMigration(database, folder);
    reads = new DrizzleCommerceReadPersistence(database.client);
    const rules = new DrizzleActiveChallengeRuleResolver(database.client);
    // A future Saturday keeps the real weekly payment window open, independently
    // of when CI runs. Rule admission still uses the actual PostgreSQL clock.
    const clock = { now: () => new Date("2035-01-06T12:00:00Z") };
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(database.client),
      new DrizzleChallengeRiskBootstrap(),
      { forInstant: (at) => Promise.resolve(at.toISOString().slice(0, 10)) },
      clock,
      { generate: randomUUID },
    );
    orders = new CreateChallengeOrderUseCase(
      new DrizzleCommercePersistence(database.client),
      creation,
      rules,
      clock,
      { generate: randomUUID },
    );
    billing = new WeeklyBillingService(database.client, new WeeklyBillingCalendar(clock), orders);
    const commerce = new CommerceApiUseCases(reads, orders, rules);
    @Module({
      controllers: [CommerceApiController],
      providers: [
        { provide: CommerceApiUseCases, useValue: commerce },
        // Only public GETs are exercised: a private route must never authenticate
        // through this fixture. No runtime user/session or auth bypass is created.
        {
          provide: TraderAuthService,
          useValue: {
            authenticate: () => {
              throw new Error("AUTHENTICATION_REQUIRED");
            },
          },
        },
      ],
    })
    class CatalogFixture {}
    app = await NestFactory.create(CatalogFixture, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  }, 30_000);
  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.close();
      await database.destroy();
    }
    if (prefix) await rm(prefix, { recursive: true, force: true });
    if (v1) await rm(v1, { recursive: true, force: true });
  });
  it("serves HTTP 200 with exactly five canonical weekly unlimited version-3 products", async () => {
    const result = await fetch(`${url}/api/v1/challenge-products`);
    expect(result.status).toBe(200);
    const body = (await result.json()) as { data: Record<string, unknown>[] };
    expect(body.data).toHaveLength(5);
    for (const product of body.data) {
      expect(product).toMatchObject({
        modelId: "PROP_VENTURAS_ONE_STEP",
        billingFrequency: "WEEKLY",
        activeRuleVersion: 3,
        durationDays: null,
        consistencyPercent: "35.00000000",
      });
      const detail = await fetch(`${url}/api/v1/challenge-products/${String(product["id"])}`);
      expect(detail.status).toBe(200);
    }
  });
  it("rejects all 54 retired products through public detail and real weekly purchase service without effects", async () => {
    const before = await protectedHistoricalEvidence(database);
    const retired = await database.client.query<{ id: string }>(
      "SELECT id FROM challenge_products WHERE status<>'ACTIVE' ORDER BY id",
      [],
    );
    expect(retired.rows).toHaveLength(54);
    for (const product of retired.rows) {
      await expect(reads.getProduct(product.id)).rejects.toThrow("Challenge product was not found");
      const response = await fetch(`${url}/api/v1/challenge-products/${product.id}`);
      const body = (await response.json()) as { error: { code: string } };
      // The production use case resolves product and rules concurrently. Either
      // exact denial can win; neither path may return a retired purchase authority.
      expect([
        [404, "CHALLENGE_PRODUCT_NOT_FOUND"],
        [409, "CHALLENGE_RULE_CONFIGURATION_INVALID"],
      ]).toContainEqual([response.status, body.error.code]);
      await expect(
        billing.purchase({
          userId: ids["user"]!,
          productId: product.id,
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toThrow("WEEKLY_PRODUCT_NOT_SALEABLE");
    }
    expect(await protectedHistoricalEvidence(database)).toEqual(before);
  });
  it("keeps original historical order and account reads available with purchased identities", async () => {
    const order = await reads.getOrder(ids["user"]!, ids["order"]!);
    expect(order.challengeProductId).toBe(ids["retiredProduct"]);
    const account = (
      await database.client.query<{ duration: number; rule: string }>(
        "SELECT (rule_snapshot->>'durationDays')::int AS duration,rule_snapshot->>'modelRuleVersionId' AS rule FROM trading_accounts WHERE id=$1",
        [ids["account"]],
      )
    ).rows[0];
    expect(account).toEqual({ duration: 30, rule: ids["canonicalRule"] });
  });
  it("blocks prospective rule selection before its effective timestamp", async () => {
    const product = (await reads.listProducts())[0]!;
    const current = (
      await database.client.query<{ id: string; effective_at: Date }>(
        "SELECT id,effective_at FROM challenge_model_rule_versions WHERE model_id=$1 AND status='ACTIVE'",
        [ids["canonicalModel"]],
      )
    ).rows[0]!;
    const before = await protectedHistoricalEvidence(database);
    try {
      await database.client.query(
        "UPDATE challenge_model_rule_versions SET effective_at=clock_timestamp()+interval '1 day' WHERE id=$1",
        [current.id],
      );
      await expect(
        new DrizzleActiveChallengeRuleResolver(database.client).current(product.id),
      ).rejects.toThrow("A single active challenge rule version is required");
      expect(await reads.listProducts()).toEqual([]);
      await expect(
        billing.purchase({
          userId: ids["user"]!,
          productId: product.id,
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toThrow("A single active challenge rule version is required");
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
    } finally {
      await database.client.query(
        "UPDATE challenge_model_rule_versions SET effective_at=$2 WHERE id=$1",
        [current.id, current.effective_at],
      );
    }
  });
  it("creates a prospective version-3 challenge with an unlimited purchased snapshot and no deadline", async () => {
    const product = (await reads.listProducts())[0]!;
    const rules = await new DrizzleActiveChallengeRuleResolver(database.client).current(product.id);
    const at = (await database.client.query<{ at: Date }>("SELECT clock_timestamp() AS at", []))
      .rows[0]!.at;
    await setDatabaseRiskClock(database, at);
    const checkout = await insertChallengeCheckoutFixture(database, {
      userId: ids["user"]!,
      challengeProductId: product.id,
      productSnapshot: { ...rules.ruleSnapshot },
      unitBaseAmount: product.basePrice,
      unitFinalAmount: product.basePrice,
      createdAt: at,
    });
    // Explicit synthetic COMPLETED order authority in the disposable database.
    // This tests challenge provisioning, not provider payment settlement.
    const order = randomUUID();
    await database.client.query(
      `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,
       product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at)
       VALUES($1::uuid,$1::text,$2,$3,$4,$5::jsonb,$6,$6,'USD','NONE','COMPLETED',$7,$7)`,
      [
        order,
        checkout,
        ids["user"],
        product.id,
        JSON.stringify(rules.ruleSnapshot),
        product.basePrice,
        at,
      ],
    );
    await database.client.query(
      "INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES('CHALLENGE_1S',990001,$1) ON CONFLICT(namespace) DO NOTHING",
      [at],
    );
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(database.client),
      new DrizzleChallengeRiskBootstrap(),
      { forInstant: (instant) => Promise.resolve(instant.toISOString().slice(0, 10)) },
      { now: () => at },
      { generate: randomUUID },
    );
    const result = await creation.execute({
      orderId: order as ChallengeOrderId,
      orderStatus: "COMPLETED",
      userId: ids["user"]! as UserId,
      challengeType: "ONE_STEP",
      accountSize: product.accountSize,
      productVersion: product.productVersion,
      ruleSnapshot: rules.ruleSnapshot,
      ruleSnapshotVersion: rules.ruleSnapshotVersion,
      challengeModelId: product.challengeModelId,
      modelRuleVersionId: product.modelRuleVersionId,
    });
    expect(result.ruleSnapshotVersion).toBe(3);
    expect(result.ruleSnapshot["durationDays"]).toBeNull();
    expect(result.deadlineAt).toBeNull();
    expect(result.challengeStatus).toBe("ACTIVE");
    expect(
      (
        await database.client.query(
          "SELECT rule_snapshot_version,rule_snapshot->'durationDays' AS duration FROM trading_accounts WHERE id=$1",
          [result.tradingAccountId],
        )
      ).rows,
    ).toEqual([{ rule_snapshot_version: 3, duration: null }]);
  });
});
