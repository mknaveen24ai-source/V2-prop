import { randomUUID, createHash } from "node:crypto";
import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withTransaction } from "../transactions/index.js";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "./isolated-test-database.js";

/** Synthetic relational evidence only. This fixture never reads any retained local database.
 *
 * Identifier policy (Prop Venturas rebrand): the databases built here stop at originals 0000-0047,
 * before migration 0057 renames the brand. Their rows and objects are therefore exactly what the
 * applied migrations created, so `pipzora_*` function names, `md5('pipzora:...')` primary keys
 * and `PIPZORA_*` model codes below are historical data, not leftover branding. */
export async function createHistoricalMigrationFolder(migrationsFolder: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "catalog-compat-pre40-"));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  const entries = journal.entries.filter(({ idx }) => idx <= 39);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

/** The reviewed historical-retention-v1 lineage plans exactly originals 0000-0047. Later
 * originals (0048+) have no reviewed compatibility operation, so its runner refuses them by
 * design; v1 behavior is exercised against this byte-identical 48-entry folder instead. */
export async function createHistoricalRetentionV1Folder(migrationsFolder: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "catalog-compat-v1-"));
  await cp(migrationsFolder, folder, { recursive: true });
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  for (const { tag } of journal.entries.filter(({ idx }) => idx >= 48)) {
    await rm(join(folder, `${tag}.sql`));
    await rm(join(folder, "meta", `${tag.slice(0, 4)}_snapshot.json`), { force: true });
  }
  journal.entries = journal.entries.filter(({ idx }) => idx < 48);
  // The original drizzle-kit serialization, so the v1 manifest's journal checksum still holds.
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify(journal, null, 2) + "\n");
  return folder;
}

/** Applies migration 0057 (the brand rename) to a database that cannot reach it through the
 * standard runner. historical-retention-v1 databases stop at original 0047 by design, so the API
 * suite that exercises current code against the retained catalog replays the real 0057 file, in
 * one transaction, exactly as the standard runner would (statement-breakpoint splitting). The
 * file must be the unmodified one from `migrationsFolder`. */
export async function applyPropVenturasRenameMigration(
  database: IsolatedTestDatabase,
  migrationsFolder: string,
): Promise<void> {
  const contents = await readFile(join(migrationsFolder, "0057_prop_venturas_rename.sql"), "utf8");
  const statements = contents
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  await withTransaction(database.client.pool, async (tx) => {
    for (const statement of statements) await tx.query(statement, []);
  });
}

export const historicalProtectedTables = [
  "users",
  "challenge_checkouts",
  "challenge_checkout_items",
  "challenge_orders",
  "challenge_order_items",
  "challenge_inventory_windows",
  "challenge_inventory_reservations",
  "challenge_inventory_reservation_items",
  "challenges",
  "challenge_phases",
  "challenge_phase_attempts",
  "trading_accounts",
  "payments",
  "payment_provider_invoices",
  "weekly_subscriptions",
  "billing_obligations",
  "billing_periods",
  "idempotency_records",
  "outbox_messages",
  "ledger_transactions",
  "ledger_entries",
  "balance_mutations",
  "drawdown_states",
  "daily_risk_states",
  "account_day_authorities",
  "risk_warnings",
  "risk_breaches",
  "orders",
  "positions",
  "trade_executions",
  "account_events",
  "risk_boundary_captures",
  "risk_boundary_quotes",
] as const;

const historicalColumns = new WeakMap<IsolatedTestDatabase, Map<string, string[]>>();

/** Hash the complete original rows and columns; new schema columns have no historical value to compare. */
export async function protectedHistoricalEvidence(database: IsolatedTestDatabase) {
  let columns = historicalColumns.get(database);
  if (!columns) {
    columns = new Map();
    for (const table of historicalProtectedTables)
      columns.set(
        table,
        (
          await database.client.query<{ column_name: string }>(
            "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
            [table],
          )
        ).rows.map(({ column_name }) => column_name),
      );
    historicalColumns.set(database, columns);
  }
  const evidence: Record<string, { count: number; sha256: string }> = {};
  for (const table of historicalProtectedTables) {
    const rows = (
      await database.client.query<{ row: string }>(
        `SELECT (SELECT jsonb_object_agg(key,value) FROM jsonb_each(to_jsonb(t)) WHERE key=ANY($1::text[]))::text AS row FROM public.${table} t ORDER BY row`,
        [columns.get(table)],
      )
    ).rows;
    evidence[table] = {
      count: rows.length,
      sha256: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    };
  }
  return evidence;
}

export async function seedHistoricalCatalogFixture(
  database: IsolatedTestDatabase,
): Promise<Record<string, string>> {
  // Factory capability is checked by this helper before any seed writes.
  const at = new Date("2026-10-18T10:00:00Z");
  await setDatabaseRiskClock(database, at);
  const client = database.client;
  const ids = Object.fromEntries(
    [
      "user",
      "checkout",
      "checkoutItem",
      "order",
      "orderItem",
      "window",
      "reservation",
      "reservationItem",
      "challenge",
      "phase",
      "attempt",
      "account",
      "payment",
      "invoice",
      "subscription",
      "obligation",
      "period",
      "ledger",
      "weeklyCheckout",
      "billingPayment",
    ].map((key) => [key, randomUUID()]),
  ) as Record<string, string>;
  const retired = (
    await client.query<{ id: string; model_id: string; base_price: string }>(
      `SELECT id,model_id,base_price::text FROM challenge_products WHERE id=md5('pipzora:sku:PIPZORA_PULSE:5000.00000000')::uuid`,
      [],
    )
  ).rows[0]!;
  const canonical = (
    await client.query<{ model_id: string; id: string }>(
      "SELECT id,model_id FROM challenge_model_rule_versions WHERE id=md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid",
      [],
    )
  ).rows[0]!;
  const ruleSnapshot = {
    schemaVersion: 2,
    businessModel: "ONE_STEP_2026_10",
    challengeModelId: canonical.model_id,
    modelRuleVersionId: canonical.id,
    modelId: "PIPZORA_ONE_STEP",
    ruleVersion: 2,
    durationDays: 30,
    dailyLossPercent: "2.00000000",
    overallLossPercent: "4.00000000",
    consistencyPercent: "35.00000000",
    dailyReferenceMode: "EOD_CLOSED_BALANCE",
    brokerTimeZone: "UTC",
  };
  const purchased = JSON.stringify({
    challengeProductId: retired.id,
    modelId: "PIPZORA_PULSE",
    historicalQuantity: 1,
    basePrice: retired.base_price,
    ruleSnapshot,
    ruleSnapshotVersion: 2,
  });
  await withTransaction(client.pool, async (tx) => {
    await tx.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,880001,'synthetic@catalog-compat.test','synthetic@catalog-compat.test','ACTIVE',$2,$2)",
      [ids["user"], at],
    );
    await tx.query(
      "INSERT INTO challenge_inventory_windows(id,name,model_id,account_size,mode,overlap_mode,allocated_quantity,sold_quantity,reserved_quantity,start_at,status,visibility,created_at,updated_at) VALUES($1,'Historical synthetic pulse allocation',$2,5000,'LIMITED','ADDITIVE',20,1,0,$3,'ENDED','HIDDEN',$3,$3)",
      [ids["window"], retired.model_id, at],
    );
    await tx.query(
      "INSERT INTO challenge_inventory_reservations(id,user_id,idempotency_key,request_fingerprint,status,expires_at,created_at,updated_at,consumed_at) VALUES($1,$2,$1::uuid::text,'synthetic-fingerprint','CONSUMED',$3::timestamptz+interval '10 minutes',$3,$3,$3)",
      [ids["reservation"], ids["user"], at],
    );
    await tx.query(
      "INSERT INTO challenge_inventory_reservation_items(id,reservation_id,window_id,model_id,account_size,quantity,created_at) VALUES($1,$2,$3,$4,5000,1,$5)",
      [ids["reservationItem"], ids["reservation"], ids["window"], retired.model_id, at],
    );
    await tx.query(
      "INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,inventory_reservation_id,checkout_kind,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at) VALUES($1,$1::uuid::text,$2,$3,$4,'SINGLE',$5::jsonb,1,$6,0,$6,$6,0,$6,'USD','NONE','COMPLETED',$1::uuid::text,'synthetic-fingerprint',$7,$7,$7)",
      [
        ids["checkout"],
        ids["user"],
        retired.id,
        ids["reservation"],
        purchased,
        retired.base_price,
        at,
      ],
    );
    await tx.query(
      "INSERT INTO challenge_checkout_items(id,checkout_id,line_index,challenge_product_id,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,line_base_amount,line_discount_amount,line_final_amount) VALUES($1,$2,1,$3,$4::jsonb,1,$5,0,$5,$5,0,$5)",
      [ids["checkoutItem"], ids["checkout"], retired.id, purchased, retired.base_price],
    );
    await tx.query(
      "INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at) VALUES($1,$1::uuid::text,$2,$3,$4,$5::jsonb,$6,0,$6,'USD','NONE','COMPLETED',$7,$7,$7)",
      [ids["order"], ids["checkout"], ids["user"], retired.id, purchased, retired.base_price, at],
    );
    for (let index = 1; index <= 1; index++)
      await tx.query(
        "INSERT INTO challenge_order_items(id,order_id,checkout_item_id,item_index,challenge_product_id,product_snapshot,unit_base_amount,unit_discount_amount,unit_final_amount,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,0,$7,'FULFILLED')",
        [
          index === 1 ? ids["orderItem"] : randomUUID(),
          ids["order"],
          ids["checkoutItem"],
          index,
          retired.id,
          purchased,
          retired.base_price,
        ],
      );
    await tx.query(
      "INSERT INTO challenges(id,user_id,challenge_order_id,challenge_order_item_id,challenge_type,challenge_model_id,model_rule_version_id,original_account_size,product_version,current_phase_number,status,created_at) VALUES($1,$2,$3,$4,'ONE_STEP',$5,$6,5000,2,1,'ACTIVE',$7)",
      [
        ids["challenge"],
        ids["user"],
        ids["order"],
        ids["orderItem"],
        canonical.model_id,
        canonical.id,
        at,
      ],
    );
    await tx.query(
      "INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at) VALUES($1,$2,$1::uuid::text,'CHALLENGE','USD',5000,5000,5000,0,0,'ACTIVE',$3::jsonb,2,$4,$4,$4)",
      [ids["account"], ids["user"], JSON.stringify(ruleSnapshot), at],
    );
    await tx.query(
      "INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at) VALUES($1,$2,1,$3::jsonb,12,'ACTIVE',$4)",
      [ids["phase"], ids["challenge"], JSON.stringify(ruleSnapshot), at],
    );
    await tx.query(
      "INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,status,created_at,started_at,deadline_at) VALUES($1,$2,1,$3,$3::uuid::text,880001,'ACTIVE',$4,$4,$4::timestamptz+interval '30 days')",
      [ids["attempt"], ids["phase"], ids["account"], at],
    );
    await tx.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at) VALUES($1,'TRAILING_BALANCE',5000,4800,4,$2)",
      [ids["account"], at],
    );
    await tx.query(
      "INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version) VALUES($1,$2,'2026-10-18',5000,5000,5000,4900,'STARTING_BALANCE',$3,2)",
      [randomUUID(), ids["account"], at],
    );
    await tx.query(
      "INSERT INTO risk_warnings(id,trading_account_id,warning_type,warning_key,evidence,occurred_at) VALUES($1,$2,'SYNTHETIC_PRESERVATION',$1::uuid::text,$3::jsonb,$4)",
      [
        randomUUID(),
        ids["account"],
        JSON.stringify({ historicalProductId: retired.id, threshold: "100.00000000" }),
        at,
      ],
    );
    await tx.query(
      "INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,threshold,reference_value,observed_balance,observed_equity,evidence,status,detected_at,finalized_at,created_at) VALUES($1,$2,1,$1::uuid::text,'CHALLENGE','SYNTHETIC_CORRECTED_HISTORY',4900,5000,5000,5000,'{\"synthetic\":true,\"correctionReason\":\"fixture false-positive corrected\"}','CORRECTED',$3,$3,$3)",
      [randomUUID(), ids["account"], at],
    );
    const tradeOrder = randomUUID(),
      position = randomUUID();
    await tx.query(
      "INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,status,created_at,filled_at) VALUES($1,$2,$1::uuid::text,'MARKET','BUY','EURUSD',0.01,'FILLED',$3,$3)",
      [tradeOrder, ids["account"], at],
    );
    await tx.query(
      "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,closed_at,status) VALUES($1,$2,'EURUSD','BUY',0.01,0,1.1,$3,$3,'CLOSED')",
      [position, ids["account"], at],
    );
    for (const executionType of ["OPEN", "CLOSE"])
      await tx.query(
        "INSERT INTO trade_executions(id,trading_account_id,order_id,position_id,execution_type,symbol,side,volume,execution_price,gross_realized_pnl,net_realized_pnl,provider,provider_reference,provider_timestamp,executed_at,created_at,rule_snapshot_version) VALUES($1,$2,$3,$4,$5,'EURUSD',$6,0.01,1.1,0,0,'SYNTHETIC',$1::uuid::text,$7,$7,$7,2)",
        [
          randomUUID(),
          ids["account"],
          tradeOrder,
          position,
          executionType,
          executionType === "OPEN" ? "BUY" : "SELL",
          at,
        ],
      );
    await tx.query(
      "INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at) VALUES($1,$2,1,'SYNTHETIC_CLOSED_TRADE',$3::jsonb,$4,$4)",
      [
        randomUUID(),
        ids["account"],
        JSON.stringify({ positionId: position, orderId: tradeOrder, realizedPnl: "0.00000000" }),
        at,
      ],
    );
    const weekly = (
      await tx.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE status='ACTIVE' AND billing_kind='WEEKLY' AND account_size=10000",
        [],
      )
    ).rows[0]!;
    await tx.query(
      "INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at) VALUES($1,$1::uuid::text,$2,$3,$4::jsonb,1,9,0,9,9,0,9,'USD','NONE','COMPLETED',$1::uuid::text,'synthetic-weekly-fingerprint',$5,$5,$5)",
      [
        ids["weeklyCheckout"],
        ids["user"],
        weekly.id,
        JSON.stringify({
          challengeProductId: weekly.id,
          billingKind: "WEEKLY",
          accountSize: "10000.00000000",
          basePrice: "9.00000000",
          ruleSnapshot,
        }),
        at,
      ],
    );
    await tx.query(
      "INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,status,provider,confirmed_at,created_at,updated_at) VALUES($1,$1::uuid::text,$1::uuid::text,$2,'CHALLENGE_PURCHASE',$3,'CRYPTO','CONFIRMED','PLISIO',$4,$4,$4)",
      [ids["payment"], ids["user"], ids["checkout"], at],
    );
    await tx.query(
      "INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,evaluation_challenge_id,account_size,weekly_fee,unlock_fee,renewal_anchor,paid_through,billing_state,created_at,updated_at) VALUES($1,$2,$3,NULL,10000,9,27,'2026-10-12T00:00:00Z','2026-10-19T00:00:00Z','PAID',$4,$4)",
      [ids["subscription"], ids["user"], ids["weeklyCheckout"], at],
    );
    await tx.query(
      "INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at) VALUES($1,$2,'SUBSCRIPTION_PURCHASE','2026-10-12T00:00:00Z','2026-10-19T00:00:00Z','2026-10-12T00:00:00Z',9,9,'DUE',$1::uuid::text,$3,$3)",
      [ids["obligation"], ids["subscription"], at],
    );
    await tx.query(
      "INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,status,provider,confirmed_at,created_at,updated_at) VALUES($1,$1::uuid::text,$1::uuid::text,$2,'SUBSCRIPTION_PURCHASE',$3,$4,'CRYPTO','CONFIRMED','PLISIO',$5,$5,$5)",
      [ids["billingPayment"], ids["user"], ids["weeklyCheckout"], ids["obligation"], at],
    );
    await tx.query(
      "INSERT INTO payment_provider_invoices(id,payment_id,provider,provider_transaction_id,provider_order_id,relationship,provider_status,source_amount,source_currency,safe_metadata,first_seen_at,last_seen_at) VALUES($1,$2,'PLISIO',$1::uuid::text,$2::uuid::text,'ROOT','completed',10,'USD',$3::jsonb,$4,$4)",
      [
        ids["invoice"],
        ids["payment"],
        JSON.stringify({ historicalProductId: retired.id, synthetic: true }),
        at,
      ],
    );
    await tx.query(
      "INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1,$2,$3,$4,'2026-10-12T00:00:00Z','2026-10-19T00:00:00Z',$5)",
      [ids["period"], ids["subscription"], ids["obligation"], ids["billingPayment"], at],
    );
    await tx.query(
      "UPDATE billing_obligations SET state='SETTLED',settled_at=$2,settlement_identifier=$3 WHERE id=$1",
      [ids["obligation"], at, ids["billingPayment"]],
    );
    await tx.query(
      "INSERT INTO idempotency_records(scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,result_reference_type,result_reference_id,response_snapshot,created_at,updated_at) VALUES('synthetic-historical-checkout',$1::uuid::text,'TRADER',$2,'synthetic-fingerprint','COMPLETED','CHECKOUT',$1,$3::jsonb,$4,$4)",
      [ids["checkout"], ids["user"], purchased, at],
    );
    await tx.query(
      "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at) VALUES($1,'SyntheticHistoricalPurchase','ChallengeCheckout',$2,$3::jsonb,$4,$4,$4)",
      [randomUUID(), ids["checkout"], purchased, at],
    );
    await tx.query(
      "INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at,metadata) VALUES($1,'CHALLENGE_PURCHASE','PAYMENT',$2,$1::uuid::text,'POSTED',$3,$3,$3,$4::jsonb)",
      [ids["ledger"], ids["payment"], at, purchased],
    );
    for (const direction of ["DEBIT", "CREDIT"])
      await tx.query(
        "INSERT INTO ledger_entries(id,ledger_transaction_id,ledger_scope,user_id,entry_type,direction,amount,currency,created_at) VALUES($1,$2,'PLATFORM',$3,'SYNTHETIC_PURCHASE',$4,10,'USD',$5)",
        [randomUUID(), ids["ledger"], ids["user"], direction, at],
      );
  });
  await setDatabaseRiskClock(database, new Date("2026-10-18T23:58:01Z"));
  const fence = (
    await client.query<{ fence: string }>("SELECT public.freeze_account_day($1) AS fence", [
      ids["account"],
    ])
  ).rows[0]!.fence;
  if (!fence) throw new Error("Synthetic historical risk fence was not established");
  await client.query("SELECT public.witness_account_day_fence($1,$2)", [ids["account"], fence]);
  await setDatabaseRiskClock(database, new Date("2026-10-19T00:00:05Z"));
  await client.query(
    "SELECT public.record_risk_boundary_quote('2026-10-19T00:00:00Z','EURUSD',1.1,1.1002,'SYNTHETIC','catalog-fixture','2026-10-19T00:00:00Z')",
    [],
  );
  const capture = (
    await client.query<{ capture: string }>(
      "SELECT public.capture_account_day_boundary($1,'2026-10-19') AS capture",
      [ids["account"]],
    )
  ).rows[0]!.capture;
  if (!capture) throw new Error("Synthetic historical risk boundary was not captured");
  return {
    ...ids,
    retiredProduct: retired.id,
    retiredModel: retired.model_id,
    canonicalRule: canonical.id,
    canonicalModel: canonical.model_id,
  };
}
