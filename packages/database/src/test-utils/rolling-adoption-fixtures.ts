import { randomUUID } from "node:crypto";
import {
  insertChallengeCheckoutFixture,
  setDatabaseRiskClock,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "./isolated-test-database.js";
import { plantFundedAccount, plantTradingAccounts, plantUsers } from "./fraud-fixtures.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 (U2): synthetic populated legacy fixtures for the adoption rehearsal.
 *
 * Disposable factory databases only. Every row goes through the real triggers: users, ONE_STEP challenges with
 * legacy Monday-calendar subscriptions and settled periods, orders, positions, executions (and the balance evidence
 * the account trigger writes), funded accounts with a shared legacy row and payouts, affiliate-free commerce, and
 * competition and terminal accounts. The risk clock is moved to each event instant (the day-fenced tables accept a
 * write only on the account's day), and the fixture rolls the account-day authority the way the Engine would.
 * Nothing here is production data or a business-method claim.
 */

/** The database instant the rehearsals run at (a Tuesday). */
export const ADOPTION_NOW = new Date("2026-11-10T12:00:00.000Z");
const DAY = 86_400_000;

const at = (iso: string): Date => new Date(iso);
const mondayOf = (date: Date): Date => {
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return new Date(midnight - ((date.getUTCDay() + 6) % 7) * DAY);
};

export type LegacyActivity =
  | {
      readonly kind: "ORDER";
      readonly at: Date;
      readonly orderType?: "MARKET" | "LIMIT" | "STOP";
      readonly status?: string;
    }
  | { readonly kind: "OPEN"; readonly at: Date; readonly viaOrder?: boolean }
  | { readonly kind: "CLOSE"; readonly at: Date; readonly closeReason?: string }
  | { readonly kind: "POSITION"; readonly at: Date };

export interface LegacyAccountSpec {
  readonly key: string;
  readonly purpose?: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly status?: string;
  /** Clock instant of the account creation. */
  readonly createdAt: Date;
  /** Default createdAt; null leaves trading_accounts.activated_at NULL. */
  readonly activatedAt?: Date | null;
  /** Paid weeks of the legacy subscription; null means no subscription row. Default 1. */
  readonly weeksPaid?: number | null;
  /** The subscription row exists with paid_through but no obligation/payment/period. */
  readonly noPeriods?: boolean;
  /** The evaluation row also names a funded account (the legacy N4 shared shape). */
  readonly shared?: boolean;
  readonly activity?: readonly LegacyActivity[];
  /** A legacy obligation for the following week. */
  readonly obligation?: "DUE_NOT_ISSUED" | "DUE_ISSUED" | "REVIEW";
  /** Account status applied after the activity is written (LOCKED needs the rows first). */
  readonly finalStatus?: string;
  readonly payoutStatus?: "REQUESTED";
}

export interface LegacyAccountFixture {
  readonly key: string;
  readonly userId: string;
  readonly accountId: string;
  readonly challengeId: string | null;
  readonly fundedAccountId: string | null;
  readonly subscriptionId: string | null;
  readonly obligationId: string | null;
}

let attemptCounter = 900_000;

/** Legacy-shaped (Monday-calendar) history rows go through the migration 0068 fixture seam. */
function legacyQuery(db: IsolatedTestDatabase, text: string, parameters: readonly unknown[]) {
  return withLegacyHistoryFixture(db, (transaction) => transaction.query(text, parameters));
}

async function rollAccountDay(
  db: IsolatedTestDatabase,
  accountId: string,
  instant: Date,
): Promise<void> {
  await setDatabaseRiskClock(db, instant);
  await db.client.query(
    `UPDATE account_day_authorities
        SET effective_day = ($2::timestamptz AT TIME ZONE 'UTC')::date, status = 'OPEN', blocked_reason = NULL,
            updated_at = $2::timestamptz
      WHERE trading_account_id = $1`,
    [accountId, instant],
  );
}

async function weeklyProduct(
  db: IsolatedTestDatabase,
  createdAt: Date,
): Promise<{ id: string; price: string }> {
  const row = (
    await db.client.query<{ id: string; base_price: string }>(
      `SELECT id::text, base_price::text FROM challenge_products
        WHERE billing_kind = 'WEEKLY' AND account_size = 10000 AND challenge_type = 'ONE_STEP' AND status = 'ACTIVE'
        ORDER BY product_version DESC LIMIT 1`,
      [],
    )
  ).rows[0];
  if (row) return { id: row.id, price: row.base_price };
  const id = randomUUID();
  await db.client.query(
    `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
     VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
    [id, createdAt],
  );
  return { id, price: "9.00000000" };
}

async function insertPayment(
  db: IsolatedTestDatabase,
  input: {
    userId: string;
    purpose: "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL";
    checkoutId: string | null;
    obligationId: string;
    status: string;
    createdAt: Date;
    providerReference?: string;
  },
): Promise<string> {
  const id = randomUUID();
  await db.client.query(
    `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,
       asset,network,status,provider,provider_reference,created_at,updated_at)
     VALUES($1::uuid,$1::text,$1::text,$2,$3,$4,$5,'CRYPTO','PLISIO_HOSTED',$6,'PLISIO',$7,$8,$8)`,
    [
      id,
      input.userId,
      input.purpose,
      input.checkoutId,
      input.obligationId,
      input.status,
      input.providerReference ?? null,
      input.createdAt,
    ],
  );
  return id;
}

async function insertObligation(
  db: IsolatedTestDatabase,
  input: {
    subscriptionId: string;
    purpose: "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL";
    start: Date;
    amount: string;
    state: "DUE" | "REVIEW";
    createdAt: Date;
    invoiceIssuedAt?: Date;
  },
): Promise<string> {
  const id = randomUUID();
  await legacyQuery(
    db,
    `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,
       idempotency_key,invoice_issued_at,created_at,updated_at)
     VALUES($1::uuid,$2,$3,$4,$5,$4,$6,$6,$7,$1::text,$8,$9,$9)`,
    [
      id,
      input.subscriptionId,
      input.purpose,
      input.start,
      new Date(input.start.getTime() + 7 * DAY),
      input.amount,
      input.state,
      input.invoiceIssuedAt ?? null,
      input.createdAt,
    ],
  );
  return id;
}

/** One legacy trading event on its own clock instant and account day; returns the order id it created, if any. */
export async function plantLegacyActivityEvent(
  db: IsolatedTestDatabase,
  accountId: string,
  event: LegacyActivity,
  lastOrder: string | null = null,
): Promise<string | null> {
  await rollAccountDay(db, accountId, event.at);
  if (event.kind === "ORDER") {
    const id = randomUUID();
    const type = event.orderType ?? "MARKET";
    await db.client.query(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version)
       VALUES($1::uuid,$2,$1::text,$3,'BUY','EURUSD',1,$4,$5,$6,0)`,
      [
        id,
        accountId,
        type,
        type === "MARKET" ? null : 1.2,
        event.status ?? (type === "MARKET" ? "ACCEPTED" : "PENDING"),
        event.at,
      ],
    );
    return id;
  }
  if (event.kind === "OPEN") {
    await db.client.query(
      `INSERT INTO trade_executions(id,trading_account_id,order_id,execution_type,symbol,side,volume,execution_price,executed_at,created_at)
       VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,$4,$4)`,
      [randomUUID(), accountId, event.viaOrder === false ? null : lastOrder, event.at],
    );
  } else if (event.kind === "CLOSE") {
    await db.client.query(
      `INSERT INTO trade_executions(id,trading_account_id,execution_type,close_reason,symbol,side,volume,execution_price,executed_at,created_at)
       VALUES($1,$2,'CLOSE',$3,'EURUSD','BUY',1,1.1,$4,$4)`,
      [randomUUID(), accountId, event.closeReason ?? "MANUAL", event.at],
    );
  } else {
    await db.client.query(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES($1,$2,'NAS100','BUY',1,1,100,$3,'OPEN',0)`,
      [randomUUID(), accountId, event.at],
    );
  }
  return null;
}

/** One legacy account with everything the spec asks for, planted chronologically. */
export async function plantLegacyAccount(
  db: IsolatedTestDatabase,
  spec: LegacyAccountSpec,
): Promise<LegacyAccountFixture> {
  const purpose = spec.purpose ?? "CHALLENGE";
  const weeks = spec.weeksPaid === undefined ? 1 : spec.weeksPaid;
  const userId = randomUUID();
  const accountId = randomUUID();
  const activatedAt = spec.activatedAt === undefined ? spec.createdAt : spec.activatedAt;
  await setDatabaseRiskClock(db, spec.createdAt);
  await plantUsers(db.client, [{ id: userId }], spec.createdAt);
  await plantTradingAccounts(
    db.client,
    [{ id: accountId, userId, purpose, status: spec.status ?? "ACTIVE" }],
    spec.createdAt,
  );

  let challengeId: string | null = null;
  let fundedAccountId: string | null = null;
  let subscriptionId: string | null = null;
  let checkoutId: string | null = null;
  let obligationId: string | null = null;
  const product = await weeklyProduct(db, spec.createdAt);

  if (purpose === "COMPETITION") {
    return {
      key: spec.key,
      userId,
      accountId,
      challengeId,
      fundedAccountId,
      subscriptionId,
      obligationId,
    };
  }

  if (purpose === "FUNDED" || spec.shared) {
    fundedAccountId = await plantFundedAccount(
      db.client,
      { userId, size: "10000.00000000" },
      spec.createdAt,
    );
    challengeId = String(
      (
        await db.client.query<{ id: string }>(
          "SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id=$1",
          [fundedAccountId],
        )
      ).rows[0]?.id,
    );
  }
  if (purpose === "FUNDED") {
    await db.client.query(
      `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at)
       VALUES($1,$2,$3,1,'ACTIVE',$4)`,
      [randomUUID(), fundedAccountId, accountId, spec.createdAt],
    );
  }
  if (purpose === "CHALLENGE") {
    if (challengeId === null) {
      checkoutId = await insertChallengeCheckoutFixture(db, {
        userId,
        challengeProductId: product.id,
        productSnapshot: { fixture: "rolling-adoption" },
        unitBaseAmount: product.price,
        unitFinalAmount: product.price,
        createdAt: spec.createdAt,
      });
      const orderId = randomUUID();
      challengeId = randomUUID();
      await db.client.query(
        `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at)
         VALUES($1::uuid,$1::text,$2,$3,$4,'{}',$5,$5,'USD','NONE','COMPLETED',$6,$6)`,
        [orderId, checkoutId, userId, product.id, product.price, spec.createdAt],
      );
      await db.client.query(
        `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at)
         VALUES($1::uuid,$2,$3,'ONE_STEP',10000,1,1,'ACTIVE',$4)`,
        [challengeId, userId, orderId, spec.createdAt],
      );
    }
    const phaseId = randomUUID();
    await db.client.query(
      `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES($1,$2,1,'{"version":1}'::jsonb,'8.00000000','ACTIVE',$3)`,
      [phaseId, challengeId, spec.createdAt],
    );
    attemptCounter += 1;
    await db.client.query(
      `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,status,created_at,version)
       VALUES($1,$2,1,$3,$4,$5,'ACTIVE',$6,0)`,
      [
        randomUUID(),
        phaseId,
        accountId,
        `PA-${randomUUID().slice(0, 12)}`,
        attemptCounter,
        spec.createdAt,
      ],
    );
  }

  // Legacy subscription: a Monday-calendar row with `weeks` settled weeks.
  if (weeks !== null) {
    const start = mondayOf(activatedAt ?? spec.createdAt);
    const paidThrough = new Date(start.getTime() + weeks * 7 * DAY);
    if (checkoutId === null) {
      checkoutId = await insertChallengeCheckoutFixture(db, {
        userId,
        challengeProductId: product.id,
        productSnapshot: { fixture: "rolling-adoption" },
        unitBaseAmount: product.price,
        unitFinalAmount: product.price,
        createdAt: spec.createdAt,
      });
    }
    subscriptionId = randomUUID();
    await legacyQuery(
      db,
      `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,evaluation_challenge_id,funded_account_id,account_size,weekly_fee,unlock_fee,renewal_anchor,paid_through,billing_state,created_at,updated_at)
       VALUES($1::uuid,$2,$3,$4,$5,10000,$6,$6::numeric*3,$7,$8,'PAID',$9,$9)`,
      [
        subscriptionId,
        userId,
        checkoutId,
        challengeId,
        spec.shared || purpose === "FUNDED" ? fundedAccountId : null,
        product.price,
        start,
        paidThrough,
        spec.createdAt,
      ],
    );
    if (!spec.noPeriods) {
      for (let week = 0; week < weeks; week += 1) {
        const periodStart = new Date(start.getTime() + week * 7 * DAY);
        const purposeName = week === 0 ? "SUBSCRIPTION_PURCHASE" : "SUBSCRIPTION_RENEWAL";
        const obligation = await insertObligation(db, {
          subscriptionId,
          purpose: purposeName,
          start: periodStart,
          amount: product.price,
          state: "DUE",
          createdAt: spec.createdAt,
        });
        const payment = await insertPayment(db, {
          userId,
          purpose: purposeName,
          checkoutId: week === 0 ? checkoutId : null,
          obligationId: obligation,
          status: "CONFIRMED",
          createdAt: spec.createdAt,
        });
        await legacyQuery(
          db,
          `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1::uuid,$2,$3,$4,$5,$6,$7)`,
          [
            randomUUID(),
            subscriptionId,
            obligation,
            payment,
            periodStart,
            new Date(periodStart.getTime() + 7 * DAY),
            spec.createdAt,
          ],
        );
        await db.client.query(
          "UPDATE billing_obligations SET state='SETTLED',settled_at=$2,settlement_identifier=$1::text WHERE id=$1",
          [obligation, spec.createdAt],
        );
      }
    }
    if (spec.obligation) {
      obligationId = await insertObligation(db, {
        subscriptionId,
        purpose: "SUBSCRIPTION_RENEWAL",
        start: paidThrough,
        amount: product.price,
        state: spec.obligation === "REVIEW" ? "REVIEW" : "DUE",
        createdAt: spec.createdAt,
        ...(spec.obligation === "DUE_ISSUED" ? { invoiceIssuedAt: spec.createdAt } : {}),
      });
      if (spec.obligation === "DUE_ISSUED")
        await insertPayment(db, {
          userId,
          purpose: "SUBSCRIPTION_RENEWAL",
          checkoutId: null,
          obligationId,
          status: "AWAITING_PAYMENT",
          createdAt: spec.createdAt,
          providerReference: `legacy-invoice-${obligationId.slice(0, 12)}`,
        });
    }
  }

  // Activity, chronologically, each on its own clock instant and account day.
  let lastOrder: string | null = null;
  for (const event of [...(spec.activity ?? [])].sort((a, b) => a.at.getTime() - b.at.getTime()))
    lastOrder = (await plantLegacyActivityEvent(db, accountId, event, lastOrder)) ?? lastOrder;
  if (activatedAt !== null) {
    await db.client.query("UPDATE trading_accounts SET activated_at = $2 WHERE id = $1", [
      accountId,
      activatedAt,
    ]);
  }
  if (spec.finalStatus) {
    await db.client.query(
      `UPDATE trading_accounts SET status = $2, lock_reason = $3 WHERE id = $1`,
      [accountId, spec.finalStatus, spec.finalStatus === "LOCKED" ? "ADMIN_LOCK" : null],
    );
  }
  if (purpose === "FUNDED" && spec.payoutStatus) {
    const payoutId = randomUUID();
    await db.client.query(
      `INSERT INTO payout_requests(id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,
         requested_gross_amount,eligible_gross_amount_snapshot,eligibility_snapshot,reserved_gross_amount,
         forfeited_amount,amount_currency,asset,network,wallet_address_encrypted,wallet_normalized_hash,
         status,requested_at,version)
       VALUES($1,$2,$3,$4,'FUNDED_UNIVERSAL',$5,'100.00000000','200.00000000','{"version":1}'::jsonb,
         '0.00000000','0.00000000','USD','BTC','mainnet','enc:wallet',$6,$7,$8,0)`,
      [
        payoutId,
        `PAYOUT-${payoutId.slice(0, 8)}`,
        `payout-${payoutId}`,
        userId,
        fundedAccountId,
        `wallet-${payoutId}`,
        spec.payoutStatus,
        spec.createdAt,
      ],
    );
  }
  return {
    key: spec.key,
    userId,
    accountId,
    challengeId,
    fundedAccountId,
    subscriptionId,
    obligationId,
  };
}

export interface LegacyPopulationOptions {
  /** Plants the BREACH_PROCESSING account (it blocks freeze by design). Default true. */
  readonly breachProcessing?: boolean;
}

export interface LegacyPopulation {
  readonly accounts: Readonly<Record<string, LegacyAccountFixture>>;
  readonly now: Date;
}

/**
 * The standard mix (design P1): adoptable accounts with and without activity, a LOCKED account with a position,
 * past-due inactivity with exposure, unpaid expiry only, both due, expired within the window, every refusal shape,
 * a shared Funded evaluation row, an in-flight payout, and excluded accounts. The clock ends at ADOPTION_NOW.
 */
export async function plantLegacyPopulation(
  db: IsolatedTestDatabase,
  options: LegacyPopulationOptions = {},
): Promise<LegacyPopulation> {
  const specs: LegacyAccountSpec[] = [
    {
      key: "activeWithActivity",
      createdAt: at("2026-11-09T08:00:00.000Z"),
      obligation: "DUE_ISSUED",
      activity: [
        { kind: "ORDER", at: at("2026-11-09T09:00:00.000Z") },
        { kind: "OPEN", at: at("2026-11-09T09:00:01.000Z") },
        { kind: "CLOSE", at: at("2026-11-09T11:00:00.000Z") },
      ],
    },
    {
      key: "activeNoActivity",
      createdAt: at("2026-11-09T10:00:00.000Z"),
      obligation: "DUE_NOT_ISSUED",
    },
    {
      key: "lockedWithPosition",
      createdAt: at("2026-11-09T07:00:00.000Z"),
      obligation: "REVIEW",
      activity: [
        { kind: "ORDER", at: at("2026-11-09T07:20:00.000Z") },
        { kind: "POSITION", at: at("2026-11-09T07:30:00.000Z") },
      ],
      finalStatus: "LOCKED",
    },
    {
      key: "pastDueInactivity",
      createdAt: at("2026-10-26T08:00:00.000Z"),
      weeksPaid: 3,
      activity: [
        { kind: "ORDER", at: at("2026-10-26T10:00:00.000Z"), orderType: "STOP" },
        { kind: "POSITION", at: at("2026-10-26T10:30:00.000Z") },
      ],
    },
    {
      key: "unpaidOnly",
      createdAt: at("2026-10-20T08:00:00.000Z"),
      activity: [{ kind: "ORDER", at: at("2026-11-02T10:00:00.000Z") }],
    },
    { key: "inactiveAndUnpaid", createdAt: at("2026-10-12T08:00:00.000Z") },
    {
      key: "expiredWithinWindow",
      createdAt: at("2026-11-02T08:00:00.000Z"),
      activity: [{ kind: "ORDER", at: at("2026-11-02T09:00:00.000Z") }],
    },
    { key: "noActivation", createdAt: at("2026-11-09T11:00:00.000Z"), activatedAt: null },
    { key: "noPeriods", createdAt: at("2026-11-09T11:30:00.000Z"), noPeriods: true },
    { key: "noSubscription", createdAt: at("2026-11-09T11:40:00.000Z"), weeksPaid: null },
    {
      key: "activityBeforeActivation",
      createdAt: at("2026-11-09T06:00:00.000Z"),
      activatedAt: at("2026-11-09T07:00:00.000Z"),
      activity: [{ kind: "ORDER", at: at("2026-11-09T06:30:00.000Z") }],
    },
    {
      key: "activityAtActivation",
      createdAt: at("2026-11-09T06:05:00.000Z"),
      activatedAt: at("2026-11-09T06:10:00.000Z"),
      activity: [{ kind: "ORDER", at: at("2026-11-09T06:10:00.000Z") }],
    },
    { key: "sharedEvaluation", createdAt: at("2026-11-09T05:00:00.000Z"), shared: true },
    {
      key: "fundedActive",
      purpose: "FUNDED",
      createdAt: at("2026-11-09T05:30:00.000Z"),
      payoutStatus: "REQUESTED",
      activity: [{ kind: "POSITION", at: at("2026-11-09T05:40:00.000Z") }],
    },
    {
      key: "pendingAccount",
      createdAt: at("2026-11-09T12:00:00.000Z"),
      status: "PENDING",
      weeksPaid: null,
    },
    { key: "competition", purpose: "COMPETITION", createdAt: at("2026-11-09T12:10:00.000Z") },
    { key: "failedAccount", createdAt: at("2026-11-03T08:00:00.000Z"), status: "FAILED" },
    { key: "closedAccount", createdAt: at("2026-11-03T09:00:00.000Z"), status: "CLOSED" },
  ];
  if (options.breachProcessing !== false)
    specs.push({
      key: "breachProcessing",
      createdAt: at("2026-11-09T12:20:00.000Z"),
      finalStatus: "BREACH_PROCESSING",
    });
  const accounts: Record<string, LegacyAccountFixture> = {};
  for (const spec of specs) accounts[spec.key] = await plantLegacyAccount(db, spec);
  await setDatabaseRiskClock(db, ADOPTION_NOW);
  return { accounts, now: ADOPTION_NOW };
}
