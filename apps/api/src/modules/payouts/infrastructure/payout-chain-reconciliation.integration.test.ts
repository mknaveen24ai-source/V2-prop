import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  readOperationalSnapshot,
  withTransaction,
  type DatabaseTransaction,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  queryBalanceFixture,
  resetDatabaseTables,
  seedVerifiedCalendarFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PayoutAsset } from "../domain/index.js";
import { runWithAdminAudit } from "../../../platform/audit/index.js";
import { PayoutProceedService } from "../application/payout-proceed-service.js";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import { activateFundedShellForTest } from "../../funded/infrastructure/funded-activation-fixture.js";
import { mapFundedAccountToLifecycle } from "./payout-rolling-test-fixtures.js";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { ChainSourceError, type ChainAdapters, type ChainLookup } from "./chain/index.js";
import {
  BSC_USDT,
  BTC_ADDRESS,
  ETHEREUM_USDT,
  OTHER_BTC_ADDRESS,
  evmAddress,
  evmTransfer,
  foundLookup,
  tronAddress,
  tronTransfer,
} from "./chain/chain-test-fixtures.js";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";
import {
  PAYOUT_TX_REFERENCE_INDEX,
  rethrowDuplicateTxReference,
} from "./payout-transfer-evidence.js";
import { PayoutChainReconciliationService } from "./payout-chain-reconciliation.service.js";
import { createPayoutReleaseGate } from "./payout-release-gate.js";

/**
 * P-02 (D-44, D-45, D-48): the reconciliation against a real migrated database with mocked chain
 * data. The F-03 compliance checks are stubbed (they have their own suites); the risk-flag hold in
 * the real release gate is NOT, because the Proceed refusal for a contradicted transfer is part of what is proven.
 */

const USER_ID = "56000000-0000-4000-8000-000000000001";
const ADMIN_ID = "56000000-0000-4000-8000-000000000002";
const APPROVER_ID = "56000000-0000-4000-8000-000000000003";
const PAYER_ID = "56000000-0000-4000-8000-000000000004";
const RESOLVER_ID = "56000000-0000-4000-8000-000000000005";
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
/** Rolling payout requests have no weekday window; these are fixed timestamps for the audit trail. */
const REQUEST_AT = new Date("2026-09-12T09:00:00.000Z");
const SECOND_REQUEST_AT = new Date("2026-09-19T09:00:00.000Z");
const PAID_AT = new Date("2026-09-16T09:00:00.000Z");
const minutes = (count: number) => count * 60_000;
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const txRef = (seed: string) => createHash("sha256").update(seed).digest("hex");
const evmTxRef = (seed: string) => `0x${txRef(seed)}`;
const TRADER_WALLET = tronAddress("reconciled-trader");
const REASON = "Operator re-sent the transfer and verified the new reference on the explorer.";

const GRACE_SECONDS = 3_600;
const BASE_BACKOFF_SECONDS = 60;

function dutyAdmin(action: string): string {
  if (action === "APPROVE") return APPROVER_ID;
  if (action === "MARK_PROCESSING" || action === "PAID") return PAYER_ID;
  return ADMIN_ID;
}

describe("P-02 payout chain reconciliation", () => {
  let database: IsolatedTestDatabase;
  let payouts: DrizzleUniversalPayoutService;
  let reconciliation: PayoutChainReconciliationService;
  let cipher: FieldCipher;
  let config: ApiConfig;
  let fundedAccountId: string;
  let tradingAccountId: string;
  let lifecycleId: string;
  let clock = PAID_AT;
  /** A lookup may return a promise, so a test can run an admin resolution during the chain call. */
  const lookups = new Map<string, () => ChainLookup | Promise<ChainLookup>>();
  const lookupCalls: string[] = [];

  /** Adapters answering from the `lookups` table; nothing here opens a socket. */
  const adapters: ChainAdapters = Object.freeze(
    Object.fromEntries(
      (["BTC", "TRON", "ETHEREUM", "BSC"] as const).map((chain) => [
        chain,
        {
          chain,
          source: `${chain.toLowerCase()}.mock`,
          lookup: (reference: string) =>
            new Promise<ChainLookup>((resolve) => {
              lookupCalls.push(reference);
              const answer = lookups.get(reference);
              resolve(answer === undefined ? { found: false } : answer());
            }),
        },
      ]),
    ) as unknown as ChainAdapters,
  );

  beforeAll(async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 101),
    ).toString("base64");
    const base = loadApiConfig();
    config = {
      ...base,
      payoutReconciliation: {
        ...base.payoutReconciliation,
        graceSeconds: GRACE_SECONDS,
        baseBackoffSeconds: BASE_BACKOFF_SECONDS,
        maxBackoffSeconds: 600,
        batchSize: 25,
        chains: {
          BTC: { ...base.payoutReconciliation.chains.BTC, confirmations: 2, firmWallet: null },
          TRON: { ...base.payoutReconciliation.chains.TRON, confirmations: 20, firmWallet: null },
          ETHEREUM: {
            ...base.payoutReconciliation.chains.ETHEREUM,
            confirmations: 12,
            firmWallet: null,
          },
          BSC: { ...base.payoutReconciliation.chains.BSC, confirmations: 15, firmWallet: null },
        },
      },
    };
    cipher = new FieldCipher(config.dataProtection.payoutDestination.keyring, "base64url");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    payouts = new DrizzleUniversalPayoutService(
      database.client,
      config.dataProtection.payoutDestination,
      createPayoutReleaseGate({ assertPayoutCompliant: () => Promise.resolve() }),
      { assertRequestCompliant: () => Promise.resolve() },
    );
    reconciliation = new PayoutChainReconciliationService(
      database.client,
      config,
      adapters,
      () => clock,
    );
  }, 30_000);

  afterAll(async () => {
    delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  async function seed() {
    await resetDatabaseTables(database);
    lookups.clear();
    lookupCalls.length = 0;
    clock = PAID_AT;
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,560001,'chain@example.test','chain@example.test','ACTIVE',$2,$2)`,
      [USER_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'chain-admin@example.test','chain-admin@example.test','Chain Admin','SUPER_ADMIN','ACTIVE',$5,$5),
              ($2,'chain-approver@example.test','chain-approver@example.test','Chain Approver','SUPER_ADMIN','ACTIVE',$5,$5),
              ($3,'chain-payer@example.test','chain-payer@example.test','Chain Payer','SUPER_ADMIN','ACTIVE',$5,$5),
              ($4,'chain-resolver@example.test','chain-resolver@example.test','Chain Resolver','SUPER_ADMIN','ACTIVE',$5,$5)`,
      [ADMIN_ID, APPROVER_ID, PAYER_ID, RESOLVER_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5601,$1),('PAYOUT',5601,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
       VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
      [randomUUID(), ACTIVATED_AT],
    );
    const product = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
      [],
    );
    const productId = product.rows[0]?.id;
    if (productId === undefined) throw new Error("Current weekly 10K fixture missing");
    const checkoutId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    await database.client.query(
      `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
      [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, USER_ID, productId, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,'5000',1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [randomUUID(), USER_ID, challengeId, ACTIVATED_AT],
    );
    const shell = await new DrizzleUniversalFundedService(
      database.client,
    ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
    fundedAccountId = shell.fundedAccountId;
    ({ tradingAccountId } = await activateFundedShellForTest(
      database.client,
      fundedAccountId,
      ACTIVATED_AT,
    ));
    await seedVerifiedCalendarFixture(database);
    lifecycleId = await mapFundedAccountToLifecycle(database, {
      userId: USER_ID,
      adminId: ADMIN_ID,
      checkoutId,
      fundedAccountId,
      tradingAccountId,
      size: "10000",
    });
    await setFlatProfit("100.00000000");
  }

  /**
   * Rolling eligibility: a 5000 funded account at exactly 102 percent holds a profit of exactly
   * 100, which is the full amount the first five payouts must request.
   */
  async function setFlatProfit(profit: string) {
    await queryBalanceFixture(
      database,
      tradingAccountId,
      `UPDATE trading_accounts SET balance=5000+$2::numeric,equity_snapshot=5000+$2::numeric,
              realized_pnl_snapshot=$2::numeric WHERE id=$1`,
      [tradingAccountId, profit],
    );
  }
  beforeEach(() => seed(), 30_000);

  type Destination = { asset: PayoutAsset; network: string; wallet: string };
  const TRC20: Destination = { asset: "USDT", network: "TRON_TRC20", wallet: TRADER_WALLET };

  function request(
    key: string,
    at = REQUEST_AT,
    destination: Destination = TRC20,
    requestedAmount = "100.00000000",
  ) {
    return payouts.request({
      userId: USER_ID,
      fundedAccountId,
      requestedAmount,
      destination: { ...destination, confirmWallet: destination.wallet },
      idempotencyKey: key,
      passwordReentryVerified: true,
      requestedAt: at,
    });
  }

  async function toProcessing(payout: Awaited<ReturnType<typeof request>>, at = PAID_AT) {
    let current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(payout.version),
      adminId: dutyAdmin("START_REVIEW"),
      action: "START_REVIEW",
      reason: "Evidence review started",
      at,
    });
    current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("APPROVE"),
      action: "APPROVE",
      reason: "Evidence verified",
      at,
    });
    return payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("MARK_PROCESSING"),
      action: "MARK_PROCESSING",
      reason: "Provider transfer accepted",
      at,
    });
  }

  function markPaid(
    processing: { id: string; version: string | number | bigint; traderNetAmount: string | null },
    overrides: Partial<Parameters<DrizzleUniversalPayoutService["markPaid"]>[0]> & {
      reference?: string;
    } = {},
  ) {
    const { reference, ...rest } = overrides;
    return payouts.markPaid({
      payoutId: processing.id,
      expectedVersion: BigInt(processing.version),
      adminId: PAYER_ID,
      provider: "MANUAL_FIRM_WALLET",
      providerReference: reference ?? txRef(`transfer-${processing.id}`),
      providerIdempotencyKey: `transfer-key-${processing.id}`,
      assetQuantity: processing.traderNetAmount ?? "",
      at: PAID_AT,
      ...rest,
    });
  }

  async function payTrc20(key = "chain-payout-1") {
    const payout = await request(key);
    const paid = await markPaid(await toProcessing(payout));
    return { paid, reference: txRef(`transfer-${paid.id}`) };
  }

  /** The admin Proceed that releases the account hold a PAID payout leaves behind (Phase 8). */
  async function proceedPayout(payout: { id: string }) {
    const lifecycle = (
      await database.client.query<{ version: string }>(
        "SELECT version::text FROM account_lifecycles WHERE id=$1",
        [lifecycleId],
      )
    ).rows[0];
    const current = (
      await database.client.query<{ version: string }>(
        "SELECT version::text FROM payout_requests WHERE id=$1",
        [payout.id],
      )
    ).rows[0];
    if (lifecycle === undefined || current === undefined)
      throw new Error("PROCEED_FIXTURE_MISSING");
    const service = new PayoutProceedService(
      database.client,
      createPayoutReleaseGate({ assertPayoutCompliant: () => Promise.resolve() }),
    );
    return runWithAdminAudit(
      {
        handler: "AdminPayoutApiController.proceed",
        surface: "ADMIN",
        action: "PAYOUT_PROCEED",
        targetType: "PAYOUT",
        routeTargetId: payout.id,
        ip: null,
        userAgent: null,
        requestId: randomUUID(),
        actor: { id: RESOLVER_ID, role: "SUPER_ADMIN" },
        recorded: 0,
      },
      () =>
        service.proceed({
          payoutId: payout.id,
          adminId: RESOLVER_ID,
          expectedPayoutVersion: BigInt(current.version),
          expectedLifecycleVersion: BigInt(lifecycle.version),
          reason: "Reconciled and reviewed before the next payout",
          idempotencyKey: randomUUID(),
        }),
    );
  }

  /**
   * A PAID TRC20 payout whose transfer the chain confirms, then the Proceed that releases the
   * account, then a fresh 100 profit: the rolling way to have a trader with a second payout.
   */
  async function payTrc20AndProceed(key = "chain-payout-1") {
    const { paid, reference } = await payTrc20(key);
    lookups.set(reference, () => exactTrc20());
    clock = new Date(PAID_AT.getTime() + minutes(5));
    expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
    await proceedPayout(paid);
    await setFlatProfit("100.00000000");
    return { paid, reference };
  }

  /** What the chain shows when the operator really sent 60 USDT (the trader net) to the wallet. */
  const exactTrc20 = (amountUnits = 60_000_000n) =>
    foundLookup([tronTransfer({ recipient: TRADER_WALLET, amountUnits })]);

  async function transferRow(payoutId: string) {
    const rows = await database.client.query<Record<string, unknown>>(
      `SELECT reconciliation_status,reconciliation_evidence,reconciliation_attempts,
              reconciliation_next_attempt_at,reconciled_at,marked_paid_by_admin_id,btc_usd_rate::text,
              provider_reference,asset_quantity::text
         FROM payout_provider_transfers WHERE payout_id=$1`,
      [payoutId],
    );
    return rows.rows[0] as Record<string, unknown>;
  }

  /** Digest of everything money-bearing, to prove reconciliation never touches it. */
  async function financialDigest() {
    const result = await database.client.query<{ digest: string }>(
      `SELECT md5(concat_ws('|',
         (SELECT COALESCE(string_agg(t::text,',' ORDER BY t.id),'') FROM ledger_transactions t),
         (SELECT COALESCE(string_agg(e::text,',' ORDER BY e.id),'') FROM ledger_entries e),
         (SELECT COALESCE(string_agg(b::text,',' ORDER BY b.id),'') FROM balance_mutations b),
         (SELECT COALESCE(string_agg(a::text,',' ORDER BY a.id),'') FROM trading_accounts a),
         (SELECT COALESCE(string_agg(p::text,',' ORDER BY p.id),'') FROM payout_requests p))) AS digest`,
      [],
    );
    return result.rows[0]?.digest ?? "";
  }

  async function openFlags(payoutId: string) {
    const rows = await database.client.query<Record<string, unknown>>(
      `SELECT flag_type,detector,status,holds_payouts,score,subject_user_id,payout_id,evidence
         FROM risk_flags WHERE payout_id=$1 ORDER BY detected_at,id`,
      [payoutId],
    );
    return rows.rows;
  }

  async function payoutStatus(payoutId: string) {
    const rows = await database.client.query<{ status: string }>(
      "SELECT status FROM payout_requests WHERE id=$1",
      [payoutId],
    );
    return rows.rows[0]?.status;
  }

  describe("matching transfers", () => {
    it("marks a transfer that agrees with the chain MATCHED without touching the payout, ledger or balances", async () => {
      const { paid, reference } = await payTrc20();
      expect(paid.status).toBe("PAID");
      const before = await financialDigest();
      lookups.set(reference, () => exactTrc20());
      clock = new Date(PAID_AT.getTime() + minutes(5));

      const result = await reconciliation.runBatch();

      expect(result).toMatchObject({ claimed: 1, matched: 1, mismatched: 0, failed: 0 });
      const row = await transferRow(paid.id);
      expect(row).toMatchObject({
        reconciliation_status: "MATCHED",
        reconciliation_attempts: 1,
        reconciliation_next_attempt_at: null,
        marked_paid_by_admin_id: PAYER_ID,
      });
      expect(row["reconciled_at"]).toEqual(clock);
      expect(row["reconciliation_evidence"]).toMatchObject({
        outcome: "MATCHED",
        tokenMatched: true,
        recipientMatched: true,
        amountMatched: true,
        confirmations: 100,
        source: "tron.mock",
      });
      // No destination or full transaction reference is stored in the evidence.
      expect(JSON.stringify(row["reconciliation_evidence"])).not.toContain(TRADER_WALLET);
      expect(JSON.stringify(row["reconciliation_evidence"])).not.toContain(reference);
      expect(await financialDigest()).toBe(before);
      expect(await openFlags(paid.id)).toEqual([]);
      expect(await payoutStatus(paid.id)).toBe("PAID");
      // A final result is not checked again.
      expect(await reconciliation.runBatch()).toMatchObject({ claimed: 0 });
      expect(lookupCalls).toEqual([reference]);
    });

    it("matches an ERC20 and a BEP20 transfer with the token's own decimals and a mixed-case reference", async () => {
      const evmRecipient = evmAddress("evm-trader");
      const erc20 = await request("erc20-payout", REQUEST_AT, {
        asset: "USDT",
        network: "ERC20",
        wallet: evmRecipient,
      });
      const paid = await markPaid(await toProcessing(erc20), {
        reference: `0x${txRef("erc20").toUpperCase()}`,
      });
      const row = await transferRow(paid.id);
      expect(row["provider_reference"]).toBe(evmTxRef("erc20"));
      lookups.set(evmTxRef("erc20"), () =>
        foundLookup([
          evmTransfer({
            recipient: evmRecipient,
            amountUnits: 60_000_000n,
            contract: ETHEREUM_USDT,
          }),
        ]),
      );
      clock = new Date(PAID_AT.getTime() + minutes(1));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
    });

    it("matches a BEP20 transfer, whose token uses 18 decimals", async () => {
      const evmRecipient = evmAddress("bsc-trader");
      const bep20 = await request("bep20-payout", REQUEST_AT, {
        asset: "USDT",
        network: "bsc",
        wallet: evmRecipient,
      });
      const paid = await markPaid(await toProcessing(bep20), { reference: evmTxRef("bep20") });
      lookups.set(evmTxRef("bep20"), () =>
        foundLookup([
          evmTransfer({
            recipient: evmRecipient,
            amountUnits: 60_000_000_000_000_000_000n,
            contract: BSC_USDT,
          }),
        ]),
      );
      clock = new Date(PAID_AT.getTime() + minutes(1));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        chain: "BSC",
        amountMatched: true,
      });
    });
  });

  describe("contradicting transfers (D-44)", () => {
    const cases: [string, string, () => ChainLookup][] = [
      [
        "a different amount",
        "AMOUNT_MISMATCH",
        () => foundLookup([tronTransfer({ recipient: TRADER_WALLET, amountUnits: 59_000_000n })]),
      ],
      [
        "a different recipient",
        "RECIPIENT_MISMATCH",
        () =>
          foundLookup([
            tronTransfer({ recipient: tronAddress("someone-else"), amountUnits: 60_000_000n }),
          ]),
      ],
      [
        "a different token",
        "TOKEN_CONTRACT_MISMATCH",
        () =>
          foundLookup([
            tronTransfer({
              recipient: TRADER_WALLET,
              amountUnits: 60_000_000n,
              contract: "00".repeat(20),
            }),
          ]),
      ],
      ["a failed transaction", "TX_FAILED", () => foundLookup([], { succeeded: false })],
    ];

    it.each(cases)(
      "%s: RECONCILIATION_MISMATCH + OPEN holding flag, payout stays PAID, next payout is held",
      async (_name, reason, lookup) => {
        const { paid, reference } = await payTrc20();
        const eligibleBefore = await payouts.eligibility(USER_ID, fundedAccountId, PAID_AT);
        const digest = await financialDigest();
        lookups.set(reference, () => lookup());
        clock = new Date(PAID_AT.getTime() + minutes(5));

        expect(await reconciliation.runBatch()).toMatchObject({ claimed: 1, mismatched: 1 });

        const row = await transferRow(paid.id);
        expect(row).toMatchObject({
          reconciliation_status: "RECONCILIATION_MISMATCH",
          reconciliation_next_attempt_at: null,
        });
        expect(row["reconciliation_evidence"]).toMatchObject({ outcome: "MISMATCH", reason });
        const flags = await openFlags(paid.id);
        expect(flags).toHaveLength(1);
        expect(flags[0]).toMatchObject({
          flag_type: "PAYOUT_RECONCILIATION_MISMATCH",
          detector: "PAYOUT_RECONCILIATION",
          status: "OPEN",
          holds_payouts: true,
          score: 100,
          subject_user_id: USER_ID,
          payout_id: paid.id,
        });
        expect(flags[0]?.["evidence"]).toMatchObject({
          reason,
          chain: "TRON",
          asset: "USDT",
          expectedQuantity: "60",
        });
        // Ids, codes, amounts and a truncated reference only.
        const evidenceText = JSON.stringify(flags[0]?.["evidence"]);
        expect(evidenceText).not.toContain(TRADER_WALLET);
        expect(evidenceText).not.toContain(reference);
        expect(evidenceText).toContain(`${reference.slice(0, 10)}…`);

        // D-44: the payout stays PAID, tier/cycle counting and the money are untouched.
        expect(await payoutStatus(paid.id)).toBe("PAID");
        expect(await payouts.eligibility(USER_ID, fundedAccountId, PAID_AT)).toMatchObject({
          paidPayoutCount: eligibleBefore.paidPayoutCount,
          nextTraderSplitPct: eligibleBefore.nextTraderSplitPct,
        });
        expect(await financialDigest()).toBe(digest);

        // Rolling: the PAID payout keeps the account held until Proceed, and Proceed refuses a
        // transfer the chain contradicted, so the trader cannot start a next payout at all.
        await expect(request("next-payout", SECOND_REQUEST_AT)).rejects.toThrow(
          "PAYOUT_ACCOUNT_NOT_ACTIVE",
        );
        await expect(proceedPayout(paid)).rejects.toThrow("PAYOUT_PROCEED_RECONCILIATION_PENDING");
        expect((await database.client.query("SELECT 1 FROM payout_requests", [])).rowCount).toBe(1);
      },
    );

    it("treats a destination that is not a valid address for its chain as DESTINATION_UNPARSEABLE", async () => {
      const legacyWallet = "TWallet_not_a_real_address_123";
      // P-09B: the request service now refuses this wallet before writing anything.
      await expect(
        (async () =>
          request("unparseable-refused", REQUEST_AT, {
            asset: "USDT",
            network: "TRC20",
            wallet: legacyWallet,
          }))(),
      ).rejects.toMatchObject({ code: "PAYOUT_DESTINATION_INVALID" });
      expect((await database.client.query("SELECT 1 FROM payout_requests", [])).rowCount).toBe(0);
      // A row stored before P-09B: the service's own row, with every column derived from the
      // wallet (ciphertext, hash, request fingerprint) written exactly as it wrote them for this one.
      const payout = await request("unparseable", REQUEST_AT);
      const legacyFingerprint = createHash("sha256")
        .update(
          JSON.stringify({
            fundedAccountId,
            requestedAmount: "100.00000000",
            destination: { asset: "USDT", network: "TRON_TRC20", walletNormalized: legacyWallet },
          }),
          "utf8",
        )
        .digest("hex");
      const planted = await database.client.query(
        `UPDATE payout_requests
            SET wallet_address_encrypted=$2, wallet_normalized_hash=$3,
                eligibility_snapshot=jsonb_set(eligibility_snapshot,'{requestFingerprint}',to_jsonb($4::text))
          WHERE id=$1 AND network='TRON_TRC20' AND status='REQUESTED'
            AND eligibility_snapshot ? 'requestFingerprint'`,
        [
          payout.id,
          cipher.encrypt(legacyWallet),
          createHash("sha256").update(JSON.stringify(legacyWallet), "utf8").digest("hex"),
          legacyFingerprint,
        ],
      );
      expect(planted.rowCount).toBe(1);
      const paid = await markPaid(await toProcessing(payout));
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ mismatched: 1 });
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        reason: "DESTINATION_UNPARSEABLE",
      });
      expect(await openFlags(paid.id)).toHaveLength(1);
    });

    it("is silenced in the operational snapshot only once an admin reviews the flag", async () => {
      const { paid, reference } = await payTrc20();
      lookups.set(reference, () => exactTrc20(1n));
      clock = new Date(PAID_AT.getTime() + minutes(5));
      await reconciliation.runBatch();
      expect((await readOperationalSnapshot(database.client)).payoutReconciliation).toEqual({
        mismatches: 1,
        sourceUnavailable: 0,
      });
      const [flag] = await openFlags(paid.id);
      expect(flag).toBeDefined();
      const flagId = (
        await database.client.query<{ id: string }>(
          "SELECT id FROM risk_flags WHERE payout_id=$1",
          [paid.id],
        )
      ).rows[0]?.id;
      await database.client.query(
        `UPDATE risk_flags SET status='CLEARED',reviewed_by_admin_id=$2,review_reason=$3,
                reviewed_at=$4,version=version+1 WHERE id=$1`,
        [flagId, ADMIN_ID, REASON, new Date(clock.getTime() + minutes(1))],
      );
      expect((await readOperationalSnapshot(database.client)).payoutReconciliation.mismatches).toBe(
        0,
      );
      // The transfer itself still shows the mismatch.
      expect((await transferRow(paid.id))["reconciliation_status"]).toBe("RECONCILIATION_MISMATCH");
    });
  });

  describe("unknown, unconfirmed and unavailable", () => {
    it("waits out the grace period for an unknown transaction, then records TX_NOT_FOUND", async () => {
      const { paid } = await payTrc20();
      clock = new Date(PAID_AT.getTime() + minutes(10));
      expect(await reconciliation.runBatch()).toMatchObject({ claimed: 1, pending: 1 });
      let row = await transferRow(paid.id);
      expect(row).toMatchObject({ reconciliation_status: "PENDING", reconciliation_attempts: 1 });
      expect(row["reconciled_at"]).toBeNull();
      expect(row["reconciliation_next_attempt_at"]).toEqual(
        new Date(clock.getTime() + BASE_BACKOFF_SECONDS * 1000),
      );
      expect(await openFlags(paid.id)).toEqual([]);

      // Not due yet (leased): nothing is claimed.
      expect(await reconciliation.runBatch()).toMatchObject({ claimed: 0 });

      clock = new Date(PAID_AT.getTime() + (GRACE_SECONDS + 60) * 1000);
      expect(await reconciliation.runBatch()).toMatchObject({ claimed: 1, mismatched: 1 });
      row = await transferRow(paid.id);
      expect(row["reconciliation_status"]).toBe("RECONCILIATION_MISMATCH");
      expect(row["reconciliation_evidence"]).toMatchObject({
        reason: "TX_NOT_FOUND",
        graceSeconds: GRACE_SECONDS,
        found: false,
      });
      expect(await openFlags(paid.id)).toHaveLength(1);
      expect(await payoutStatus(paid.id)).toBe("PAID");
    });

    it("keeps a found-but-unconfirmed transaction pending, then flags UNCONFIRMED_AFTER_GRACE", async () => {
      const { paid, reference } = await payTrc20();
      lookups.set(reference, () =>
        foundLookup([tronTransfer({ recipient: TRADER_WALLET, amountUnits: 60_000_000n })], {
          confirmations: 3,
        }),
      );
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ pending: 1 });
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        confirmations: 3,
        requiredConfirmations: 20,
      });
      clock = new Date(PAID_AT.getTime() + (GRACE_SECONDS + 600) * 1000);
      expect(await reconciliation.runBatch()).toMatchObject({ mismatched: 1 });
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        reason: "UNCONFIRMED_AFTER_GRACE",
      });
    });

    it("confirms a transaction that reaches the required depth inside the grace period", async () => {
      const { paid, reference } = await payTrc20();
      let confirmations = 3;
      lookups.set(reference, () =>
        foundLookup([tronTransfer({ recipient: TRADER_WALLET, amountUnits: 60_000_000n })], {
          confirmations,
        }),
      );
      clock = new Date(PAID_AT.getTime() + minutes(5));
      await reconciliation.runBatch();
      confirmations = 25;
      clock = new Date(PAID_AT.getTime() + minutes(20));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "MATCHED",
        reconciliation_attempts: 2,
      });
    });

    it("records SOURCE_UNAVAILABLE with exponential backoff, never a verdict, and recovers", async () => {
      const { paid, reference } = await payTrc20();
      let failing = true;
      lookups.set(reference, () => {
        if (failing) throw new ChainSourceError("HTTP_STATUS", "503");
        return exactTrc20();
      });
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ claimed: 1, sourceUnavailable: 1 });
      let row = await transferRow(paid.id);
      expect(row).toMatchObject({
        reconciliation_status: "SOURCE_UNAVAILABLE",
        reconciliation_attempts: 1,
      });
      expect(row["reconciliation_evidence"]).toMatchObject({
        reason: "SOURCE_UNAVAILABLE",
        kind: "HTTP_STATUS",
      });
      expect(row["reconciliation_next_attempt_at"]).toEqual(
        new Date(clock.getTime() + BASE_BACKOFF_SECONDS * 1000),
      );
      expect((await readOperationalSnapshot(database.client)).payoutReconciliation).toEqual({
        mismatches: 0,
        sourceUnavailable: 1,
      });
      expect(await openFlags(paid.id)).toEqual([]);

      // Even long after the grace period an unreachable source is not a mismatch.
      clock = new Date(PAID_AT.getTime() + (GRACE_SECONDS + 600) * 1000);
      expect(await reconciliation.runBatch()).toMatchObject({ sourceUnavailable: 1 });
      row = await transferRow(paid.id);
      expect(row["reconciliation_attempts"]).toBe(2);
      expect(row["reconciliation_next_attempt_at"]).toEqual(
        new Date(clock.getTime() + 2 * BASE_BACKOFF_SECONDS * 1000),
      );
      expect(await openFlags(paid.id)).toEqual([]);

      failing = false;
      clock = new Date(clock.getTime() + minutes(10));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
      expect((await transferRow(paid.id))["reconciliation_status"]).toBe("MATCHED");
      expect(
        (await readOperationalSnapshot(database.client)).payoutReconciliation.sourceUnavailable,
      ).toBe(0);
    });

    it("does not let two overlapping runs check the same transfer twice", async () => {
      const { paid, reference } = await payTrc20();
      lookups.set(reference, () => exactTrc20());
      clock = new Date(PAID_AT.getTime() + minutes(5));
      const [first, second] = await Promise.all([
        reconciliation.runBatch(),
        reconciliation.runBatch(),
      ]);
      expect(first.claimed + second.claimed).toBe(1);
      expect(lookupCalls).toEqual([reference]);
      expect((await transferRow(paid.id))["reconciliation_attempts"]).toBe(1);
    });
  });

  describe("mark paid evidence (D-05, D-48)", () => {
    it("refuses a reference of the wrong shape for the network and leaves the payout PROCESSING", async () => {
      const processing = await toProcessing(await request("shape-payout"));
      for (const reference of [
        "0x" + txRef("a"),
        txRef("a").slice(1),
        "not-a-hash",
        ` ${txRef("a")}x`,
      ]) {
        await expect(markPaid(processing, { reference })).rejects.toThrow(
          "PAYOUT_TX_REFERENCE_INVALID",
        );
      }
      expect(await payoutStatus(processing.id)).toBe("PROCESSING");
      const transfers = await database.client.query(
        "SELECT 1 FROM payout_provider_transfers WHERE payout_id=$1",
        [processing.id],
      );
      expect(transfers.rowCount).toBe(0);
    });

    it("requires the 0x form for ERC20 and BEP20 and a bare 64-hex form for TRC20 and BTC", async () => {
      const erc20 = await toProcessing(
        await request("erc20-shape", REQUEST_AT, {
          asset: "USDT",
          network: "ERC20",
          wallet: evmAddress("shape"),
        }),
      );
      await expect(markPaid(erc20, { reference: txRef("bare") })).rejects.toThrow(
        "PAYOUT_TX_REFERENCE_INVALID",
      );
      const paid = await markPaid(erc20, { reference: evmTxRef("shape") });
      expect(paid.status).toBe("PAID");
    });

    it("refuses an unknown rail and a USDT quantity other than the exact trader net", async () => {
      const processing = await toProcessing(await request("amount-payout"));
      await expect(markPaid(processing, { provider: "BINANCE" })).rejects.toThrow(
        "PAYOUT_RAIL_UNKNOWN",
      );
      for (const assetQuantity of ["59.99999999", "60.00000001", "100.00000000", "0"]) {
        await expect(markPaid(processing, { assetQuantity })).rejects.toThrow(
          "PAYOUT_ASSET_QUANTITY_MISMATCH",
        );
      }
      await expect(markPaid(processing, { btcUsdRate: "65000" })).rejects.toThrow(
        "PAYOUT_BTC_RATE_NOT_APPLICABLE",
      );
      expect(await payoutStatus(processing.id)).toBe("PROCESSING");
      // The exact net, with trailing precision written differently, is accepted.
      expect((await markPaid(processing, { assetQuantity: "60" })).status).toBe("PAID");
    });

    it("records a BTC payout with its quantity and BTC/USD rate and reconciles satoshis exactly", async () => {
      const processing = await toProcessing(
        await request("btc-payout", REQUEST_AT, {
          asset: "BTC",
          network: "bitcoin",
          wallet: BTC_ADDRESS,
        }),
      );
      await expect(markPaid(processing, { assetQuantity: "0.00060000" })).rejects.toThrow(
        "PAYOUT_BTC_RATE_REQUIRED",
      );
      await expect(
        markPaid(processing, { assetQuantity: "0.00060000", btcUsdRate: "0" }),
      ).rejects.toThrow("PAYOUT_BTC_RATE_REQUIRED");
      const paid = await markPaid(processing, {
        assetQuantity: "0.00060000",
        btcUsdRate: "100000.00000000",
      });
      expect(paid.status).toBe("PAID");
      expect(await transferRow(paid.id)).toMatchObject({
        asset_quantity: "0.00060000",
        btc_usd_rate: "100000.00000000",
        marked_paid_by_admin_id: PAYER_ID,
      });
      const reference = txRef(`transfer-${paid.id}`);
      let sats = 60_001n;
      lookups.set(reference, () => ({
        found: true,
        succeeded: true,
        confirmations: 6,
        blockHeight: 800_000,
        blockTime: new Date("2026-09-16T10:30:00.000Z"),
        transfers: [
          { tokenContract: null, sender: null, recipient: OTHER_BTC_ADDRESS, amountUnits: 5n },
          { tokenContract: null, sender: null, recipient: BTC_ADDRESS, amountUnits: sats },
        ],
        inputAddresses: [],
      }));
      clock = new Date(PAID_AT.getTime() + minutes(5));
      await reconciliation.runBatch();
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        reason: "AMOUNT_MISMATCH",
        observedQuantities: ["0.00060001"],
      });
      // A mismatch is final until an audited resolution reopens it; here the exact amount.
      sats = 60_000n;
      const resolved = await runWithAdminAudit(
        {
          handler: "test",
          surface: "ADMIN",
          action: "PAYOUT_RECONCILIATION_RESOLVE",
          targetType: "PAYOUT",
          routeTargetId: paid.id,
          ip: "203.0.113.30",
          userAgent: "reconciliation-test",
          requestId: "req-resolve-btc",
          actor: { id: RESOLVER_ID, role: "SUPER_ADMIN" },
          recorded: 0,
        },
        () =>
          reconciliation.resolve({
            payoutId: paid.id,
            adminId: RESOLVER_ID,
            action: "REQUEUE",
            reason: REASON,
            at: new Date(clock.getTime() + minutes(1)),
          }),
      );
      expect(resolved.reconciliationStatus).toBe("PENDING");
      clock = new Date(clock.getTime() + minutes(10));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
    });

    it("stores the canonical network whatever alias the trader typed, and refuses unsupported pairs", async () => {
      const aliased = await request("alias-payout", REQUEST_AT, {
        asset: "USDT",
        network: "trc20",
        wallet: TRADER_WALLET,
      });
      const stored = await database.client.query<{ network: string }>(
        "SELECT network FROM payout_requests WHERE id=$1",
        [aliased.id],
      );
      expect(stored.rows[0]?.network).toBe("TRON_TRC20");
      const unsupported: Destination[] = [
        { asset: "USDT", network: "SOLANA", wallet: TRADER_WALLET },
        { asset: "USDT", network: "BITCOIN_MAINNET", wallet: BTC_ADDRESS },
        { asset: "BTC", network: "TRON_TRC20", wallet: TRADER_WALLET },
        { asset: "ETH" as PayoutAsset, network: "ERC20", wallet: evmAddress("x") },
      ];
      for (const destination of unsupported) {
        // `request` validates the rail before it opens a transaction, so it can throw synchronously.
        await expect(
          (async () =>
            request(
              `unsupported-${destination.network}-${destination.asset}`,
              REQUEST_AT,
              destination,
            ))(),
        ).rejects.toThrow("PAYOUT_NETWORK_UNSUPPORTED");
      }
    });

    it("stores the destination encrypted and never writes it to the transfer or the flag", async () => {
      const { paid } = await payTrc20();
      const stored = await database.client.query<{ wallet_address_encrypted: string }>(
        "SELECT wallet_address_encrypted FROM payout_requests WHERE id=$1",
        [paid.id],
      );
      const encrypted = stored.rows[0]?.wallet_address_encrypted ?? "";
      expect(encrypted).not.toContain(TRADER_WALLET);
      expect(cipher.decrypt(encrypted)).toBe(TRADER_WALLET);
      const transferText = JSON.stringify(await transferRow(paid.id));
      expect(transferText).not.toContain(TRADER_WALLET);
    });
  });

  describe("USDT amount on 6-decimal chains (D-53)", () => {
    /** A request whose net has more than 6 decimals: 100.00000001 x 60% = 60.00000001. */
    async function oddNetProcessing(destination: Destination) {
      await setFlatProfit("100.00000001");
      const payout = await request("odd-net", REQUEST_AT, destination, "100.00000001");
      expect(payout.traderNetAmount).toBe("60.00000001");
      return toProcessing(payout);
    }

    it("requires the net rounded UP to the token's decimals, refuses the exact 8-decimal net and any lower amount", async () => {
      const processing = await oddNetProcessing(TRC20);
      for (const assetQuantity of ["60.00000001", "60.000000", "60", "60.000002"]) {
        await expect(markPaid(processing, { assetQuantity })).rejects.toThrow(
          "PAYOUT_ASSET_QUANTITY_MISMATCH",
        );
      }
      const paid = await markPaid(processing, { assetQuantity: "60.000001" });
      expect(paid.status).toBe("PAID");
      // The payout, its net and the ledger are untouched by the rounding: only the transfer differs.
      expect(
        (
          await database.client.query(
            "SELECT trader_net_amount::text FROM payout_requests WHERE id=$1",
            [paid.id],
          )
        ).rows[0],
      ).toEqual({ trader_net_amount: "60.00000001" });
      expect((await transferRow(paid.id))["asset_quantity"]).toBe("60.00000100");

      // The chain must show exactly the rounded amount: 60.000001 matches, the old net cannot exist on chain.
      const reference = txRef(`transfer-${paid.id}`);
      lookups.set(reference, () => exactTrc20(60_000_001n));
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        expectedQuantity: "60.000001",
        amountMatched: true,
      });
    });

    it("flags a transfer of the unrounded amount (60.000000) as an amount mismatch", async () => {
      const processing = await oddNetProcessing(TRC20);
      const paid = await markPaid(processing, { assetQuantity: "60.000001" });
      lookups.set(txRef(`transfer-${paid.id}`), () => exactTrc20(60_000_000n));
      clock = new Date(PAID_AT.getTime() + minutes(5));
      await reconciliation.runBatch();
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        reason: "AMOUNT_MISMATCH",
        observedQuantities: ["60"],
        expectedQuantity: "60.000001",
      });
    });

    it("leaves BEP20 (18 decimals) and a net that is already 6-decimal unchanged", async () => {
      const evmRecipient = evmAddress("bep20-odd");
      const bep20 = await oddNetProcessing({
        asset: "USDT",
        network: "BEP20",
        wallet: evmRecipient,
      });
      await expect(
        markPaid(bep20, { assetQuantity: "60.000001", reference: evmTxRef("odd") }),
      ).rejects.toThrow("PAYOUT_ASSET_QUANTITY_MISMATCH");
      const paid = await markPaid(bep20, {
        assetQuantity: "60.00000001",
        reference: evmTxRef("odd"),
      });
      expect(paid.status).toBe("PAID");
      lookups.set(evmTxRef("odd"), () =>
        foundLookup([
          evmTransfer({
            recipient: evmRecipient,
            amountUnits: 60_000_000_010_000_000_000n,
            contract: BSC_USDT,
          }),
        ]),
      );
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
    });

    it("keeps the round-number case exactly as before", async () => {
      const processing = await toProcessing(await request("round-net"));
      await expect(markPaid(processing, { assetQuantity: "60.000001" })).rejects.toThrow(
        "PAYOUT_ASSET_QUANTITY_MISMATCH",
      );
      expect((await markPaid(processing, { assetQuantity: "60.000000" })).status).toBe("PAID");
    });
  });

  describe("one transaction, one payout (review M-2)", () => {
    /** A second payout of the same trader, ready for "mark paid" a week later. */
    async function secondProcessing() {
      const second = await request("second-payout", SECOND_REQUEST_AT);
      return toProcessing(second, SECOND_REQUEST_AT);
    }

    it("refuses a transaction reference that already settled another payout, whatever its letter case", async () => {
      const { reference } = await payTrc20AndProceed();
      const processing = await secondProcessing();
      for (const candidate of [reference, reference.toUpperCase()]) {
        await expect(
          markPaid(processing, { reference: candidate, at: SECOND_REQUEST_AT }),
        ).rejects.toThrow("PAYOUT_TX_REFERENCE_ALREADY_USED");
      }
      // Nothing was recorded: still PROCESSING, no second transfer, no second debit.
      expect(await payoutStatus(processing.id)).toBe("PROCESSING");
      expect(
        (await database.client.query("SELECT 1 FROM payout_provider_transfers", [])).rowCount,
      ).toBe(1);
      // A fresh transaction works.
      const paid = await markPaid(processing, {
        reference: txRef("a-different-transaction"),
        at: SECOND_REQUEST_AT,
      });
      expect(paid.status).toBe("PAID");
    });

    it("keeps the uniqueness per network: the same hash text on another chain is another transaction", async () => {
      const { reference } = await payTrc20AndProceed();
      const btc = await toProcessing(
        await request("btc-second", SECOND_REQUEST_AT, {
          asset: "BTC",
          network: "bitcoin",
          wallet: BTC_ADDRESS,
        }),
        SECOND_REQUEST_AT,
      );
      const paid = await markPaid(btc, {
        reference,
        assetQuantity: "0.00070000",
        btcUsdRate: "100000.00000000",
        at: SECOND_REQUEST_AT,
      });
      expect(paid.status).toBe("PAID");
    });

    it("is also enforced by the database, whichever code writes the transfer", async () => {
      const { reference } = await payTrc20AndProceed();
      const processing = await secondProcessing();
      await expect(
        database.client.query(
          `INSERT INTO payout_provider_transfers
             (id,payout_id,provider,provider_idempotency_key,provider_reference,status,outcome_state,
              request_fingerprint,asset_quantity,asset,network,created_at,updated_at,version)
           SELECT gen_random_uuid(),$1,provider,'other-key',upper(provider_reference),status,outcome_state,
                  'f'||substr(request_fingerprint,2),asset_quantity,asset,network,created_at,updated_at,0
             FROM payout_provider_transfers WHERE provider_reference=$2`,
          [processing.id, reference],
        ),
      ).rejects.toMatchObject({
        code: "23505",
        constraint: PAYOUT_TX_REFERENCE_INDEX,
      });
      // A lost race on the index surfaces as the same stable code as the service check.
      expect(() =>
        rethrowDuplicateTxReference({ code: "23505", constraint: PAYOUT_TX_REFERENCE_INDEX }),
      ).toThrow("PAYOUT_TX_REFERENCE_ALREADY_USED");
      expect(() =>
        rethrowDuplicateTxReference({ code: "23505", constraint: "other_unique" }),
      ).toThrow(expect.objectContaining({ code: "23505" }) as Error);
    });

    it("treats a transaction older than the payout's approval as a mismatch that raises the flag", async () => {
      const { paid, reference } = await payTrc20();
      // Right token, recipient and amount, enough confirmations: but a week before the approval.
      lookups.set(reference, () =>
        foundLookup([tronTransfer({ recipient: TRADER_WALLET, amountUnits: 60_000_000n })], {
          blockTime: new Date("2026-09-09T09:00:00.000Z"),
        }),
      );
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ claimed: 1, mismatched: 1 });
      const row = await transferRow(paid.id);
      expect(row["reconciliation_status"]).toBe("RECONCILIATION_MISMATCH");
      expect(row["reconciliation_evidence"]).toMatchObject({
        reason: "TX_PREDATES_PAYOUT",
        blockTime: "2026-09-09T09:00:00.000Z",
        notBefore: PAID_AT.toISOString(),
      });
      expect(await openFlags(paid.id)).toHaveLength(1);
      expect(await payoutStatus(paid.id)).toBe("PAID");
    });

    it("matches a transaction produced after the approval", async () => {
      const { paid, reference } = await payTrc20();
      lookups.set(reference, () => exactTrc20());
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
      expect((await transferRow(paid.id))["reconciliation_evidence"]).toMatchObject({
        blockTime: "2026-09-16T10:00:00.000Z",
      });
    });
  });

  describe("database guards and audited resolution", () => {
    async function mismatched() {
      const { paid, reference } = await payTrc20();
      lookups.set(reference, () => exactTrc20(59_000_000n));
      clock = new Date(PAID_AT.getTime() + minutes(5));
      await reconciliation.runBatch();
      return { paid, reference };
    }

    function asResolver<Result>(payoutId: string, run: () => Promise<Result>) {
      return runWithAdminAudit(
        {
          handler: "AdminPayoutReconciliationController.test",
          surface: "ADMIN",
          action: "PAYOUT_RECONCILIATION_RESOLVE",
          targetType: "PAYOUT",
          routeTargetId: payoutId,
          ip: "203.0.113.31",
          userAgent: "reconciliation-test",
          requestId: "req-resolve",
          actor: { id: RESOLVER_ID, role: "SUPER_ADMIN" },
          recorded: 0,
        },
        run,
      );
    }

    it("refuses direct changes to a final result, to transfer facts and to the reference", async () => {
      const { paid } = await mismatched();
      const attempts: [string, string][] = [
        [
          "UPDATE payout_provider_transfers SET reconciliation_status='MATCHED',reconciled_at=reconciled_at WHERE payout_id=$1",
          "PAYOUT_RECONCILIATION_FINAL",
        ],
        [
          "UPDATE payout_provider_transfers SET reconciliation_status='PENDING',reconciled_at=NULL WHERE payout_id=$1",
          "PAYOUT_RECONCILIATION_FINAL",
        ],
        [
          "UPDATE payout_provider_transfers SET reconciliation_evidence='{}'::jsonb WHERE payout_id=$1",
          "PAYOUT_RECONCILIATION_FINAL",
        ],
        [
          "UPDATE payout_provider_transfers SET asset_quantity='59.00000000' WHERE payout_id=$1",
          "PAYOUT_TRANSFER_IMMUTABLE",
        ],
        [
          "UPDATE payout_provider_transfers SET provider='OTHER' WHERE payout_id=$1",
          "PAYOUT_TRANSFER_IMMUTABLE",
        ],
        [
          `UPDATE payout_provider_transfers SET marked_paid_by_admin_id='${ADMIN_ID}' WHERE payout_id=$1`,
          "PAYOUT_TRANSFER_IMMUTABLE",
        ],
        [
          `UPDATE payout_provider_transfers SET provider_reference='${txRef("swap")}' WHERE payout_id=$1`,
          "PAYOUT_TRANSFER_IMMUTABLE",
        ],
      ];
      for (const [sql, message] of attempts) {
        await expect(database.client.query(sql, [paid.id])).rejects.toThrow(message);
      }
      expect((await transferRow(paid.id))["reconciliation_status"]).toBe("RECONCILIATION_MISMATCH");
    });

    it("does not accept a well-formed setting that names no resolution of this transfer", async () => {
      const { paid } = await mismatched();
      for (const setting of [randomUUID(), ""]) {
        await expect(
          withTransaction(database.client.pool, async (transaction) => {
            await transaction.query(
              "SELECT set_config('prop_venturas.payout_reconciliation_resolution_id',$1,true)",
              [setting],
            );
            await transaction.query(
              `UPDATE payout_provider_transfers SET reconciliation_status='PENDING',
                      reconciliation_evidence='{}'::jsonb,reconciliation_attempts=0,
                      reconciliation_next_attempt_at=now(),reconciled_at=NULL
                WHERE payout_id=$1`,
              [paid.id],
            );
          }),
        ).rejects.toThrow("PAYOUT_RECONCILIATION_FINAL");
      }
    });

    it("keeps the resolution log append-only", async () => {
      const { paid } = await mismatched();
      await asResolver(paid.id, () =>
        reconciliation.resolve({
          payoutId: paid.id,
          adminId: RESOLVER_ID,
          action: "REQUEUE",
          reason: REASON,
          at: new Date(clock.getTime() + minutes(1)),
        }),
      );
      await expect(
        database.client.query("UPDATE payout_reconciliation_resolutions SET reason=reason", []),
      ).rejects.toThrow();
      await expect(
        database.client.query("DELETE FROM payout_reconciliation_resolutions", []),
      ).rejects.toThrow();
    });

    it("REQUEUE reopens a mismatch to PENDING, audits it, keeps the flag open and lets the chain decide again", async () => {
      const { paid, reference } = await mismatched();
      const digest = await financialDigest();
      const at = new Date(clock.getTime() + minutes(1));
      const resolved = await asResolver(paid.id, () =>
        reconciliation.resolve({
          payoutId: paid.id,
          adminId: RESOLVER_ID,
          action: "REQUEUE",
          reason: REASON,
          at,
        }),
      );
      expect(resolved.reconciliationStatus).toBe("PENDING");
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "PENDING",
        reconciliation_attempts: 0,
        reconciled_at: null,
        reconciliation_evidence: {},
      });
      const log = await database.client.query<Record<string, unknown>>(
        `SELECT admin_id,action,previous_status,previous_evidence,previous_provider_reference,
                new_provider_reference,reason FROM payout_reconciliation_resolutions WHERE payout_id=$1`,
        [paid.id],
      );
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0]).toMatchObject({
        admin_id: RESOLVER_ID,
        action: "REQUEUE",
        previous_status: "RECONCILIATION_MISMATCH",
        previous_provider_reference: reference,
        new_provider_reference: null,
        reason: REASON,
      });
      expect(log.rows[0]?.["previous_evidence"]).toMatchObject({ reason: "AMOUNT_MISMATCH" });
      const audit = await database.client.query<Record<string, unknown>>(
        `SELECT actor_id,action,after FROM admin_audit_events
          WHERE action='PAYOUT_RECONCILIATION_RESOLVE' AND target_id=$1`,
        [paid.id],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]).toMatchObject({
        actor_id: RESOLVER_ID,
        after: { reconciliationStatus: "PENDING", action: "REQUEUE", reason: REASON },
      });
      // The resolution decides nothing: the flag still holds payouts until RISK_FLAGS_REVIEW.
      expect((await openFlags(paid.id))[0]).toMatchObject({ status: "OPEN", holds_payouts: true });
      expect(await financialDigest()).toBe(digest);

      // The grace period restarts at the resolution; the chain now agrees.
      lookups.set(reference, () => exactTrc20());
      clock = new Date(at.getTime() + minutes(2));
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
      expect((await transferRow(paid.id))["reconciliation_status"]).toBe("MATCHED");
    });

    it("a repeated mismatch after a resolution raises a fresh flag instead of reusing the old one", async () => {
      const { paid } = await mismatched();
      await asResolver(paid.id, () =>
        reconciliation.resolve({
          payoutId: paid.id,
          adminId: RESOLVER_ID,
          action: "REQUEUE",
          reason: REASON,
          at: new Date(clock.getTime() + minutes(1)),
        }),
      );
      clock = new Date(clock.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ mismatched: 1 });
      const flags = await openFlags(paid.id);
      expect(flags).toHaveLength(2);
      expect(
        flags
          .map(
            (flag) => (flag["evidence"] as { resolutionGeneration: number }).resolutionGeneration,
          )
          .sort(),
      ).toEqual([0, 1]);
    });

    it("CORRECT_REFERENCE replaces the reference and fingerprint through the audited path only", async () => {
      const { paid, reference } = await mismatched();
      const corrected = txRef("corrected-transfer");
      await expect(
        asResolver(paid.id, () =>
          reconciliation.resolve({
            payoutId: paid.id,
            adminId: RESOLVER_ID,
            action: "CORRECT_REFERENCE",
            providerReference: "not-a-hash",
            reason: REASON,
            at: clock,
          }),
        ),
      ).rejects.toThrow("PAYOUT_TX_REFERENCE_INVALID");
      await expect(
        asResolver(paid.id, () =>
          reconciliation.resolve({
            payoutId: paid.id,
            adminId: RESOLVER_ID,
            action: "CORRECT_REFERENCE",
            providerReference: reference.toUpperCase(),
            reason: REASON,
            at: clock,
          }),
        ),
      ).rejects.toThrow("PAYOUT_RECONCILIATION_REFERENCE_UNCHANGED");
      const before = await database.client.query<{ request_fingerprint: string }>(
        "SELECT request_fingerprint FROM payout_provider_transfers WHERE payout_id=$1",
        [paid.id],
      );
      await asResolver(paid.id, () =>
        reconciliation.resolve({
          payoutId: paid.id,
          adminId: RESOLVER_ID,
          action: "CORRECT_REFERENCE",
          providerReference: corrected.toUpperCase(),
          reason: REASON,
          at: new Date(clock.getTime() + minutes(1)),
        }),
      );
      const after = await database.client.query<{
        request_fingerprint: string;
        provider_reference: string;
      }>(
        "SELECT request_fingerprint,provider_reference FROM payout_provider_transfers WHERE payout_id=$1",
        [paid.id],
      );
      expect(after.rows[0]?.provider_reference).toBe(corrected);
      expect(after.rows[0]?.request_fingerprint).not.toBe(before.rows[0]?.request_fingerprint);
      const log = await database.client.query<Record<string, unknown>>(
        "SELECT previous_provider_reference,new_provider_reference FROM payout_reconciliation_resolutions WHERE payout_id=$1",
        [paid.id],
      );
      expect(log.rows).toEqual([
        { previous_provider_reference: reference, new_provider_reference: corrected },
      ]);
      lookups.set(corrected, () => exactTrc20());
      clock = new Date(clock.getTime() + minutes(10));
      await reconciliation.runBatch();
      expect(lookupCalls).toContain(corrected);
      expect((await transferRow(paid.id))["reconciliation_status"]).toBe("MATCHED");
    });

    it("refuses to correct a reference to one that already settled another payout (review M-2)", async () => {
      // A first payout owns one transaction (reconciled and released by Proceed). The second
      // payout is paid on another transaction and then flagged; correcting it to the first
      // payout's transaction is refused.
      const { reference: ownedReference } = await payTrc20AndProceed("owner-payout");
      const secondProcessing = await toProcessing(
        await request("second-owner", SECOND_REQUEST_AT),
        SECOND_REQUEST_AT,
      );
      const second = await markPaid(secondProcessing, { at: SECOND_REQUEST_AT });
      const secondReference = txRef(`transfer-${second.id}`);
      lookups.set(secondReference, () => exactTrc20(59_000_000n));
      clock = new Date(SECOND_REQUEST_AT.getTime() + minutes(5));
      await reconciliation.runBatch();
      expect((await transferRow(second.id))["reconciliation_status"]).toBe(
        "RECONCILIATION_MISMATCH",
      );
      for (const candidate of [ownedReference, ownedReference.toUpperCase()]) {
        await expect(
          asResolver(second.id, () =>
            reconciliation.resolve({
              payoutId: second.id,
              adminId: RESOLVER_ID,
              action: "CORRECT_REFERENCE",
              providerReference: candidate,
              reason: REASON,
              at: clock,
            }),
          ),
        ).rejects.toThrow("PAYOUT_TX_REFERENCE_ALREADY_USED");
      }
      // Refused: still the original final result and reference, no resolution row.
      expect(await transferRow(second.id)).toMatchObject({
        reconciliation_status: "RECONCILIATION_MISMATCH",
        provider_reference: secondReference,
      });
      expect(
        (await database.client.query("SELECT 1 FROM payout_reconciliation_resolutions", []))
          .rowCount,
      ).toBe(0);
    });

    it("refuses to resolve what is still pending, or a payout without a transfer", async () => {
      const { paid } = await payTrc20();
      await expect(
        asResolver(paid.id, () =>
          reconciliation.resolve({
            payoutId: paid.id,
            adminId: RESOLVER_ID,
            action: "REQUEUE",
            reason: REASON,
            at: clock,
          }),
        ),
      ).rejects.toThrow("PAYOUT_RECONCILIATION_NOT_RESOLVABLE");
      await expect(
        asResolver(paid.id, () =>
          reconciliation.resolve({
            payoutId: randomUUID(),
            adminId: RESOLVER_ID,
            action: "REQUEUE",
            reason: REASON,
            at: clock,
          }),
        ),
      ).rejects.toThrow("PAYOUT_RECONCILIATION_NOT_FOUND");
    });

    it("does not persist a verdict for the old reference after CORRECT_REFERENCE during the chain call (P-07)", async () => {
      const { paid, reference } = await payTrc20();
      const corrected = txRef("corrected-during-lookup");
      let phase: "unavailable" | "race" | "after" = "unavailable";
      lookups.set(reference, async () => {
        if (phase === "unavailable") throw new ChainSourceError("HTTP_STATUS", "503");
        if (phase === "race") {
          phase = "after";
          // The admin corrects the reference while the chain is still being asked about the old one.
          await asResolver(paid.id, () =>
            reconciliation.resolve({
              payoutId: paid.id,
              adminId: RESOLVER_ID,
              action: "CORRECT_REFERENCE",
              providerReference: corrected,
              reason: REASON,
              at: clock,
            }),
          );
        }
        return exactTrc20();
      });
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ sourceUnavailable: 1 });

      phase = "race";
      clock = new Date(clock.getTime() + minutes(2));
      expect(await reconciliation.runBatch()).toMatchObject({
        claimed: 1,
        skipped: 1,
        matched: 0,
        failed: 0,
      });
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "PENDING",
        provider_reference: corrected,
        reconciliation_attempts: 0,
        reconciliation_evidence: {},
        reconciled_at: null,
      });
      expect(await openFlags(paid.id)).toEqual([]);

      // The next run asks the chain about the corrected reference.
      lookups.set(corrected, () => exactTrc20());
      expect(await reconciliation.runBatch()).toMatchObject({ matched: 1 });
      expect(lookupCalls.at(-1)).toBe(corrected);
      expect((await transferRow(paid.id))["reconciliation_status"]).toBe("MATCHED");
    });

    it("does not persist a verdict computed before a REQUEUE restarted the grace period (P-07)", async () => {
      const { paid, reference } = await payTrc20();
      let phase: "unavailable" | "race" | "after" = "unavailable";
      lookups.set(reference, async () => {
        if (phase === "unavailable") throw new ChainSourceError("HTTP_STATUS", "503");
        if (phase === "race") {
          phase = "after";
          await asResolver(paid.id, () =>
            reconciliation.resolve({
              payoutId: paid.id,
              adminId: RESOLVER_ID,
              action: "REQUEUE",
              reason: REASON,
              at: clock,
            }),
          );
        }
        return { found: false };
      });
      clock = new Date(PAID_AT.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ sourceUnavailable: 1 });

      // Past the original grace period: the stale run would call it TX_NOT_FOUND.
      phase = "race";
      clock = new Date(PAID_AT.getTime() + (GRACE_SECONDS + 600) * 1000);
      expect(await reconciliation.runBatch()).toMatchObject({
        claimed: 1,
        skipped: 1,
        mismatched: 0,
        failed: 0,
      });
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "PENDING",
        provider_reference: reference,
        reconciliation_attempts: 0,
        reconciled_at: null,
      });
      expect(await openFlags(paid.id)).toEqual([]);

      // Still inside the grace period the REQUEUE restarted.
      clock = new Date(clock.getTime() + minutes(2));
      expect(await reconciliation.runBatch()).toMatchObject({ pending: 1 });
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "PENDING",
        reconciliation_attempts: 1,
      });
      expect(await openFlags(paid.id)).toEqual([]);
    });

    const REOPEN_SQL = `UPDATE payout_provider_transfers SET reconciliation_status='PENDING',
                               reconciliation_evidence='{}'::jsonb,reconciliation_attempts=0,
                               reconciliation_next_attempt_at=now(),reconciled_at=NULL
                         WHERE payout_id=$1`;

    /** Inserts a resolution row with the values `resolve` writes, then names it in the setting. */
    async function insertResolution(
      transaction: DatabaseTransaction,
      payoutId: string,
      resolution: { action: "REQUEUE" } | { action: "CORRECT_REFERENCE"; reference: string },
    ): Promise<string> {
      const id = randomUUID();
      await transaction.query(
        `INSERT INTO payout_reconciliation_resolutions
           (id,transfer_id,payout_id,admin_id,action,previous_status,previous_evidence,
            previous_provider_reference,new_provider_reference,reason,created_at)
         SELECT $1,transfer.id,transfer.payout_id,$2,$3,transfer.reconciliation_status,
                transfer.reconciliation_evidence,transfer.provider_reference,$4,$5,$6
           FROM payout_provider_transfers transfer WHERE transfer.payout_id=$7`,
        [
          id,
          RESOLVER_ID,
          resolution.action,
          resolution.action === "CORRECT_REFERENCE" ? resolution.reference : null,
          REASON,
          clock,
          payoutId,
        ],
      );
      await transaction.query(
        "SELECT set_config('prop_venturas.payout_reconciliation_resolution_id',$1,true)",
        [id],
      );
      return id;
    }

    it("refuses a replayed resolution id from an earlier transaction, even on the same transfer (P-10)", async () => {
      const { paid, reference } = await mismatched();
      const { resolutionId } = await asResolver(paid.id, () =>
        reconciliation.resolve({
          payoutId: paid.id,
          adminId: RESOLVER_ID,
          action: "REQUEUE",
          reason: REASON,
          at: new Date(clock.getTime() + minutes(1)),
        }),
      );
      clock = new Date(clock.getTime() + minutes(5));
      expect(await reconciliation.runBatch()).toMatchObject({ mismatched: 1 });

      const replays: [string, readonly unknown[], string][] = [
        [REOPEN_SQL, [paid.id], "PAYOUT_RECONCILIATION_FINAL"],
        [
          `UPDATE payout_provider_transfers SET reconciliation_status='PENDING',
                  reconciliation_evidence='{}'::jsonb,reconciliation_attempts=0,
                  reconciliation_next_attempt_at=now(),reconciled_at=NULL,provider_reference=$2
            WHERE payout_id=$1`,
          [paid.id, txRef("replay")],
          "PAYOUT_TRANSFER_IMMUTABLE",
        ],
      ];
      for (const [sql, values, message] of replays) {
        await expect(
          withTransaction(database.client.pool, async (transaction) => {
            await transaction.query(
              "SELECT set_config('prop_venturas.payout_reconciliation_resolution_id',$1,true)",
              [resolutionId],
            );
            await transaction.query(sql, values);
          }),
        ).rejects.toThrow(message);
      }
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "RECONCILIATION_MISMATCH",
        provider_reference: reference,
      });
    });

    it("uses a resolution once: a second update in the same transaction cannot reuse it (P-10)", async () => {
      const { paid, reference } = await mismatched();
      const corrected = txRef("single-use-corrected");
      await expect(
        withTransaction(database.client.pool, async (transaction) => {
          await insertResolution(transaction, paid.id, {
            action: "CORRECT_REFERENCE",
            reference: corrected,
          });
          await transaction.query(
            `UPDATE payout_provider_transfers SET reconciliation_status='PENDING',
                    reconciliation_evidence='{}'::jsonb,reconciliation_attempts=0,
                    reconciliation_next_attempt_at=now(),reconciled_at=NULL,provider_reference=$2
              WHERE payout_id=$1`,
            [paid.id, corrected],
          );
          // The resolution is spent: the transfer no longer has the state it was recorded for.
          await transaction.query(
            "UPDATE payout_provider_transfers SET provider_reference=$2 WHERE payout_id=$1",
            [paid.id, txRef("single-use-second")],
          );
        }),
      ).rejects.toThrow("PAYOUT_TRANSFER_IMMUTABLE");
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "RECONCILIATION_MISMATCH",
        provider_reference: reference,
      });
    });

    it("refuses a REQUEUE resolution used to change the reference (P-10)", async () => {
      const { paid, reference } = await mismatched();
      await expect(
        withTransaction(database.client.pool, async (transaction) => {
          await insertResolution(transaction, paid.id, { action: "REQUEUE" });
          await transaction.query(
            `UPDATE payout_provider_transfers SET reconciliation_status='PENDING',
                    reconciliation_evidence='{}'::jsonb,reconciliation_attempts=0,
                    reconciliation_next_attempt_at=now(),reconciled_at=NULL,provider_reference=$2
              WHERE payout_id=$1`,
            [paid.id, txRef("requeue-swap")],
          );
        }),
      ).rejects.toThrow("PAYOUT_TRANSFER_IMMUTABLE");
      expect(await transferRow(paid.id)).toMatchObject({
        reconciliation_status: "RECONCILIATION_MISMATCH",
        provider_reference: reference,
      });
    });

    it("stamps inserted_xact_id itself, whatever the caller supplies (P-10)", async () => {
      const { paid } = await mismatched();
      const stamped = await withTransaction(database.client.pool, async (transaction) => {
        const id = randomUUID();
        await transaction.query(
          `INSERT INTO payout_reconciliation_resolutions
             (id,transfer_id,payout_id,admin_id,action,previous_status,previous_evidence,
              previous_provider_reference,new_provider_reference,reason,created_at,inserted_xact_id)
           SELECT $1,transfer.id,transfer.payout_id,$2,'REQUEUE',transfer.reconciliation_status,
                  transfer.reconciliation_evidence,transfer.provider_reference,NULL,$3,$4,'1'::xid8
             FROM payout_provider_transfers transfer WHERE transfer.payout_id=$5`,
          [id, RESOLVER_ID, REASON, clock, paid.id],
        );
        return (
          await transaction.query<{ same: boolean; stamped: string | null }>(
            `SELECT inserted_xact_id = pg_current_xact_id() AS same,inserted_xact_id::text AS stamped
               FROM payout_reconciliation_resolutions WHERE id=$1`,
            [id],
          )
        ).rows[0];
      });
      expect(stamped?.stamped).not.toBe("1");
      expect(stamped?.same).toBe(true);
      // A REQUEUE used in its own transaction through the service still reopens the transfer.
      await asResolver(paid.id, () =>
        reconciliation.resolve({
          payoutId: paid.id,
          adminId: RESOLVER_ID,
          action: "REQUEUE",
          reason: REASON,
          at: new Date(clock.getTime() + minutes(1)),
        }),
      );
      expect((await transferRow(paid.id))["reconciliation_status"]).toBe("PENDING");
    });

    it("lists every transfer's reconciliation state for the Admin read model without the destination", async () => {
      const { paid } = await mismatched();
      const list = await reconciliation.listTransfers();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        payoutId: paid.id,
        reconciliationStatus: "RECONCILIATION_MISMATCH",
        markedPaidByAdminId: PAYER_ID,
        asset: "USDT",
        network: "TRON_TRC20",
        assetQuantity: "60.00000000",
        btcUsdRate: null,
      });
      expect(JSON.stringify(list)).not.toContain(TRADER_WALLET);
    });
  });
});
