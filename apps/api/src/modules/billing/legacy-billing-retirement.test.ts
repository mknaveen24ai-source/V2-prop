/**
 * Legacy billing retirement port (design R8) at unit level: the refusals and the replay paths touch
 * nothing but reads. The held-receipt write path is proved on a real schema in
 * `legacy-billing-retirement.integration.test.ts`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DatabaseClient, DatabaseTransaction } from "@propfirm/database";
import type { PaymentInvoice } from "@propfirm/providers";
import { describe, expect, it, vi } from "vitest";
import type { PreparedChallengeCreationContext } from "../challenges/application/index.js";
import type { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { paymentSettlementTransactionForDatabaseTransaction } from "../commerce/infrastructure/payment-settlement-transaction.js";
import {
  LEGACY_BILLING_RETIRED,
  LegacyBillingRetiredError,
  LegacyBillingRetirement,
  type LegacyBillingPort,
} from "./legacy-billing-retirement.js";

const AT = new Date("2026-11-09T12:00:00.000Z");
const fulfillment = {} as FulfillPaidChallengeOrderUseCase;
const prepared = {} as PreparedChallengeCreationContext;

function invoiceWith(status: string, amount: string | null = "9.00000000"): PaymentInvoice {
  return { id: "inv-1", status, amount } as unknown as PaymentInvoice;
}

function transaction(rows: readonly Record<string, unknown>[][]) {
  const statements: string[] = [];
  let call = 0;
  const query = vi.fn((sql: string) => {
    statements.push(sql);
    const result = rows[call] ?? [];
    call += 1;
    return Promise.resolve({ rows: result, rowCount: result.length });
  });
  return { tx: { query } as unknown as DatabaseTransaction, statements };
}

const retirement = (): LegacyBillingPort =>
  new LegacyBillingRetirement({ query: vi.fn() } as unknown as DatabaseClient, { now: () => AT });
const onlyReads = (statements: readonly string[]) =>
  statements.every((sql) => /^\s*SELECT\b/.test(sql));

describe("LegacyBillingRetirement", () => {
  it("refuses a new reservation and a new invoice window with the stable public code", async () => {
    const port = retirement();
    await expect(
      port.reservePayment({ userId: "u", obligationId: "o", idempotencyKey: "k" }),
    ).rejects.toMatchObject({ code: LEGACY_BILLING_RETIRED, message: LEGACY_BILLING_RETIRED });
    expect(() => port.assertInvoiceCreatable()).toThrow(LegacyBillingRetiredError);
    expect(port.now()).toBe(AT);
  });

  it("refuses to bind a new legacy invoice with zero writes", async () => {
    const { tx, statements } = transaction([[{ invoice_valid_until: null }]]);
    await expect(
      retirement().bindInvoice(tx, "payment", invoiceWith("new"), AT),
    ).rejects.toMatchObject({ code: LEGACY_BILLING_RETIRED });
    expect(statements).toHaveLength(1);
    expect(onlyReads(statements)).toBe(true);
  });

  it("tolerates an already-bound invoice, a completed invoice and an unknown payment without a write", async () => {
    const port = retirement();
    for (const [rows, invoice] of [
      [[{ invoice_valid_until: AT }], invoiceWith("new")],
      [[{ invoice_valid_until: null }], invoiceWith(" Completed ")],
      [[], invoiceWith("new")],
    ] as const) {
      const { tx, statements } = transaction([[...rows]]);
      await expect(port.bindInvoice(tx, "payment", invoice, AT)).resolves.toBeUndefined();
      expect(onlyReads(statements)).toBe(true);
    }
  });

  it("answers a callback of an obligation that is already SETTLED or held in REVIEW as a replay, with no write", async () => {
    for (const state of ["SETTLED", "REVIEW"]) {
      const { tx, statements } = transaction([
        [
          {
            id: "o",
            subscription_id: "s",
            user_id: "u",
            state,
            amount: "9.00000000",
            invoice_issued_at: AT,
          },
        ],
      ]);
      await expect(
        retirement().fulfillInTransaction(
          paymentSettlementTransactionForDatabaseTransaction(tx),
          "payment",
          invoiceWith("completed"),
          AT,
          fulfillment,
          prepared,
        ),
      ).resolves.toBe(true);
      expect(statements).toHaveLength(1);
      expect(onlyReads(statements)).toBe(true);
    }
  });

  it("does not claim a payment that has no legacy obligation", async () => {
    const { tx, statements } = transaction([[]]);
    await expect(
      retirement().fulfillInTransaction(
        paymentSettlementTransactionForDatabaseTransaction(tx),
        "payment",
        invoiceWith("completed"),
        AT,
        fulfillment,
        prepared,
      ),
    ).resolves.toBe(false);
    expect(onlyReads(statements)).toBe(true);
  });

  it("never accepts a provider amount that differs from the immutable quote, before any write", async () => {
    const { tx, statements } = transaction([
      [
        {
          id: "o",
          subscription_id: "s",
          user_id: "u",
          state: "DUE",
          amount: "9.00000000",
          invoice_issued_at: AT,
        },
      ],
    ]);
    await expect(
      retirement().fulfillInTransaction(
        paymentSettlementTransactionForDatabaseTransaction(tx),
        "payment",
        invoiceWith("completed", "9.00000001"),
        AT,
        fulfillment,
        prepared,
      ),
    ).rejects.toThrow("BILLING_OBLIGATION_SETTLEMENT_INVALID");
    expect(onlyReads(statements)).toBe(true);
  });

  it("ignores a non-correction provider status without reading further", async () => {
    const { tx, statements } = transaction([]);
    await expect(
      retirement().observeCorrection(tx, "payment", invoiceWith("completed"), AT),
    ).resolves.toBe(false);
    expect(statements).toHaveLength(0);
  });

  it("does not import or call a legacy writer (the legacy service is deleted)", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./legacy-billing-retirement.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(/from\s+["'][^"']*weekly-billing-service/);
    expect(source).not.toMatch(/\bWeeklyBillingService\b(?!\.)\s*\(/);
    for (const forbidden of ["billing_periods", "paid_through", "affiliate_commission"])
      expect(source.replace(/\/\*[\s\S]*?\*\//g, "")).not.toContain(forbidden);
  });
});
