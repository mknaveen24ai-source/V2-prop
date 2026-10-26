import { randomUUID } from "node:crypto";

/**
 * F-01 / F-02 fixtures: the smallest valid rows that give the fraud detectors something to read.
 * Plain SQL over any `query` (pg Pool/Client/PoolClient or DatabaseClient), so the API tests, the
 * database tests and the planted-scenario harness plant exactly the same shape. Disposable
 * databases only.
 */
export interface FraudFixtureDatabase {
  query(
    text: string,
    parameters?: readonly unknown[],
  ): Promise<{ readonly rows: Record<string, unknown>[]; readonly rowCount: number | null }>;
}

export interface FixtureUser {
  readonly id: string;
  readonly email?: string;
}

export interface FixtureTradingAccount {
  readonly id: string;
  readonly userId: string;
  readonly purpose?: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly status?: string;
}

export interface FixtureExecution {
  readonly accountId: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly volume: string;
  readonly executedAt: Date;
  readonly executionType?: "OPEN" | "CLOSE" | "PARTIAL_CLOSE" | "PENDING_TRIGGER";
  /** NUMERIC string; defaults to 1.10000. No detector reads it. */
  readonly price?: string;
}

export interface FixtureFundedAccount {
  readonly userId: string;
  /** NUMERIC string, e.g. "1000000.00000000". */
  readonly size: string;
  readonly status?: string;
}

const CHUNK = 5_000;

function chunks<T>(items: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += CHUNK)
    result.push(items.slice(offset, offset + CHUNK));
  return result;
}

export async function plantUsers(
  db: FraudFixtureDatabase,
  users: readonly FixtureUser[],
  createdAt: Date,
): Promise<void> {
  for (const chunk of chunks(users)) {
    await db.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       SELECT u.id,(SELECT COALESCE(MAX(display_number),0) FROM users)+u.n,u.email,u.email,'ACTIVE',$3,$3
         FROM unnest($1::uuid[],$2::text[]) WITH ORDINALITY AS u(id,email,n)`,
      [
        chunk.map((user) => user.id),
        chunk.map((user) => user.email ?? `${user.id}@fraud.test`),
        createdAt,
      ],
    );
  }
}

export async function plantTradingAccounts(
  db: FraudFixtureDatabase,
  accounts: readonly FixtureTradingAccount[],
  createdAt: Date,
): Promise<void> {
  for (const chunk of chunks(accounts)) {
    await db.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,
         balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,
         rule_snapshot,rule_snapshot_version,created_at,updated_at)
       SELECT a.id,a.user_id,'FX-'||replace(a.id::text,'-',''),a.purpose,'USD',10000,10000,10000,0,0,
              a.status,'{"version":1}'::jsonb,1,$5,$5
         FROM unnest($1::uuid[],$2::uuid[],$3::text[],$4::text[]) AS a(id,user_id,purpose,status)`,
      [
        chunk.map((account) => account.id),
        chunk.map((account) => account.userId),
        chunk.map((account) => account.purpose ?? "CHALLENGE"),
        chunk.map((account) => account.status ?? "ACTIVE"),
        createdAt,
      ],
    );
  }
}

/** Opening (or other) executions without positions or orders: all the detectors read. */
export async function plantExecutions(
  db: FraudFixtureDatabase,
  executions: readonly FixtureExecution[],
): Promise<void> {
  for (const chunk of chunks(executions)) {
    await db.query(
      `INSERT INTO trade_executions(id,trading_account_id,execution_type,symbol,side,volume,
         execution_price,executed_at,created_at)
       SELECT gen_random_uuid(),e.account_id,e.kind,e.symbol,e.side,e.volume,e.price,e.at,e.at
         FROM unnest($1::uuid[],$2::text[],$3::text[],$4::text[],$5::numeric[],$6::timestamptz[],
                     $7::numeric[]) AS e(account_id,kind,symbol,side,volume,at,price)`,
      [
        chunk.map((execution) => execution.accountId),
        chunk.map((execution) => execution.executionType ?? "OPEN"),
        chunk.map((execution) => execution.symbol),
        chunk.map((execution) => execution.side),
        chunk.map((execution) => execution.volume),
        chunk.map((execution) => execution.executedAt),
        chunk.map((execution) => execution.price ?? "1.10000"),
      ],
    );
  }
}

/** A funded account with the minimal valid challenge chain behind it. */
export async function plantFundedAccount(
  db: FraudFixtureDatabase,
  funded: FixtureFundedAccount,
  createdAt: Date,
): Promise<string> {
  const product = await db.query(
    "SELECT id::text FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
    [],
  );
  let productId = product.rows[0]?.["id"] as string | undefined;
  if (productId === undefined) {
    productId = randomUUID();
    await db.query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
       VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
      [productId, createdAt],
    );
  }
  const [checkoutId, orderId, challengeId, fundedId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  await db.query(
    `INSERT INTO challenge_checkouts
       (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
        unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
        total_discount_amount,total_final_amount,currency,code_application_type,status,
        idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
    [checkoutId, randomUUID(), funded.userId, productId, randomUUID(), randomUUID(), createdAt],
  );
  await db.query(
    `INSERT INTO challenge_orders
       (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
        base_amount,discount_amount,final_amount,currency,code_application_type,status,
        created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
    [orderId, randomUUID(), checkoutId, funded.userId, productId, createdAt],
  );
  await db.query(
    `INSERT INTO challenges
       (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
        original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
     VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,$5,1,1,'PASSED',$4,$4,1)`,
    [challengeId, funded.userId, orderId, createdAt, funded.size],
  );
  await db.query(
    `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,
       original_funded_size,current_funded_size,status,activated_at,created_at,updated_at)
     VALUES($1,$2,$3,$4,(SELECT COALESCE(MAX(public_number),0)+1 FROM funded_accounts),'UNIVERSAL',
       $5,$5,$6,$7,$7,$7)`,
    [
      fundedId,
      funded.userId,
      challengeId,
      `FD-${fundedId.replaceAll("-", "").slice(0, 12)}`,
      funded.size,
      funded.status ?? "ACTIVE",
      createdAt,
    ],
  );
  return fundedId;
}

export async function plantTraderSession(
  db: FraudFixtureDatabase,
  session: {
    readonly userId: string;
    readonly deviceId: string | null;
    readonly ip: string | null;
    readonly at: Date;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO trader_sessions(id,user_id,device_id,refresh_family_id,refresh_secret_hash,
       rotation_counter,token_version,created_ip,last_ip,created_at,last_active_at,expires_at,version)
     VALUES($1,$2,$3,$4,$5,0,1,$6::inet,$6::inet,$7,$7,$7::timestamptz+interval '30 days',0)`,
    [
      randomUUID(),
      session.userId,
      session.deviceId,
      randomUUID(),
      randomUUID(),
      session.ip,
      session.at,
    ],
  );
}
