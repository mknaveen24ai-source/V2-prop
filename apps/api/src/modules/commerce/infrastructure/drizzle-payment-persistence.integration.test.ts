import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openPaymentTestWorld, type PaymentTestWorld } from "../testing/payment-test-database.js";

describe("payment persistence against PostgreSQL", () => {
  let world: PaymentTestWorld;

  beforeAll(async () => {
    world = await openPaymentTestWorld();
  }, 60_000);

  afterAll(async () => {
    if (world !== undefined) await world.close();
  }, 30_000);

  it("reserves one payment per obligation under concurrency and stores the hosted invoice binding", async () => {
    const issued = await world.freshPayment({ bind: false });
    const { userId, obligationId, invoice } = issued;
    const attempts = await Promise.all(
      ["first", "second"].map((suffix) =>
        world.billing.reservePayment({
          userId,
          obligationId,
          idempotencyKey: `${userId}:${suffix}`,
          provider: "MOCK",
          network: "NOWPAYMENTS_HOSTED",
        }),
      ),
    );
    // The fixture already reserved the obligation's single payment: nobody creates a second one.
    expect(attempts.filter((attempt) => attempt.created)).toHaveLength(0);
    expect(new Set(attempts.map((attempt) => attempt.id))).toEqual(new Set([issued.payment.id]));

    const bound = await world.persistence.bindPaymentInvoice({
      paymentId: issued.payment.id,
      invoice,
      boundAt: world.clock.now(),
      nextReconciliationAt: new Date(world.clock.now().getTime() + 60_000),
    });
    expect(bound).toMatchObject({
      provider: "MOCK",
      network: "NOWPAYMENTS_HOSTED",
      providerReference: invoice.id,
      status: "AWAITING_PAYMENT",
    });
    const facts = await world.database.client.query<
      { payments: number; invoices: number; source_amount: string } & Record<string, unknown>
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM payments WHERE billing_obligation_id=$1) AS payments,
         (SELECT COUNT(*)::int FROM payment_provider_invoices WHERE payment_id=$2) AS invoices,
         (SELECT source_amount::text FROM payment_provider_invoices WHERE payment_id=$2) AS source_amount`,
      [obligationId, issued.payment.id],
    );
    // The bind stores the invoice id on the payment; evidence rows are per provider PAYMENT.
    expect(facts.rows[0]).toEqual({ payments: 1, invoices: 0, source_amount: null });
    await world.rig.apply({ invoice: { ...invoice, status: "new" }, trigger: "SCHEDULED" });
    const observed = await world.database.client.query<
      { invoices: number; source_amount: string } & Record<string, unknown>
    >(
      `SELECT COUNT(*)::int AS invoices, MAX(source_amount)::text AS source_amount
         FROM payment_provider_invoices WHERE payment_id=$1`,
      [issued.payment.id],
    );
    expect(observed.rows[0]).toEqual({ invoices: 1, source_amount: issued.amount });
  });

  it("refuses an invoice whose binding differs from the intent and a retired provider's payment", async () => {
    const issued = await world.freshPayment({ bind: false });
    await expect(
      world.persistence.bindPaymentInvoice({
        paymentId: issued.payment.id,
        invoice: { ...issued.invoice, amount: "10.00000000" },
        boundAt: world.clock.now(),
        nextReconciliationAt: new Date(world.clock.now().getTime() + 60_000),
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_PROVIDER_BINDING_MISMATCH" });
    await expect(
      world.persistence.bindPaymentInvoice({
        paymentId: issued.payment.id,
        invoice: { ...issued.invoice, orderId: randomUUID() },
        boundAt: world.clock.now(),
        nextReconciliationAt: new Date(world.clock.now().getTime() + 60_000),
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_PROVIDER_BINDING_MISMATCH" });
    expect(
      (await world.persistence.getPaymentByPublicId(issued.payment.publicPaymentId)).status,
    ).toBe("CREATED");
  });

  it("NP-B5 keeps retired PLISIO and BTCPAY_SERVER rows readable, never bound, never polled", async () => {
    const issued = await world.freshPayment({ bind: false });
    const retired = await Promise.all(
      (["PLISIO", "BTCPAY_SERVER"] as const).map(async (provider) => {
        const paymentId = randomUUID();
        const publicPaymentId = randomUUID();
        // Retired rows keep their historical network and are open (awaiting) in the past.
        const obligation = await world.freshPayment({ bind: false });
        await world.database.client.query("DELETE FROM payments WHERE id=$1", [
          obligation.payment.id,
        ]);
        await world.database.client.query(
          `INSERT INTO payments
             (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,network,
              status,provider,provider_reference,provider_status,provider_metadata,next_reconciliation_at,created_at,updated_at,version)
           VALUES ($1,$2,$3,$4,'SUBSCRIPTION_PURCHASE',(SELECT initial_checkout_id FROM weekly_subscriptions WHERE id=$7),$5,
                   'CRYPTO',$8,'AWAITING_PAYMENT',$6,$9,'new','{}'::jsonb,$10,$10,$10,0)`,
          [
            paymentId,
            publicPaymentId,
            randomUUID(),
            obligation.userId,
            obligation.obligationId,
            provider,
            obligation.subscriptionId,
            provider === "PLISIO" ? "PLISIO_HOSTED" : "BITCOIN_MAINNET",
            `retired-${provider}-${paymentId}`,
            new Date(world.clock.now().getTime() - 60_000),
          ],
        );
        return { provider, paymentId, publicPaymentId };
      }),
    );
    for (const row of retired) {
      await expect(
        world.persistence.getPaymentByPublicId(row.publicPaymentId),
      ).resolves.toMatchObject({
        provider: row.provider,
        status: "AWAITING_PAYMENT",
      });
      await expect(
        world.persistence.bindPaymentInvoice({
          paymentId: row.paymentId,
          invoice: issued.invoice,
          boundAt: world.clock.now(),
          nextReconciliationAt: new Date(world.clock.now().getTime() + 60_000),
        }),
      ).rejects.toMatchObject({ code: "PAYMENT_PROVIDER_INVALID" });
    }
    // The scheduled sweep claims only the active provider, so a retired row is never polled.
    const counts = await world.rig.reconciliation.executeBatch();
    expect(counts.failed).toBe(0);
    const untouched = await world.database.client.query<{ n: number } & Record<string, unknown>>(
      `SELECT COUNT(*)::int AS n FROM payments
        WHERE id = ANY($1::uuid[]) AND reconciliation_claim_id IS NULL AND status='AWAITING_PAYMENT'`,
      [retired.map((row) => row.paymentId)],
    );
    expect(untouched.rows[0]?.n).toBe(retired.length);
    const attempts = await world.database.client.query<{ n: number } & Record<string, unknown>>(
      "SELECT COUNT(*)::int AS n FROM payment_reconciliation_attempts WHERE payment_id = ANY($1::uuid[])",
      [retired.map((row) => row.paymentId)],
    );
    expect(attempts.rows[0]?.n).toBe(0);
  });
});
