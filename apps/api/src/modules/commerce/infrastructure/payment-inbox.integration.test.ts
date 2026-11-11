import { randomUUID } from "node:crypto";
import { PaymentProviderError } from "@propfirm/providers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ProcessPaymentInboxUseCase } from "../application/process-payment-inbox.js";
import { TEST_INBOX_CONFIG, testEvidence } from "../testing/nowpayments-test-rig.js";
import {
  openPaymentTestWorld,
  type BoundTestPayment,
  type PaymentTestWorld,
} from "../testing/payment-test-database.js";

/**
 * The durable provider inbox against PostgreSQL (NP-A3 replay and crash recovery, NP-A6 races).
 * The IPN is only a trigger: every row is re-proven through authenticated retrieval.
 */
describe("provider payment inbox against PostgreSQL", () => {
  let world: PaymentTestWorld;

  beforeAll(async () => {
    world = await openPaymentTestWorld();
  }, 60_000);

  afterAll(async () => {
    if (world !== undefined) await world.close();
  }, 30_000);

  const query = <T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
    world.database.client.query<T>(sql, [...params]);

  async function inboxRows(providerPaymentId: string) {
    return (
      await query<{
        id: string;
        state: string;
        claim_generation: string;
        consecutive_failures: number;
        last_error_code: string | null;
        completion: string | null;
        payment_id: string | null;
        due_at: Date;
      }>(
        `SELECT id,state,claim_generation::text,consecutive_failures,last_error_code,completion,payment_id,due_at
           FROM payment_provider_inbox WHERE provider_payment_id=$1 ORDER BY received_at`,
        [providerPaymentId],
      )
    ).rows;
  }

  /** Parks every other waiting row so batch counts are about the rows under test (shared database). */
  const onlyDue = (...providerPaymentIds: readonly string[]) =>
    query(
      `UPDATE payment_provider_inbox SET due_at='infinity'
        WHERE state IN ('PENDING','UNBOUND') AND NOT (provider_payment_id = ANY($1::text[]))`,
      [providerPaymentIds],
    );

  const waiting = (fixture: BoundTestPayment) =>
    world.rig.evidenceForInvoice({ ...fixture.invoice, status: "new" });
  const finished = (fixture: BoundTestPayment) =>
    world.rig.evidenceForInvoice({ ...fixture.invoice, status: "completed" });

  it("NP-A3 stores an authenticated IPN once and acknowledges identical and reserialized replays", async () => {
    const fixture = await world.freshPayment();
    const evidence = waiting(fixture);
    world.provider.putPaymentEvidence(evidence);
    const first = await world.rig.receive(evidence);
    expect(first.inserted).toBe(true);
    // Identical bytes.
    expect(await world.rig.receive(evidence)).toEqual({ id: first.id, inserted: false });
    // The same financial facts serialized differently (key order and whitespace).
    const request = world.rig.ipnRequest(evidence);
    const reordered = Buffer.from(
      JSON.stringify(
        Object.fromEntries(
          Object.entries(
            JSON.parse(request.body.toString("utf8")) as Record<string, unknown>,
          ).reverse(),
        ),
        null,
        1,
      ),
    );
    expect(reordered.equals(request.body)).toBe(false);
    const replay = await world.rig.receiveBody(reordered);
    expect(replay).toEqual({ id: first.id, inserted: false });
    // A different status is a new financial event.
    const progressed = world.rig.evidenceForInvoice({ ...fixture.invoice, status: "pending" });
    expect((await world.rig.receive(progressed)).inserted).toBe(true);
    expect(await inboxRows(evidence.providerPaymentId)).toHaveLength(2);
  });

  it("NP-FIX M1 a signed IPN with unusable claims is stored as a trigger and still settles by retrieval [P-04]", async () => {
    const fixture = await world.freshPayment();
    const evidence = finished(fixture);
    world.provider.putPaymentEvidence(evidence);
    await onlyDue(evidence.providerPaymentId);
    // An authentic body whose amount token exceeds the supported precision cannot be normalized.
    const unusable = world.provider.callbackRequest({
      payment_id: evidence.providerPaymentId,
      payment_status: "finished",
      pay_amount: "0.0000000000000000001",
    });
    const received = await world.rig.receiver.execute({
      rawBody: unusable.body,
      signatureHeader: unusable.signature,
      sourceFingerprint: "test-source",
    });
    expect(received.inserted).toBe(true);
    const events = await query<{ event_type: string; metadata: Record<string, unknown> }>(
      "SELECT event_type, metadata FROM security_events WHERE event_type='NOWPAYMENTS_IPN_UNPARSEABLE' ORDER BY created_at DESC LIMIT 1",
    );
    expect(events.rows[0]?.metadata).toMatchObject({
      providerPaymentId: evidence.providerPaymentId,
      reason: "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
    });
    expect(
      (
        await query(
          "SELECT 1 FROM security_events WHERE event_type='NOWPAYMENTS_IPN_SIGNATURE_INVALID'",
        )
      ).rowCount,
    ).toBe(0);
    // Replays of the same bytes are acknowledged without a second row.
    expect(
      await world.rig.receiver.execute({
        rawBody: unusable.body,
        signatureHeader: unusable.signature,
        sourceFingerprint: "test-source",
      }),
    ).toEqual({ id: received.id, inserted: false });
    const counts = await world.rig.inbox.executeBatch();
    expect(counts).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    const [row] = await inboxRows(evidence.providerPaymentId);
    expect(row).toMatchObject({
      state: "COMPLETED",
      payment_id: fixture.payment.id,
      completion: "CONFIRMED:CONFIRMED",
    });
  });

  it("NP-A3 drains a received IPN through authenticated retrieval and completes it with the settlement", async () => {
    const fixture = await world.freshPayment();
    await onlyDue(`pay-${fixture.invoice.id}`);
    const counts = await world.rig.deliver({ ...fixture.invoice, status: "completed" });
    expect(counts).toMatchObject({ claimed: 1, completed: 1, failed: 0, unbound: 0 });
    const [row] = await inboxRows(`pay-${fixture.invoice.id}`);
    expect(row).toMatchObject({
      state: "COMPLETED",
      completion: "CONFIRMED:CONFIRMED",
      payment_id: fixture.payment.id,
      claim_generation: "1",
    });
    expect(
      (
        await query<{ status: string }>("SELECT status FROM payments WHERE id=$1", [
          fixture.payment.id,
        ])
      ).rows[0]?.status,
    ).toBe("CONFIRMED");
  });

  it("NP-A3 recovers a crashed processor: the row is reclaimed with a new generation and stale work is fenced out", async () => {
    const fixture = await world.freshPayment();
    const evidence = finished(fixture);
    world.provider.putPaymentEvidence(evidence);
    await world.rig.receive(evidence);
    // Processor 1 claims the row and then dies without settling it.
    const crashed = await world.persistence.claimInboxBatch({
      provider: "MOCK",
      claimId: randomUUID(),
      now: world.clock.now(),
      claimExpiredBefore: new Date(world.clock.now().getTime() - 60_000),
      batchSize: 50,
    });
    const stale = crashed.find((entry) => entry.providerPaymentId === evidence.providerPaymentId)!;
    expect(stale.claimGeneration).toBe(1);
    // While the claim is fresh nobody else may take it.
    await onlyDue(evidence.providerPaymentId);
    expect(await world.rig.inbox.executeBatch()).toMatchObject({ claimed: 0 });
    // The claim expires; processor 2 reclaims it with generation 2 and completes the settlement.
    world.clock.advanceSeconds(120);
    await onlyDue(evidence.providerPaymentId);
    expect(await world.rig.inbox.executeBatch()).toMatchObject({ claimed: 1, completed: 1 });
    expect((await inboxRows(evidence.providerPaymentId))[0]).toMatchObject({
      state: "COMPLETED",
      claim_generation: "2",
    });
    // Processor 1 wakes up: its settlement transaction and its disposition are both fenced out.
    await expect(
      world.rig.service.applyEvidence({
        payment: fixture.payment,
        evidence,
        trigger: "INBOX",
        listedSiblings: [],
        invoiceMembership: "MEMBER",
        retrievedAt: world.clock.now(),
        inbox: { id: stale.id, claimId: stale.claimId, claimGeneration: stale.claimGeneration },
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_INBOX_CLAIM_LOST" });
    expect(
      await world.persistence.settleInboxEntry(
        stale,
        { kind: "COMPLETED", completion: "STALE" },
        world.clock.now(),
      ),
    ).toBe(false);
    expect((await inboxRows(evidence.providerPaymentId))[0]?.completion).toBe(
      "CONFIRMED:CONFIRMED",
    );
    const periods = await query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM billing_periods WHERE subscription_id=$1",
      [fixture.subscriptionId],
    );
    expect(periods.rows[0]?.n).toBe(1);
  });

  it("NP-A6 two concurrent processors claim disjoint rows and every row is processed once", async () => {
    const fixtures = await Promise.all([1, 2, 3, 4].map(() => world.freshPayment()));
    for (const fixture of fixtures) {
      const evidence = waiting(fixture);
      world.provider.putPaymentEvidence(evidence);
      await world.rig.receive(evidence);
    }
    await onlyDue(...fixtures.map((fixture) => `pay-${fixture.invoice.id}`));
    const [one, two] = await Promise.all([
      world.rig.inbox.executeBatch(),
      world.rig.inbox.executeBatch(),
    ]);
    expect(one.claimed + two.claimed).toBe(4);
    expect(one.completed + two.completed).toBe(4);
    for (const fixture of fixtures) {
      const rows = await inboxRows(`pay-${fixture.invoice.id}`);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ state: "COMPLETED", claim_generation: "1" });
    }
  });

  it("NP-A6 a finished IPN racing a scheduled poll settles exactly once", async () => {
    const fixture = await world.freshPayment();
    await query("UPDATE payments SET next_reconciliation_at=NULL WHERE id<>$1", [
      fixture.payment.id,
    ]);
    const evidence = finished(fixture);
    world.provider.putPaymentEvidence(evidence);
    await world.rig.receive(evidence);
    await onlyDue(evidence.providerPaymentId);
    world.clock.advanceSeconds(61);
    await Promise.all([world.rig.inbox.executeBatch(), world.rig.reconciliation.executeBatch()]);
    const periods = await query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM billing_periods WHERE subscription_id=$1",
      [fixture.subscriptionId],
    );
    expect(periods.rows[0]?.n).toBe(1);
    expect(
      (
        await query<{ status: string }>("SELECT status FROM payments WHERE id=$1", [
          fixture.payment.id,
        ])
      ).rows[0]?.status,
    ).toBe("CONFIRMED");
  });

  it("NP-A3 keeps an authenticated event with no local intent UNBOUND and visible, binding by UUID order id only", async () => {
    const unknownOrder = testEvidence({
      providerPaymentId: `orphan-${randomUUID()}`,
      orderId: randomUUID(),
      status: "finished",
      actuallyPaid: "0.001000000000000000",
    });
    world.provider.putPaymentEvidence(unknownOrder);
    await world.rig.receive(unknownOrder);
    const notUuid = testEvidence({
      providerPaymentId: `orphan-${randomUUID()}`,
      orderId: "pay_synthetic_01",
      status: "finished",
    });
    world.provider.putPaymentEvidence(notUuid);
    await world.rig.receive(notUuid);
    await onlyDue(unknownOrder.providerPaymentId, notUuid.providerPaymentId);
    expect(await world.rig.inbox.executeBatch()).toMatchObject({ unbound: 2, completed: 0 });
    expect((await inboxRows(unknownOrder.providerPaymentId))[0]).toMatchObject({
      state: "UNBOUND",
      last_error_code: "PAYMENT_NOT_FOUND",
      payment_id: null,
    });
    expect((await inboxRows(notUuid.providerPaymentId))[0]).toMatchObject({
      state: "UNBOUND",
      last_error_code: "ORDER_ID_NOT_A_UUID",
    });
    // Neither was bound to a payment, so nothing was settled for either.
    expect(
      (
        await query<{ n: number }>(
          "SELECT COUNT(*)::int AS n FROM payment_provider_inbox WHERE payment_id IS NOT NULL AND provider_payment_id LIKE 'orphan-%'",
          [],
        )
      ).rows[0]?.n,
    ).toBe(0);
  });

  it("NP-A10 counts consecutive inbox failures with backoff and escalates to FAILED_REVIEW", async () => {
    const fixture = await world.freshPayment();
    const evidence = waiting(fixture);
    world.provider.putPaymentEvidence(evidence);
    await world.rig.receive(evidence);
    await onlyDue(evidence.providerPaymentId);
    const processor = new ProcessPaymentInboxUseCase(
      world.persistence,
      world.provider,
      world.rig.service,
      world.clock,
      { ...TEST_INBOX_CONFIG, maximumConsecutiveFailures: 3 },
    );
    const outage = vi
      .spyOn(world.provider, "getPaymentEvidence")
      .mockRejectedValue(new PaymentProviderError("PAYMENT_PROVIDER_RETRYABLE", "outage", true));
    try {
      expect(await processor.executeBatch()).toMatchObject({ failed: 1, escalated: 0 });
      expect((await inboxRows(evidence.providerPaymentId))[0]).toMatchObject({
        state: "PENDING",
        consecutive_failures: 1,
        last_error_code: "PAYMENT_PROVIDER_RETRYABLE",
      });
      // Not due again until the backoff has passed: no hammering during an outage.
      expect(await processor.executeBatch()).toMatchObject({ claimed: 0 });
      world.clock.advanceSeconds(4_000);
      expect(await processor.executeBatch()).toMatchObject({ failed: 1, escalated: 0 });
      world.clock.advanceSeconds(4_000);
      expect(await processor.executeBatch()).toMatchObject({ failed: 1, escalated: 1 });
      expect((await inboxRows(evidence.providerPaymentId))[0]).toMatchObject({
        state: "FAILED_REVIEW",
        consecutive_failures: 3,
      });
      world.clock.advanceSeconds(4_000);
      expect(await processor.executeBatch()).toMatchObject({ claimed: 0 });
    } finally {
      outage.mockRestore();
    }
  });

  it("treats a retrieved payment whose identity differs from the notification as a counted failure", async () => {
    const fixture = await world.freshPayment();
    // The IPN names this payment, but the authenticated retrieval returns a different payment id.
    const evidence = waiting(fixture);
    world.provider.putPaymentEvidence(evidence);
    await world.rig.receive(evidence);
    vi.spyOn(world.provider, "getPaymentEvidence").mockResolvedValue({
      ...evidence,
      providerPaymentId: "someone-else",
    });
    try {
      expect(await world.rig.inbox.executeBatch()).toMatchObject({ failed: 1 });
      expect((await inboxRows(evidence.providerPaymentId))[0]).toMatchObject({
        state: "PENDING",
        last_error_code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      });
    } finally {
      vi.restoreAllMocks();
    }
  });
});
