/* eslint-disable @typescript-eslint/unbound-method -- vi.fn stubs are asserted by reference */
/**
 * Billing router (design 4.5, Phase 9 cutover): the router delegates every legacy obligation to its
 * legacy port (live wiring: `LegacyBillingRetirement`, which refuses new issuance) and routes a
 * rolling obligation to the rolling service. With no rolling service (isolated hosts only) it fails
 * closed on a rolling obligation BEFORE any write.
 */
import type { DatabaseClient, DatabaseTransaction } from "@propfirm/database";
import type { PaymentInvoice } from "@propfirm/providers";
import { describe, expect, it, vi } from "vitest";
import type { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import type { PreparedChallengeCreationContext } from "../challenges/application/index.js";
import { paymentSettlementTransactionForDatabaseTransaction } from "../commerce/infrastructure/payment-settlement-transaction.js";
import { RollingBillingError, type BillingPort } from "./billing-port.js";
import { BillingRouter } from "./billing-router.js";
import { LegacyBillingRetirement, type LegacyBillingPort } from "./legacy-billing-retirement.js";

const AT = new Date("2026-11-03T12:00:00.000Z");
const invoice = { id: "inv-1", status: "completed" } as unknown as PaymentInvoice;
const fulfillment = {} as FulfillPaidChallengeOrderUseCase;
const prepared = {} as PreparedChallengeCreationContext;

function recorder(rolling: boolean | null) {
  const statements: string[] = [];
  const tx = {
    query: vi.fn((sql: string) => {
      statements.push(sql);
      return Promise.resolve({ rows: rolling === null ? [] : [{ rolling }], rowCount: 1 });
    }),
  } as unknown as DatabaseTransaction;
  return { tx, statements };
}

function port(label: string): BillingPort & Record<string, ReturnType<typeof vi.fn>> {
  return {
    lockPaymentAuthority: vi.fn(() => Promise.resolve()),
    bindInvoice: vi.fn(() => Promise.resolve()),
    fulfillInTransaction: vi.fn(() => Promise.resolve(true)),
    observeCorrection: vi.fn(() => Promise.resolve(false)),
    reservePayment: vi.fn(() =>
      Promise.resolve({ id: label, public_payment_id: label, created: true }),
    ),
    now: vi.fn(() => AT),
    assertInvoiceCreatable: vi.fn(),
    isRollingObligation: vi.fn(() => Promise.resolve(false)),
  };
}

const asLegacy = (p: unknown) => p as LegacyBillingPort;
const reservation = { userId: "u", obligationId: "o", idempotencyKey: "k" };

describe("BillingRouter", () => {
  it("delegates every call of a legacy obligation to the legacy service", async () => {
    const legacy = port("legacy");
    const router = new BillingRouter(asLegacy(legacy), null);
    const { tx, statements } = recorder(false);
    const capability = paymentSettlementTransactionForDatabaseTransaction(tx);

    await router.lockPaymentAuthority(tx, "p");
    await router.bindInvoice(tx, "p", invoice, AT);
    await expect(
      router.fulfillInTransaction(capability, "p", invoice, AT, fulfillment, prepared, AT),
    ).resolves.toBe(true);
    await expect(router.observeCorrection(tx, "p", invoice, AT)).resolves.toBe(false);
    await expect(router.isRollingPayment(tx, "p")).resolves.toBe(false);
    await expect(router.reservePayment(reservation)).resolves.toMatchObject({ id: "legacy" });

    expect(legacy["lockPaymentAuthority"]).toHaveBeenCalledWith(tx, "p");
    expect(legacy["bindInvoice"]).toHaveBeenCalledWith(tx, "p", invoice, AT);
    expect(legacy["fulfillInTransaction"]).toHaveBeenCalledWith(
      capability,
      "p",
      invoice,
      AT,
      fulfillment,
      prepared,
      AT,
    );
    expect(legacy["observeCorrection"]).toHaveBeenCalledWith(tx, "p", invoice, AT);
    expect(legacy["reservePayment"]).toHaveBeenCalledWith(reservation);
    // The only statement the router adds is the one-row kind read.
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.every((sql) => /^\s*SELECT\b/.test(sql))).toBe(true);
    expect(statements.every((sql) => sql.includes("purchased_weeks IS NOT NULL"))).toBe(true);
  });

  it("treats a payment that has no billing obligation as legacy (the legacy no-op path)", async () => {
    const legacy = port("legacy");
    const router = new BillingRouter(asLegacy(legacy), null);
    const { tx } = recorder(null);
    await router.lockPaymentAuthority(tx, "unrelated");
    expect(legacy["lockPaymentAuthority"]).toHaveBeenCalledTimes(1);
  });

  it("fails closed on a rolling obligation with no rolling service, with zero writes", async () => {
    const legacy = port("legacy");
    const router = new BillingRouter(asLegacy(legacy), null);
    const { tx, statements } = recorder(true);
    const capability = paymentSettlementTransactionForDatabaseTransaction(tx);
    legacy["isRollingObligation"]!.mockResolvedValue(true);

    const calls = [
      () => router.lockPaymentAuthority(tx, "p"),
      () => router.bindInvoice(tx, "p", invoice, AT),
      () => router.fulfillInTransaction(capability, "p", invoice, AT, fulfillment, prepared, AT),
      () => router.observeCorrection(tx, "p", invoice, AT),
      () => router.reservePayment(reservation),
    ];
    for (const call of calls)
      await expect(call()).rejects.toMatchObject({
        code: "ROLLING_BILLING_NOT_ENABLED",
        message: "ROLLING_BILLING_NOT_ENABLED",
      });
    for (const name of [
      "lockPaymentAuthority",
      "bindInvoice",
      "fulfillInTransaction",
      "observeCorrection",
      "reservePayment",
    ])
      expect(legacy[name]).not.toHaveBeenCalled();
    // Every statement the router itself issued is a read: no write exists before the refusal.
    expect(statements.every((sql) => /^\s*SELECT\b/.test(sql))).toBe(true);
    await expect(router.isRollingPayment(tx, "p")).resolves.toBe(true);
  });

  it("routes a rolling obligation to the rolling service when one is wired", async () => {
    const legacy = port("legacy");
    const rolling = port("rolling");
    const router = new BillingRouter(asLegacy(legacy), rolling);
    const { tx } = recorder(true);
    legacy["isRollingObligation"]!.mockResolvedValue(true);
    await router.lockPaymentAuthority(tx, "p");
    await router.bindInvoice(tx, "p", invoice, AT);
    await expect(router.reservePayment(reservation)).resolves.toMatchObject({ id: "rolling" });
    expect(rolling["lockPaymentAuthority"]).toHaveBeenCalledTimes(1);
    expect(rolling["bindInvoice"]).toHaveBeenCalledTimes(1);
    expect(legacy["lockPaymentAuthority"]).not.toHaveBeenCalled();
    expect(legacy["reservePayment"]).not.toHaveBeenCalled();
  });

  it("applies the legacy Monday window only to a legacy payment; the clock is shared", () => {
    const legacy = port("legacy");
    const router = new BillingRouter(asLegacy(legacy), null);
    router.assertInvoiceCreatable();
    router.assertInvoiceCreatable({ rolling: false });
    router.assertInvoiceCreatable({ rolling: true });
    expect(legacy["assertInvoiceCreatable"]).toHaveBeenCalledTimes(2);
    expect(router.now()).toBe(AT);
  });

  it("with the retirement port a legacy obligation cannot be issued, reserved or invoiced; only reads happen", async () => {
    const statements: string[] = [];
    const database = {
      query: vi.fn((sql: string) => {
        statements.push(sql);
        return Promise.resolve({ rows: [{ rolling: false }], rowCount: 1 });
      }),
    } as unknown as DatabaseClient;
    const rolling = port("rolling");
    const router = new BillingRouter(
      new LegacyBillingRetirement(database, { now: () => AT }),
      rolling,
    );

    await expect(router.reservePayment(reservation)).rejects.toMatchObject({
      code: "LEGACY_BILLING_RETIRED",
      message: "LEGACY_BILLING_RETIRED",
    });
    expect(() => router.assertInvoiceCreatable()).toThrow("LEGACY_BILLING_RETIRED");
    expect(() => router.assertInvoiceCreatable({ rolling: false })).toThrow(
      "LEGACY_BILLING_RETIRED",
    );
    // A rolling payment never meets the legacy gate.
    expect(() => router.assertInvoiceCreatable({ rolling: true })).not.toThrow();
    expect(router.now()).toBe(AT);
    expect(rolling["reservePayment"]).not.toHaveBeenCalled();
    expect(statements.length).toBe(1);
    expect(statements.every((sql) => /^\s*SELECT\b/.test(sql))).toBe(true);
  });

  it("the refusal is a RollingBillingError with a stable code", () => {
    const error = new RollingBillingError("ROLLING_BILLING_NOT_ENABLED");
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("ROLLING_BILLING_NOT_ENABLED");
  });
});
