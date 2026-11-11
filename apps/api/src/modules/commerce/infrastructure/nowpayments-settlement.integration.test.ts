import { PaymentProviderError } from "@propfirm/providers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PaymentSettlementTransaction } from "../application/payment-settlement-transaction.js";
import type { FulfillPaidChallengeOrderUseCase } from "../application/fulfill-paid-challenge-order.js";
import { NowPaymentsTestRig, testEvidence } from "../testing/nowpayments-test-rig.js";
import {
  openPaymentTestWorld,
  type BoundTestPayment,
  type PaymentTestWorld,
} from "../testing/payment-test-database.js";

/**
 * NOWPayments settlement against PostgreSQL (NP-A5, A7, A8, A9, A10): authenticated provider
 * evidence is applied through the locked settlement transaction, and a review decision, a rollback
 * or an outage never grants access, coverage or commission.
 */
describe("NOWPayments settlement against PostgreSQL", () => {
  let world: PaymentTestWorld;

  beforeAll(async () => {
    world = await openPaymentTestWorld();
  }, 60_000);

  afterAll(async () => {
    if (world !== undefined) await world.close();
  }, 30_000);

  const query = <T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
    world.database.client.query<T>(sql, [...params]);

  async function paymentRow(fixture: BoundTestPayment) {
    return (
      await query<{
        status: string;
        manual_review_reason: string | null;
        consecutive: number;
        successes: string;
        next_at: Date | null;
        settlement: string | null;
      }>(
        `SELECT p.status, p.manual_review_reason,
                p.reconciliation_consecutive_failures AS consecutive,
                p.reconciliation_success_count AS successes,
                p.next_reconciliation_at AS next_at,
                (SELECT o.state FROM billing_obligations o WHERE o.id=p.billing_obligation_id) AS settlement
           FROM payments p WHERE p.id=$1`,
        [fixture.payment.id],
      )
    ).rows[0]!;
  }

  async function grants(fixture: BoundTestPayment) {
    const periods = (
      await query<{ n: number }>(
        "SELECT COUNT(*)::int AS n FROM billing_periods WHERE subscription_id=$1",
        [fixture.subscriptionId],
      )
    ).rows[0]!.n;
    const ledger = (
      await query<{ n: number }>(
        "SELECT COUNT(*)::int AS n FROM ledger_transactions WHERE source_id=$1",
        [fixture.payment.id],
      )
    ).rows[0]!.n;
    const challenges = (
      await query<{ n: number }>("SELECT COUNT(*)::int AS n FROM challenges WHERE user_id=$1", [
        fixture.userId,
      ])
    ).rows[0]!.n;
    return { periods, ledger, challenges };
  }

  /** Only this payment stays due, so batch counts are about it alone (the database is shared). */
  const isolate = (fixture: BoundTestPayment) =>
    query("UPDATE payments SET next_reconciliation_at=NULL WHERE id<>$1", [fixture.payment.id]);

  const NO_GRANT = { periods: 0, ledger: 0, challenges: 0 };

  const apply = (
    fixture: BoundTestPayment,
    status: string,
    evidence: Parameters<NowPaymentsTestRig["apply"]>[0]["evidence"] = {},
  ) =>
    world.rig.apply({
      invoice: { ...fixture.invoice, status },
      trigger: "SCHEDULED",
      evidence,
    });

  it("NP-A5 grants nothing for pending provider states and keeps polling", async () => {
    const fixture = await world.freshPayment();
    for (const status of ["new", "pending"]) {
      const applied = await apply(fixture, status);
      expect(applied).toMatchObject({ decision: "PENDING", shouldFulfill: false });
    }
    expect(await grants(fixture)).toEqual(NO_GRANT);
    const row = await paymentRow(fixture);
    expect(row).toMatchObject({ status: "DETECTED", settlement: "DUE" });
    expect(row.next_at).not.toBeNull();
  });

  it("NP-A5 holds a finished payment whose received amount does not prove the full amount [P-03]", async () => {
    const fixture = await world.freshPayment();
    // P-03: the fixture payment is a weekly billing-obligation payment, so this is the obligation path.
    expect(
      (
        await query<{ billing_obligation_id: string | null }>(
          "SELECT billing_obligation_id FROM payments WHERE id=$1",
          [fixture.payment.id],
        )
      ).rows[0]?.billing_obligation_id,
    ).toBe(fixture.obligationId);
    // The provider says finished but the customer paid less than the required quantity.
    const applied = await apply(fixture, "completed", {
      payAmount: "0.001000000000000000",
      actuallyPaid: "0.000900000000000000",
    });
    expect(applied).toMatchObject({
      decision: "REVIEW",
      reason: "FULL_AMOUNT_UNPROVEN",
      shouldFulfill: false,
    });
    expect(await grants(fixture)).toEqual(NO_GRANT);
    expect(await paymentRow(fixture)).toMatchObject({
      status: "MISMATCH_REVIEW",
      manual_review_reason: "FULL_AMOUNT_UNPROVEN",
      settlement: "DUE",
    });
  });

  it("NP-A5 holds partially paid, unapproved coin and wrong-invoice evidence for review [P-03]", async () => {
    const partial = await world.freshPayment();
    expect(await apply(partial, "mismatch", { actuallyPaid: "0.0004" })).toMatchObject({
      decision: "REVIEW",
      reason: "UNDERPAID",
    });
    const coin = await world.freshPayment();
    expect(await apply(coin, "completed", { payCurrency: "eth", network: "eth" })).toMatchObject({
      decision: "REVIEW",
      reason: "ASSET_NOT_APPROVED",
    });
    const wrongInvoice = await world.freshPayment();
    expect(
      await apply(wrongInvoice, "completed", { providerInvoiceId: "someone-elses-invoice" }),
    ).toMatchObject({ decision: "REVIEW", reason: "WRONG_INVOICE" });
    for (const fixture of [partial, coin, wrongInvoice]) {
      expect(await grants(fixture)).toEqual(NO_GRANT);
      expect((await paymentRow(fixture)).status).toBe("MISMATCH_REVIEW");
    }
  });

  it("NP-A5 never sums payments: a second provider payment under the invoice holds the first", async () => {
    const fixture = await world.freshPayment();
    // A child or second payment exists under the same hosted invoice.
    world.provider.putPaymentEvidence(
      testEvidence({
        providerPaymentId: `child-${fixture.invoice.id}`,
        providerInvoiceId: fixture.invoice.id,
        parentPaymentId: `pay-${fixture.invoice.id}`,
        orderId: fixture.payment.publicPaymentId,
        status: "partially_paid",
        actuallyPaid: "0.0002",
      }),
    );
    const applied = await apply(fixture, "completed");
    expect(applied).toMatchObject({ decision: "REVIEW", reason: "MULTI_PAYMENT" });
    expect(await grants(fixture)).toEqual(NO_GRANT);
  });

  it("NP-A5 keeps the first observed required quantity immutable", async () => {
    const fixture = await world.freshPayment();
    await apply(fixture, "new", { payAmount: "0.001000000000000000" });
    // The provider later quotes more; payment of only the original quantity must not settle.
    const applied = await apply(fixture, "completed", {
      payAmount: "0.002000000000000000",
      actuallyPaid: "0.001000000000000000",
    });
    expect(applied).toMatchObject({ decision: "REVIEW", reason: "FULL_AMOUNT_UNPROVEN" });
    const stored = await query<{ first: string; latest: string }>(
      `SELECT required_crypto_amount_first_seen::text AS first, required_crypto_amount_latest::text AS latest
         FROM payment_provider_invoices WHERE payment_id=$1`,
      [fixture.payment.id],
    );
    expect(stored.rows[0]).toEqual({
      first: "0.001000000000000000",
      latest: "0.002000000000000000",
    });
  });

  it("NP-A8 settles a full finished payment once, under replays, IPN and polling together", async () => {
    const fixture = await world.freshPayment();
    world.clock.advanceSeconds(61);
    const finished = { ...fixture.invoice, status: "completed" };
    await Promise.all([
      world.rig.apply({ invoice: finished, trigger: "SCHEDULED" }),
      world.rig.apply({ invoice: finished, trigger: "SCHEDULED" }),
      world.rig.deliver(finished),
      world.rig.reconciliation.executeBatch(),
    ]);
    await world.rig.deliver(finished);
    expect(await grants(fixture)).toMatchObject({ periods: 1, challenges: 1 });
    expect((await grants(fixture)).ledger).toBeGreaterThan(0);
    const settled = await query<{ settlement_identifier: string }>(
      "SELECT settlement_identifier FROM billing_obligations WHERE id=$1",
      [fixture.obligationId],
    );
    // The identifier carries the provider that took the money (old PLISIO: rows stay untouched).
    expect(settled.rows[0]?.settlement_identifier).toBe(`MOCK:${fixture.invoice.id}`);
    expect(await paymentRow(fixture)).toMatchObject({ status: "CONFIRMED", settlement: "SETTLED" });
  });

  describe("NP-FIX H1 the binder gate uses the earliest authenticated funds observation", () => {
    const FUNDED = { actuallyPaid: "0.001000000000000000" };
    const obligationState = async (fixture: BoundTestPayment) =>
      (
        await query<{ state: string; review_reason: string | null }>(
          "SELECT state, review_reason FROM billing_obligations WHERE id=$1",
          [fixture.obligationId],
        )
      ).rows[0]!;

    it("settles when funds were authenticated before the deadline and finished is retrieved after it", async () => {
      const fixture = await world.freshPayment();
      expect(await apply(fixture, "pending", FUNDED)).toMatchObject({ decision: "PENDING" });
      const detected = await query<{ detected_at: Date | null }>(
        "SELECT detected_at FROM payments WHERE id=$1",
        [fixture.payment.id],
      );
      expect(detected.rows[0]?.detected_at).not.toBeNull();
      world.clock.advanceSeconds(70 * 60); // far beyond the 60 minute checkout deadline
      expect(await apply(fixture, "completed", FUNDED)).toMatchObject({
        decision: "CONFIRMED",
        shouldFulfill: true,
      });
      expect(await obligationState(fixture)).toMatchObject({ state: "SETTLED" });
      expect(await grants(fixture)).toMatchObject({ periods: 1, challenges: 1 });
      // A replay of the same finished evidence changes nothing.
      const before = await grants(fixture);
      await apply(fixture, "completed", FUNDED);
      expect(await grants(fixture)).toEqual(before);
      expect(await obligationState(fixture)).toMatchObject({ state: "SETTLED" });
    });

    it("holds when the first authenticated funds observation is already after the deadline", async () => {
      const fixture = await world.freshPayment();
      world.clock.advanceSeconds(70 * 60);
      await apply(fixture, "pending", FUNDED);
      await apply(fixture, "completed", FUNDED);
      expect(await obligationState(fixture)).toMatchObject({
        state: "REVIEW",
        review_reason: "INVOICE_VALIDITY_UNPROVEN",
      });
      expect(await grants(fixture)).toMatchObject({ periods: 0, challenges: 0 });
    });

    it("uses the retrieval time when no authenticated detection preceded a late finished", async () => {
      const fixture = await world.freshPayment();
      world.clock.advanceSeconds(70 * 60);
      await apply(fixture, "completed", FUNDED);
      expect(await obligationState(fixture)).toMatchObject({
        state: "REVIEW",
        review_reason: "INVOICE_VALIDITY_UNPROVEN",
      });
      expect(await grants(fixture)).toMatchObject({ periods: 0, challenges: 0 });
    });

    it("never counts a zero-fund observation as detection", async () => {
      const fixture = await world.freshPayment();
      await apply(fixture, "pending", { actuallyPaid: "0" });
      const detected = await query<{ detected_at: Date | null }>(
        "SELECT detected_at FROM payments WHERE id=$1",
        [fixture.payment.id],
      );
      expect(detected.rows[0]?.detected_at).toBeNull();
      world.clock.advanceSeconds(70 * 60);
      await apply(fixture, "completed", FUNDED);
      expect(await obligationState(fixture)).toMatchObject({
        state: "REVIEW",
        review_reason: "INVOICE_VALIDITY_UNPROVEN",
      });
    });
  });

  describe("NP-FIX M3 zero-fund observations never enter sticky review", () => {
    it("keeps a first waiting payment pending when the status payload carries no invoice id", async () => {
      const fixture = await world.freshPayment();
      const applied = await apply(fixture, "new", { providerInvoiceId: null });
      expect(applied).toMatchObject({
        decision: "PENDING",
        reason: "INVOICE_BINDING_UNPROVEN",
        shouldFulfill: false,
      });
      const row = await paymentRow(fixture);
      expect(row).toMatchObject({ status: "AWAITING_PAYMENT", manual_review_reason: null });
      expect(row.next_at).not.toBeNull();
      expect(await grants(fixture)).toEqual(NO_GRANT);
      // With funds the same unproven binding is a review (fail closed).
      const funded = await apply(fixture, "pending", {
        providerInvoiceId: null,
        actuallyPaid: "0.001000000000000000",
      });
      expect(funded).toMatchObject({ decision: "REVIEW", reason: "INVOICE_BINDING_UNPROVEN" });
      expect((await paymentRow(fixture)).status).toBe("MISMATCH_REVIEW");
    });
  });

  it("NP-A7 rolls the whole settlement back when a later step fails, then settles on retry", async () => {
    const fixture = await world.freshPayment();
    // The fulfillment runs inside the settlement transaction; fail it AFTER the real grant step.
    let failures = 1;
    const failing = {
      prepareTransactionBoundExecution: () => world.fulfillment.prepareTransactionBoundExecution(),
      executeInTransaction: async (
        transaction: PaymentSettlementTransaction,
        checkoutId: string,
        paymentId: string,
        prepared: Awaited<
          ReturnType<FulfillPaidChallengeOrderUseCase["prepareTransactionBoundExecution"]>
        >,
      ) => {
        const result = await world.fulfillment.executeInTransaction(
          transaction,
          checkoutId,
          paymentId,
          prepared,
        );
        if (failures-- > 0) throw new Error("INJECTED_FAILURE_AFTER_GRANT");
        return result;
      },
    } as unknown as FulfillPaidChallengeOrderUseCase;
    const rig = new NowPaymentsTestRig({
      persistence: world.persistence,
      provider: world.provider,
      fulfillment: failing,
      clock: world.clock,
      billing: world.billing,
    });
    const finished = { ...fixture.invoice, status: "completed" };
    await expect(rig.apply({ invoice: finished, trigger: "SCHEDULED" })).rejects.toThrow(
      "INJECTED_FAILURE_AFTER_GRANT",
    );
    // Evidence, status, grant, receipt: nothing survived the rollback.
    expect(await grants(fixture)).toEqual(NO_GRANT);
    expect(await paymentRow(fixture)).toMatchObject({
      status: "AWAITING_PAYMENT",
      settlement: "DUE",
    });
    expect(
      (
        await query<{ n: number }>(
          "SELECT COUNT(*)::int AS n FROM payment_provider_invoices WHERE payment_id=$1",
          [fixture.payment.id],
        )
      ).rows[0]?.n,
    ).toBe(0);
    await rig.apply({ invoice: finished, trigger: "SCHEDULED" });
    expect(await grants(fixture)).toMatchObject({ periods: 1, challenges: 1 });
    expect(await paymentRow(fixture)).toMatchObject({ status: "CONFIRMED", settlement: "SETTLED" });
  });

  it("NP-A9 keeps polling a pending payment after more than twelve successful observations", async () => {
    const fixture = await world.freshPayment();
    await isolate(fixture);
    world.provider.putPaymentEvidence(
      world.rig.evidenceForInvoice({ ...fixture.invoice, status: "new" }),
    );
    for (let poll = 1; poll <= 14; poll += 1) {
      world.clock.advanceSeconds(61);
      const counts = await world.rig.reconciliation.executeBatch();
      expect(counts).toMatchObject({ claimed: 1, succeeded: 1, failed: 0 });
    }
    expect(await paymentRow(fixture)).toMatchObject({
      status: "AWAITING_PAYMENT",
      successes: "14",
      consecutive: 0,
    });
  });

  it("NP-A10 counts only consecutive outage failures, escalates visibly, and an admin retry restores", async () => {
    const fixture = await world.freshPayment();
    await isolate(fixture);
    const evidence = world.rig.evidenceForInvoice({ ...fixture.invoice, status: "new" });
    world.provider.putPaymentEvidence(evidence);
    const outage = vi
      .spyOn(world.provider, "getPaymentEvidence")
      .mockRejectedValue(new PaymentProviderError("PAYMENT_PROVIDER_RETRYABLE", "outage", true));
    const tick = async () => {
      world.clock.advanceSeconds(4_000);
      return world.rig.reconciliation.executeBatch();
    };
    try {
      for (let failure = 1; failure <= 3; failure += 1) {
        expect(await tick()).toMatchObject({ failed: 1 });
        expect((await paymentRow(fixture)).consecutive).toBe(failure);
      }
      // A success in between resets the streak: failures are consecutive, never cumulative.
      outage.mockRestore();
      expect(await tick()).toMatchObject({ succeeded: 1, failed: 0 });
      expect(await paymentRow(fixture)).toMatchObject({
        consecutive: 0,
        status: "AWAITING_PAYMENT",
      });
      const again = vi
        .spyOn(world.provider, "getPaymentEvidence")
        .mockRejectedValue(new PaymentProviderError("PAYMENT_PROVIDER_RETRYABLE", "outage", true));
      for (let failure = 1; failure <= 10; failure += 1) await tick();
      again.mockRestore();
      const escalated = await paymentRow(fixture);
      expect(escalated).toMatchObject({
        status: "MANUAL_REVIEW",
        manual_review_reason: "RECONCILIATION_FAILURES_EXHAUSTED",
        consecutive: 10,
      });
      expect(escalated.next_at).toBeNull();
      // No more automatic polling once escalated.
      expect(await tick()).toMatchObject({ claimed: 0 });
      // Admin retry: the evidence is retrieved again and the payment returns to the live states.
      await world.rig.reconciliation.executeOne(fixture.payment.publicPaymentId);
      expect(await paymentRow(fixture)).toMatchObject({
        status: "AWAITING_PAYMENT",
        manual_review_reason: null,
        consecutive: 0,
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("NP-A10 records every failed and successful observation as an attempt row", async () => {
    const fixture = await world.freshPayment();
    await isolate(fixture);
    world.provider.putPaymentEvidence(
      world.rig.evidenceForInvoice({ ...fixture.invoice, status: "new" }),
    );
    world.clock.advanceSeconds(61);
    await world.rig.reconciliation.executeBatch();
    const attempts = await query<{ outcome: string; trigger: string }>(
      "SELECT outcome, trigger FROM payment_reconciliation_attempts WHERE payment_id=$1",
      [fixture.payment.id],
    );
    expect(attempts.rows).toEqual([{ outcome: "SUCCEEDED", trigger: "SCHEDULED" }]);
  });
});
