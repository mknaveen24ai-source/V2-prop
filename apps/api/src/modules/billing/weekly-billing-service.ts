import { CouponService } from "../coupons/coupon-service.js";
import { challengeCreationTransactionForDatabaseTransaction } from "../challenges/infrastructure/index.js";
import { randomUUID } from "node:crypto";
import {
  lockBillingSubscription,
  recordWorkerHeartbeat,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type SubscriptionAuthority,
  type QueryResultRow,
} from "@propfirm/database";
import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import { weeklyProduct } from "@propfirm/shared/challenge-products";
import { decimalFromString } from "@propfirm/shared/decimal";
import type { WeeklyBillingCalendar } from "@propfirm/shared/time";
import type { PaymentInvoice } from "@propfirm/providers";
import type { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import type { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import type { PreparedChallengeCreationContext } from "../challenges/application/index.js";
import type { PaymentSettlementTransaction } from "../commerce/application/payment-settlement-transaction.js";
import {
  databaseTransactionForPaymentSettlement,
  paymentSettlementTransactionForDatabaseTransaction,
} from "../commerce/infrastructure/payment-settlement-transaction.js";
import type { BillingPort, ReservePaymentInput } from "./billing-port.js";

interface Obligation extends QueryResultRow {
  id: string;
  subscription_id: string;
  idempotency_key: string;
  purpose: string;
  amount: string;
  base_amount: string | null;
  discount_amount: string;
  commission_basis: string;
  period_start: Date;
  period_end: Date;
  deadline: Date;
  state: string;
  affiliate_code_id: string | null;
  invoice_issued_at: Date | null;
  invoice_valid_until: Date | null;
  settled_at: Date | null;
  settlement_identifier: string | null;
}
interface Affiliate extends QueryResultRow {
  id: string;
  affiliate_id: string;
  user_id: string;
}

export const WEEKLY_AFFILIATE_RATES = {
  firstPurchase: "40.00000000",
  subsequent: "10.00000000",
} as const;

export class WeeklyBillingService implements BillingPort {
  constructor(
    private readonly database: DatabaseClient,
    readonly calendar: WeeklyBillingCalendar,
    private readonly orders: CreateChallengeOrderUseCase,
  ) {}

  /** `BillingPort`: pure delegation to the calendar clock (no behaviour change). */
  now(): Date {
    return this.calendar.now();
  }
  /** `BillingPort`: the legacy Monday payment window, exactly as before. */
  assertInvoiceCreatable(): void {
    this.calendar.assertPaymentWindow();
  }
  /** `BillingPort` router support: a rolling obligation is one with `purchased_weeks IS NOT NULL`. */
  async isRollingObligation(obligationId: string): Promise<boolean> {
    const row = (
      await this.database.query<{ rolling: boolean } & QueryResultRow>(
        "SELECT (purchased_weeks IS NOT NULL) AS rolling FROM billing_obligations WHERE id=$1",
        [obligationId],
      )
    ).rows[0];
    return row?.rolling === true;
  }

  private transaction<T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return withTransaction(this.database.pool, operation, { maximumAttempts: 3 });
  }

  private async ownedSubscription(
    tx: DatabaseTransaction,
    id: string,
    user: string,
    errorCode = "SUBSCRIPTION_NOT_FOUND",
  ) {
    const owner = (
      await tx.query<{ user_id: string } & QueryResultRow>(
        "SELECT user_id FROM weekly_subscriptions WHERE id=$1",
        [id],
      )
    ).rows[0];
    if (owner?.user_id !== user) throw new Error(errorCode);
    const s = await lockBillingSubscription(tx, id);
    if (s.user_id !== user) throw new Error("SUBSCRIPTION_NOT_FOUND");
    return s;
  }

  async purchase(input: {
    userId: string;
    productId: string;
    affiliateCode?: string;
    couponCode?: string;
    couponVersion?: string;
    idempotencyKey: string;
  }) {
    if (input.couponCode !== undefined) return this.couponPurchase(input);
    const now = this.calendar.now();
    this.calendar.assertPaymentWindow(now);
    const selected = await this.database.query<
      { id: string; account_size: string; base_price: string; model_code: string } & QueryResultRow
    >(
      `SELECT p.id,p.account_size,p.base_price,m.model_code FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.id=$1 AND p.status='ACTIVE' AND p.billing_kind='WEEKLY' AND m.status='ACTIVE' AND p.challenge_type='ONE_STEP'`,
      [input.productId],
    );
    const product = selected.rows[0];
    if (!product) throw new Error("WEEKLY_PRODUCT_NOT_SALEABLE");
    const price = weeklyProduct(product.account_size, product.model_code);
    if (price.weeklyFee !== product.base_price) throw new Error("WEEKLY_PRODUCT_PRICE_CONFLICT");
    const code =
      input.affiliateCode === undefined
        ? null
        : await this.validCode(this.database, input.affiliateCode, input.userId);
    const checkout = await this.orders.execute({
      userId: input.userId as UserId,
      challengeProductId: input.productId as ChallengeProductId,
      quantity: 1,
      idempotencyKey: input.idempotencyKey,
      ...(input.affiliateCode === undefined ? {} : { affiliateCode: input.affiliateCode }),
    });
    return this.transaction(async (tx) => {
      this.calendar.assertPaymentWindow();
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [input.userId]);
      const prior = await tx.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM weekly_subscriptions WHERE initial_checkout_id=$1",
        [checkout.checkoutId],
      );
      let id = prior.rows[0]?.id;
      if (!id) {
        id = randomUUID();
        const period = this.calendar.upcomingPeriod(now);
        await tx.query(
          `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,account_size,weekly_fee,unlock_fee,renewal_anchor,billing_state,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING',$8,$8)`,
          [
            id,
            input.userId,
            checkout.checkoutId,
            price.accountSize,
            price.weeklyFee,
            price.unlockFee,
            period.start,
            now,
          ],
        );
        await this.insertObligation(
          tx,
          id,
          "SUBSCRIPTION_PURCHASE",
          period.start,
          price.weeklyFee,
          price.weeklyFee,
          code?.id ?? null,
          `${input.userId}:purchase:${input.idempotencyKey}`,
          now,
          null,
        );
      }
      return this.paymentObligation(tx, id, "SUBSCRIPTION_PURCHASE");
    });
  }

  async previewCoupon(input: {
    userId: string;
    productId: string;
    purpose: string;
    couponCode: string;
    subscriptionId?: string | undefined;
  }) {
    const at = this.calendar.now();
    this.calendar.assertPaymentWindow(at);
    return this.transaction(async (tx) => {
      let amount: string;
      if (input.subscriptionId) {
        const owned = await this.ownedSubscription(tx, input.subscriptionId, input.userId);
        const product = (
          await tx.query<{ challenge_product_id: string }>(
            "SELECT challenge_product_id FROM challenge_checkouts WHERE id=$1",
            [owned.initial_checkout_id],
          )
        ).rows[0];
        if (product?.challenge_product_id !== input.productId)
          throw new Error("COUPON_PRODUCT_NOT_ELIGIBLE");
        amount = input.purpose === "FUNDED_UNLOCK" ? owned.unlock_fee : owned.weekly_fee;
      } else {
        if (input.purpose !== "SUBSCRIPTION_PURCHASE") throw new Error("SUBSCRIPTION_NOT_FOUND");
        await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [input.userId]);
        const product = (
          await tx.query<{ base_price: string }>(
            "SELECT base_price FROM challenge_products WHERE id=$1 AND status='ACTIVE' AND billing_kind='WEEKLY'",
            [input.productId],
          )
        ).rows[0];
        if (!product) throw new Error("WEEKLY_PRODUCT_NOT_SALEABLE");
        amount = product.base_price;
      }
      const result = await new CouponService(this.database).eligible(tx, {
        ...input,
        at,
        periodStart: this.calendar.upcomingPeriod(at).start,
        baseAmount: amount,
      });
      return {
        couponCode: result.campaign.code_display,
        campaignName: result.campaign.campaign_name,
        description: result.campaign.description,
        couponVersion: result.campaign.version,
        ...result.pricing,
        free: result.pricing.finalAmount === "0.00000000",
      };
    });
  }

  private async couponPurchase(input: {
    userId: string;
    productId: string;
    affiliateCode?: string;
    couponCode?: string;
    couponVersion?: string;
    idempotencyKey: string;
  }) {
    if (input.affiliateCode !== undefined) throw new Error("COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE");
    return this.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [input.userId]);
      const key = `${input.userId}:purchase:${input.idempotencyKey}`;
      const prior = (
        await tx.query<Obligation & { challenge_product_id: string; code_normalized: string }>(
          `SELECT o.*,c.challenge_product_id,r.coupon_snapshot->>'code_normalized' code_normalized FROM billing_obligations o JOIN weekly_subscriptions s ON s.id=o.subscription_id JOIN challenge_checkouts c ON c.id=s.initial_checkout_id LEFT JOIN coupon_reservations r ON r.obligation_id=o.id WHERE o.idempotency_key=$1`,
          [key],
        )
      ).rows[0];
      if (prior) {
        if (
          prior.challenge_product_id !== input.productId ||
          prior.code_normalized !== input.couponCode?.trim().toUpperCase()
        )
          throw new Error("IDEMPOTENCY_CONFLICT");
        return this.paymentObligation(tx, prior.subscription_id, "SUBSCRIPTION_PURCHASE");
      }
      const now = this.calendar.now();
      this.calendar.assertPaymentWindow(now);
      const product = (
        await tx.query<{ account_size: string; base_price: string; model_code: string }>(
          `SELECT p.account_size,p.base_price,m.model_code FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.id=$1 AND p.status='ACTIVE' AND m.status='ACTIVE' AND p.billing_kind='WEEKLY' AND p.challenge_type='ONE_STEP' FOR SHARE OF p,m`,
          [input.productId],
        )
      ).rows[0];
      if (!product) throw new Error("WEEKLY_PRODUCT_NOT_SALEABLE");
      const price = weeklyProduct(product.account_size, product.model_code);
      if (price.weeklyFee !== product.base_price) throw new Error("WEEKLY_PRODUCT_PRICE_CONFLICT");
      const context = challengeCreationTransactionForDatabaseTransaction(tx);
      const checkout = await this.orders.execute(
        {
          userId: input.userId as UserId,
          challengeProductId: input.productId as ChallengeProductId,
          quantity: 1,
          idempotencyKey: input.idempotencyKey,
        },
        context,
      );
      // A normal checkout may have committed before subscription registration crashed.
      // Its key cannot be repurposed to rewrite the original commercial snapshot.
      const freshCheckout = await tx.query(
        "SELECT id FROM challenge_checkouts WHERE id=$1 AND xmin::text::bigint=(txid_current() % 4294967296)",
        [checkout.checkoutId],
      );
      if (freshCheckout.rowCount !== 1) throw new Error("IDEMPOTENCY_CONFLICT");
      const existing = (
        await tx.query("SELECT id FROM weekly_subscriptions WHERE initial_checkout_id=$1", [
          checkout.checkoutId,
        ])
      ).rowCount;
      if (existing) throw new Error("IDEMPOTENCY_CONFLICT");
      const id = randomUUID(),
        period = this.calendar.upcomingPeriod(now);
      await tx.query(
        `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,account_size,weekly_fee,unlock_fee,renewal_anchor,billing_state,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING',$8,$8)`,
        [
          id,
          input.userId,
          checkout.checkoutId,
          price.accountSize,
          price.weeklyFee,
          price.unlockFee,
          period.start,
          now,
        ],
      );
      await this.insertObligation(
        tx,
        id,
        "SUBSCRIPTION_PURCHASE",
        period.start,
        price.weeklyFee,
        price.weeklyFee,
        null,
        key,
        now,
        null,
      );
      const obligation = (
        await tx.query<Obligation>("SELECT * FROM billing_obligations WHERE subscription_id=$1", [
          id,
        ])
      ).rows[0]!;
      const promotion = await new CouponService(this.database).reserve(tx, {
        userId: input.userId,
        productId: input.productId,
        purpose: "SUBSCRIPTION_PURCHASE",
        couponCode: input.couponCode!,
        baseAmount: price.weeklyFee,
        at: now,
        periodStart: period.start,
        subscriptionId: id,
        obligationId: obligation.id,
        ...(input.couponVersion === undefined ? {} : { expectedVersion: input.couponVersion }),
      });
      // Same transaction as creation: the original catalog fee remains in base columns and product snapshot.
      await tx.query(
        "UPDATE challenge_checkouts SET unit_discount_amount=$2,unit_final_amount=$3,total_discount_amount=$2,total_final_amount=$3,code_application_type='COUPON' WHERE id=$1",
        [checkout.checkoutId, promotion.pricing.discountAmount, promotion.pricing.finalAmount],
      );
      await tx.query(
        "UPDATE challenge_orders SET discount_amount=$2,final_amount=$3,code_application_type='COUPON' WHERE checkout_id=$1",
        [checkout.checkoutId, promotion.pricing.discountAmount, promotion.pricing.finalAmount],
      );
      if (promotion.pricing.finalAmount === "0.00000000")
        await this.grantPromotion(tx, id, obligation, promotion, now);
      return this.paymentObligation(tx, id, "SUBSCRIPTION_PURCHASE");
    });
  }

  private async grantPromotion(
    tx: DatabaseTransaction,
    subscriptionId: string,
    o: Obligation,
    promotion: Awaited<ReturnType<CouponService["reserve"]>>,
    at: Date,
  ) {
    const s = (
      await tx.query<SubscriptionAuthority>("SELECT * FROM weekly_subscriptions WHERE id=$1", [
        subscriptionId,
      ])
    ).rows[0]!;
    this.calendar.assertPaymentWindow();
    if (this.calendar.now() >= o.deadline) throw new Error("BILLING_OBLIGATION_NOT_PAYABLE");
    const grantId = randomUUID();
    await tx.query(
      `INSERT INTO coupon_grants(id,reservation_id,obligation_id,subscription_id,user_id,idempotency_key,consideration,coupon_snapshot,created_at) VALUES($1,$2,$3,$4,$5,$6,0,$7::jsonb,$8)`,
      [
        grantId,
        promotion.reservationId,
        o.id,
        s.id,
        s.user_id,
        o.idempotency_key,
        JSON.stringify(promotion.snapshot),
        at,
      ],
    );
    if (o.purpose === "SUBSCRIPTION_PURCHASE") {
      const challenge = await this.orders.fulfillPromotion(
        challengeCreationTransactionForDatabaseTransaction(tx),
        grantId,
      );
      await tx.query("UPDATE weekly_subscriptions SET evaluation_challenge_id=$2 WHERE id=$1", [
        s.id,
        challenge.challengeId,
      ]);
    }
    await tx.query(
      `INSERT INTO billing_periods(id,subscription_id,obligation_id,grant_id,period_start,period_end,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), s.id, o.id, grantId, o.period_start, o.period_end, at],
    );
    await new CouponService(this.database).commit(tx, o.id, at, { grantId });
    await tx.query(
      "UPDATE billing_obligations SET state='PROMOTED',updated_at=$2,version=version+1 WHERE id=$1",
      [o.id, at],
    );
    if (o.purpose === "FUNDED_UNLOCK")
      await tx.query(
        "UPDATE billing_obligations SET state='WAIVED',updated_at=$3,version=version+1 WHERE subscription_id=$1 AND id<>$2 AND state='DUE' AND period_start<=$4",
        [s.id, o.id, at, o.period_start],
      );
    await tx.query(
      "UPDATE weekly_subscriptions SET paid_through=GREATEST(paid_through,$2),billing_state='PAID',updated_at=$3,version=version+1 WHERE id=$1",
      [s.id, o.period_end, at],
    );
    await tx.query(
      `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at) VALUES($1,'WeeklyPromotionGranted','Subscription',$2,$3::jsonb,$4,$4)`,
      [
        randomUUID(),
        s.id,
        JSON.stringify({
          grantId,
          subscriptionId: s.id,
          purpose: o.purpose,
          consideration: "0.00000000",
          activationAt: o.period_start.toISOString(),
        }),
        at,
      ],
    );
  }

  async createPaymentObligation(input: {
    userId: string;
    subscriptionId: string;
    purpose: "SUBSCRIPTION_RENEWAL" | "FUNDED_UNLOCK";
    couponCode?: string;
    couponVersion?: string;
    idempotencyKey: string;
  }) {
    const now = this.calendar.now();
    return this.transaction(async (tx) => {
      const s = await this.ownedSubscription(tx, input.subscriptionId, input.userId);
      if (s.user_id !== input.userId) throw new Error("SUBSCRIPTION_NOT_FOUND");
      await this.refreshLocked(tx, s, now);
      const upcoming = this.calendar.upcomingPeriod(now);
      const prior = await tx.query<Obligation>(
        "SELECT * FROM billing_obligations WHERE idempotency_key=$1",
        [`${input.userId}:${input.purpose}:${input.idempotencyKey}`],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].subscription_id !== s.id) throw new Error("IDEMPOTENCY_CONFLICT");
        const promotion = (
          await tx.query<{ code: string }>(
            "SELECT coupon_snapshot->>'code_normalized' code FROM coupon_reservations WHERE obligation_id=$1",
            [prior.rows[0].id],
          )
        ).rows[0];
        if ((promotion?.code ?? null) !== (input.couponCode?.trim().toUpperCase() ?? null))
          throw new Error("IDEMPOTENCY_CONFLICT");
        return this.paymentObligation(tx, s.id, input.purpose, prior.rows[0].period_start);
      }
      this.calendar.assertPaymentWindow();
      const paid = await tx.query(
        "SELECT id FROM billing_periods WHERE subscription_id=$1 AND period_start=$2",
        [s.id, upcoming.start],
      );
      if (paid.rowCount) throw new Error("BILLING_PERIOD_ALREADY_PAID");
      if (input.purpose === "FUNDED_UNLOCK") {
        if (
          !s.funded_account_id ||
          !s.paid_through ||
          s.paid_through > now ||
          s.billing_state === "PAYMENT_REVIEW"
        )
          throw new Error("FUNDED_UNLOCK_NOT_ELIGIBLE");
      } else if (
        !s.paid_through ||
        !this.calendar.renewalEligible(s.paid_through, now) ||
        s.billing_state === "PAYMENT_REVIEW"
      ) {
        throw new Error("SUBSCRIPTION_RENEWAL_NOT_ELIGIBLE");
      }
      await this.insertObligation(
        tx,
        s.id,
        input.purpose,
        upcoming.start,
        input.purpose === "FUNDED_UNLOCK" ? s.unlock_fee : s.weekly_fee,
        s.weekly_fee,
        null,
        `${input.userId}:${input.purpose}:${input.idempotencyKey}`,
        now,
        input.purpose === "FUNDED_UNLOCK" ? s.paid_through : null,
      );
      const obligation = (
        await tx.query<Obligation>(
          "SELECT * FROM billing_obligations WHERE subscription_id=$1 AND purpose=$2 AND period_start=$3 FOR UPDATE",
          [s.id, input.purpose, upcoming.start],
        )
      ).rows[0]!;
      if (input.couponCode !== undefined) {
        const product = (
          await tx.query<{ challenge_product_id: string }>(
            "SELECT challenge_product_id FROM challenge_checkouts WHERE id=$1",
            [s.initial_checkout_id],
          )
        ).rows[0]!;
        const priorReservation = (
          await tx.query<{ id: string }>(
            "SELECT id FROM coupon_reservations WHERE obligation_id=$1",
            [obligation.id],
          )
        ).rows[0];
        if (priorReservation) throw new Error("COUPON_CONFLICTING_PROMOTION");
        if (
          obligation.idempotency_key !== `${input.userId}:${input.purpose}:${input.idempotencyKey}`
        )
          throw new Error("IDEMPOTENCY_CONFLICT");
        const promotion = await new CouponService(this.database).reserve(tx, {
          userId: input.userId,
          productId: product.challenge_product_id,
          purpose: input.purpose,
          couponCode: input.couponCode,
          baseAmount: obligation.amount,
          at: now,
          periodStart: upcoming.start,
          subscriptionId: s.id,
          obligationId: obligation.id,
          ...(input.couponVersion === undefined ? {} : { expectedVersion: input.couponVersion }),
        });
        if (promotion.pricing.finalAmount === "0.00000000")
          await this.grantPromotion(tx, s.id, obligation, promotion, now);
      }
      return this.paymentObligation(tx, s.id, input.purpose, upcoming.start);
    });
  }

  private async insertObligation(
    tx: DatabaseTransaction,
    subscription: string,
    purpose: string,
    start: Date,
    amount: string,
    basis: string,
    code: string | null,
    key: string,
    at: Date,
    waivedFrom: Date | null,
  ) {
    await tx.query(
      `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,affiliate_code_id,state,idempotency_key,waived_from,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$4,$6,$7,$8,'DUE',$9,$10,$11,$11) ON CONFLICT(subscription_id,period_start,purpose) DO NOTHING`,
      [
        randomUUID(),
        subscription,
        purpose,
        start,
        this.calendar.periodEnd(start),
        amount,
        basis,
        code,
        key,
        waivedFrom,
        at,
      ],
    );
  }
  private async paymentObligation(
    tx: DatabaseTransaction,
    subscription: string,
    purpose: string,
    start?: Date,
  ) {
    const result = await tx.query<Obligation>(
      `SELECT * FROM billing_obligations WHERE subscription_id=$1 AND purpose=$2 AND ($3::timestamptz IS NULL OR period_start=$3) ORDER BY period_start DESC LIMIT 1`,
      [subscription, purpose, start ?? null],
    );
    const o = result.rows[0];
    if (!o) throw new Error("BILLING_OBLIGATION_NOT_FOUND");
    return Object.freeze({
      subscriptionId: subscription,
      obligationId: o.id,
      purpose: o.purpose,
      amount: o.amount,
      baseAmount: o.base_amount ?? o.amount,
      discountAmount: o.discount_amount,
      evaluationChallengeId:
        (
          await tx.query<{ evaluation_challenge_id: string | null }>(
            "SELECT evaluation_challenge_id FROM weekly_subscriptions WHERE id=$1",
            [subscription],
          )
        ).rows[0]?.evaluation_challenge_id ?? null,
      currency: "USD",
      periodStart: o.period_start.toISOString(),
      periodEnd: o.period_end.toISOString(),
      deadline: o.deadline.toISOString(),
      state: o.state,
    });
  }

  async reservePayment(input: ReservePaymentInput) {
    return this.transaction(async (tx) => {
      let o = (
        await tx.query<Obligation>("SELECT * FROM billing_obligations WHERE id=$1", [
          input.obligationId,
        ])
      ).rows[0];
      if (!o) throw new Error("BILLING_OBLIGATION_NOT_FOUND");
      const s = await this.ownedSubscription(
        tx,
        o.subscription_id,
        input.userId,
        "BILLING_OBLIGATION_NOT_FOUND",
      );
      if (s.user_id !== input.userId) throw new Error("BILLING_OBLIGATION_NOT_FOUND");
      o = (
        await tx.query<Obligation>("SELECT * FROM billing_obligations WHERE id=$1 FOR UPDATE", [
          o.id,
        ])
      ).rows[0];
      if (!o) throw new Error("BILLING_OBLIGATION_NOT_FOUND");
      if (decimalFromString(o.amount).lte(0))
        throw new Error("COUPON_ZERO_CONSIDERATION_NOT_PAYABLE");
      const reservation = (
        await tx.query<{ coupon_id: string; state: string }>(
          "SELECT coupon_id,state FROM coupon_reservations WHERE obligation_id=$1",
          [o.id],
        )
      ).rows[0];
      if (reservation) {
        await tx.query("SELECT id FROM coupons WHERE id=$1 FOR UPDATE", [reservation.coupon_id]);
        const current = (
          await tx.query<{ state: string }>(
            "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
            [o.id],
          )
        ).rows[0]!;
        if (current.state !== "HELD" && o.state !== "SETTLED")
          throw new Error("COUPON_RESERVATION_RELEASED");
        await new CouponService(this.database).assertAffiliatePolicy(tx, input.userId);
      }
      if (decimalFromString(o.amount).lte(0))
        throw new Error("COUPON_ZERO_CONSIDERATION_NOT_PAYABLE");
      const existing = (
        await tx.query<{ id: string; public_payment_id: string } & QueryResultRow>(
          "SELECT id,public_payment_id FROM payments WHERE billing_obligation_id=$1",
          [o.id],
        )
      ).rows[0];
      if (existing) return { ...existing, created: false };
      const now = this.calendar.now();
      this.calendar.assertPaymentWindow(now);
      if (
        now >= o.deadline ||
        o.state !== "DUE" ||
        this.calendar.upcomingPeriod(now).start.getTime() !== o.period_start.getTime()
      )
        throw new Error("BILLING_OBLIGATION_NOT_PAYABLE");
      const id = randomUUID(),
        publicId = randomUUID();
      await tx.query(
        `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,network,status,provider,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'CRYPTO',$9,'CREATED',$10,$8,$8)`,
        [
          id,
          publicId,
          `${input.userId}:billing:${input.idempotencyKey}`,
          s.user_id,
          o.purpose,
          o.purpose === "SUBSCRIPTION_PURCHASE" ? s.initial_checkout_id : null,
          o.id,
          now,
          input.network ?? "NOWPAYMENTS_HOSTED",
          input.provider ?? "NOWPAYMENTS",
        ],
      );
      return { id, public_payment_id: publicId, created: true };
    });
  }

  async lockPaymentAuthority(tx: DatabaseTransaction, paymentId: string): Promise<void> {
    const row = (
      await tx.query<{ subscription_id: string } & QueryResultRow>(
        "SELECT o.subscription_id FROM payments p JOIN billing_obligations o ON o.id=p.billing_obligation_id WHERE p.id=$1",
        [paymentId],
      )
    ).rows[0];
    if (row) {
      await lockBillingSubscription(tx, row.subscription_id);
      await tx.query(
        "SELECT o.id FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1 FOR UPDATE OF o",
        [paymentId],
      );
    }
  }
  async bindInvoice(tx: DatabaseTransaction, paymentId: string, invoice: PaymentInvoice, at: Date) {
    const row = (
      await tx.query<Obligation>(
        "SELECT o.* FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1 FOR UPDATE OF o",
        [paymentId],
      )
    ).rows[0];
    if (!row) return;
    if (row.invoice_valid_until !== null) {
      if (
        invoice.expiresAt !== null &&
        row.invoice_valid_until.getTime() !== invoice.expiresAt.getTime()
      )
        throw new Error("BILLING_INVOICE_VALIDITY_CONFLICT");
      return;
    }
    // Original creation/expiry is immutable; never extend validity during polling or currency switching.
    const issued = invoice.createdAt ?? at;
    if (!invoice.expiresAt || issued >= row.deadline || issued > at || invoice.expiresAt <= issued)
      throw new Error("BILLING_INVOICE_VALIDITY_UNAVAILABLE");
    await tx.query(
      "UPDATE billing_obligations SET invoice_issued_at=$2,invoice_valid_until=$3,updated_at=$4,version=version+1 WHERE id=$1",
      [row.id, issued, invoice.expiresAt, at],
    );
  }

  fulfillInTransaction(
    capability: PaymentSettlementTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
    fulfillment: FulfillPaidChallengeOrderUseCase,
    prepared: PreparedChallengeCreationContext,
    verifiedAt?: Date,
  ) {
    return this.fulfill(
      databaseTransactionForPaymentSettlement(capability),
      paymentId,
      invoice,
      at,
      fulfillment,
      prepared,
      verifiedAt,
    );
  }

  async fulfill(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
    fulfillment: FulfillPaidChallengeOrderUseCase,
    prepared: PreparedChallengeCreationContext,
    verifiedAt: Date = at,
  ): Promise<boolean> {
    const row = (
      await tx.query<Obligation>(
        "SELECT o.* FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1",
        [paymentId],
      )
    ).rows[0];
    if (!row) return false;
    if (row.state === "SETTLED") return true;
    const s = (
      await tx.query<SubscriptionAuthority>("SELECT * FROM weekly_subscriptions WHERE id=$1", [
        row.subscription_id,
      ])
    ).rows[0];
    if (!s) throw new Error("SUBSCRIPTION_NOT_FOUND");
    if (!row.invoice_issued_at || !row.invoice_valid_until)
      throw new Error("BILLING_INVOICE_BINDING_PENDING");
    if (
      row.state !== "DUE" ||
      row.invoice_issued_at >= row.deadline ||
      verifiedAt > row.invoice_valid_until
    ) {
      await tx.query(
        "UPDATE billing_obligations SET state='REVIEW',updated_at=$2,version=version+1 WHERE id=$1",
        [row.id, at],
      );
      await tx.query(
        "UPDATE weekly_subscriptions SET billing_state='PAYMENT_REVIEW',updated_at=$2,version=version+1 WHERE id=$1",
        [s.id, at],
      );
      await tx.query(
        "UPDATE payments SET status='MANUAL_REVIEW',manual_review_reason='BILLING_SETTLEMENT_VALIDITY_UNPROVEN' WHERE id=$1",
        [paymentId],
      );
      await tx.query(
        `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at) VALUES($1,'WeeklyBillingReviewRequired','Subscription',$2,$3::jsonb,$4,$4)`,
        [
          randomUUID(),
          s.id,
          JSON.stringify({ paymentId, reason: "BILLING_SETTLEMENT_VALIDITY_UNPROVEN" }),
          at,
        ],
      );
      return true;
    }
    await new CouponService(this.database).commit(tx, row.id, at, { paymentId });
    const discounted =
      (await tx.query("SELECT id FROM coupon_reservations WHERE obligation_id=$1", [row.id]))
        .rowCount !== 0;
    if (discounted) await new CouponService(this.database).assertAffiliatePolicy(tx, s.user_id);
    // Customer lock acquired before payment lock. Classification includes historical confirmed purchases.
    await tx.query(
      `INSERT INTO affiliate_customer_links(user_id,qualifying_purchase_count,updated_at) SELECT $1,COUNT(*),$2 FROM payments WHERE user_id=$1 AND purpose='CHALLENGE_PURCHASE' AND status='CONFIRMED' ON CONFLICT(user_id) DO NOTHING`,
      [s.user_id, at],
    );
    if (row.purpose === "SUBSCRIPTION_PURCHASE") {
      const result = await fulfillment.executeInTransaction(
        paymentSettlementTransactionForDatabaseTransaction(tx),
        s.initial_checkout_id,
        paymentId,
        prepared,
      );
      if (!result.challenge) throw new Error("SUBSCRIPTION_PROVISIONING_INCOMPLETE");
      await tx.query(
        "UPDATE weekly_subscriptions SET evaluation_challenge_id=$2 WHERE id=$1 AND (evaluation_challenge_id IS NULL OR evaluation_challenge_id=$2)",
        [s.id, result.challenge.challengeId],
      );
    }
    await tx.query(
      `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), s.id, row.id, paymentId, row.period_start, row.period_end, at],
    );
    await this.recognizeAffiliate(tx, s.user_id, row, paymentId, at);
    const settledProvider = (
      await tx.query<{ provider: string } & QueryResultRow>(
        "SELECT provider FROM payments WHERE id=$1",
        [paymentId],
      )
    ).rows[0]?.provider;
    if (settledProvider === undefined) throw new Error("PAYMENT_NOT_FOUND");
    await tx.query(
      "UPDATE billing_obligations SET state='SETTLED',settlement_identifier=$2,settled_at=$3,updated_at=$3,version=version+1 WHERE id=$1",
      [row.id, `${settledProvider}:${invoice.id}`, at],
    );
    if (row.purpose === "FUNDED_UNLOCK")
      await tx.query(
        "UPDATE billing_obligations SET state='WAIVED',updated_at=$3,version=version+1 WHERE subscription_id=$1 AND id<>$2 AND state='DUE' AND period_start <= $4",
        [s.id, row.id, at, row.period_start],
      );
    await tx.query(
      "UPDATE weekly_subscriptions SET paid_through=GREATEST(paid_through,$2),billing_state=CASE WHEN GREATEST(paid_through,$2) > $3 THEN 'PAID' WHEN funded_account_id IS NULL THEN 'EVALUATION_EXPIRED' ELSE 'FUNDED_LOCKED' END,updated_at=$3,version=version+1 WHERE id=$1",
      [s.id, row.period_end, at],
    );
    await this.recordReceipt(tx, s.user_id, row, paymentId, at);
    await tx.query(
      `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at) VALUES($1,'WeeklyBillingSettled','Subscription',$2,$3::jsonb,$4,$4)`,
      [
        randomUUID(),
        s.id,
        JSON.stringify({
          subscriptionId: s.id,
          paymentId,
          purpose: row.purpose,
          periodStart: row.period_start.toISOString(),
          periodEnd: row.period_end.toISOString(),
        }),
        at,
      ],
    );
    return true;
  }

  async observeCorrection(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<boolean> {
    if (!["refunded", "reversed", "chargeback"].includes(invoice.status.trim().toLowerCase()))
      return false;
    const o = (
      await tx.query<Obligation>(
        "SELECT o.* FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1",
        [paymentId],
      )
    ).rows[0];
    if (!o) return false;
    const s = (
      await tx.query<SubscriptionAuthority>("SELECT * FROM weekly_subscriptions WHERE id=$1", [
        o.subscription_id,
      ])
    ).rows[0];
    if (!s) throw new Error("SUBSCRIPTION_NOT_FOUND");
    await tx.query(
      "UPDATE weekly_subscriptions SET billing_state='PAYMENT_REVIEW',updated_at=$2,version=version+1 WHERE id=$1 AND billing_state<>'PAYMENT_REVIEW'",
      [s.id, at],
    );
    if (o.state === "SETTLED") {
      const ledger = randomUUID();
      const inserted = await tx.query(
        `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,metadata,created_at) VALUES($1,'WEEKLY_BILLING_CORRECTION','Payment',$2,$3,'POSTED',$4,$4,$5::jsonb,$4) ON CONFLICT(idempotency_key) DO NOTHING`,
        [
          ledger,
          paymentId,
          `weekly-correction:${paymentId}`,
          at,
          JSON.stringify({
            providerStatus: invoice.status,
            originalSettlement: o.settlement_identifier,
            requiresReview: true,
          }),
        ],
      );
      if (inserted.rowCount) {
        for (const [scope, direction] of [
          ["PROVIDER_CLEARING", "CREDIT"],
          ["SUBSCRIPTION_REVENUE", "DEBIT"],
        ])
          await tx.query(
            `INSERT INTO ledger_entries(id,ledger_transaction_id,ledger_scope,user_id,entry_type,direction,amount,currency,created_at) VALUES($1,$2,$3,$4,'WEEKLY_BILLING_CORRECTION',$5,$6,'USD',$7)`,
            [randomUUID(), ledger, scope, s.user_id, direction, o.amount, at],
          );
        await tx.query(
          `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at) VALUES($1,'WeeklyBillingCorrectionReviewRequired','Subscription',$2,$3::jsonb,$4,$4)`,
          [
            randomUUID(),
            s.id,
            JSON.stringify({
              paymentId,
              providerStatus: invoice.status,
              affiliateCommissionReviewRequired: true,
            }),
            at,
          ],
        );
      }
    }
    return true;
  }

  private async validCode(
    executor: Pick<DatabaseTransaction, "query">,
    code: string,
    user: string,
  ): Promise<Affiliate> {
    const row = (
      await executor.query<Affiliate>(
        `SELECT c.id,c.affiliate_id,p.user_id FROM affiliate_codes c JOIN affiliate_profiles p ON p.id=c.affiliate_id WHERE c.code_normalized=$1 AND c.status='ACTIVE' AND p.status='ACTIVE'`,
        [code.trim().toUpperCase()],
      )
    ).rows[0];
    if (!row) throw new Error("AFFILIATE_CODE_INVALID");
    if (row.user_id === user) throw new Error("AFFILIATE_SELF_REFERRAL");
    return row;
  }
  private async recognizeAffiliate(
    tx: DatabaseTransaction,
    user: string,
    o: Obligation,
    paymentId: string,
    at: Date,
  ) {
    const link = (
      await tx.query<
        {
          affiliate_id: string | null;
          affiliate_code_id: string | null;
          qualifying_purchase_count: string;
        } & QueryResultRow
      >("SELECT * FROM affiliate_customer_links WHERE user_id=$1 FOR UPDATE", [user])
    ).rows[0];
    if (!link) throw new Error("AFFILIATE_CUSTOMER_AUTHORITY_MISSING");
    let codeId = link.affiliate_code_id;
    if (o.purpose === "SUBSCRIPTION_PURCHASE" && o.affiliate_code_id) codeId = o.affiliate_code_id;
    let affiliate: Affiliate | undefined;
    if (codeId)
      affiliate = (
        await tx.query<Affiliate>(
          "SELECT c.id,c.affiliate_id,p.user_id FROM affiliate_codes c JOIN affiliate_profiles p ON p.id=c.affiliate_id WHERE c.id=$1 AND c.status='ACTIVE' AND p.status='ACTIVE' FOR SHARE OF c,p",
          [codeId],
        )
      ).rows[0];
    if (affiliate?.user_id === user) throw new Error("AFFILIATE_SELF_REFERRAL");
    const rate =
      o.purpose === "SUBSCRIPTION_PURCHASE" && BigInt(link.qualifying_purchase_count) === 0n
        ? WEEKLY_AFFILIATE_RATES.firstPurchase
        : WEEKLY_AFFILIATE_RATES.subsequent;
    if (affiliate)
      await tx.query(
        `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          randomUUID(),
          paymentId,
          o.id,
          affiliate.affiliate_id,
          affiliate.id,
          rate,
          o.commission_basis,
          decimalFromString(o.commission_basis).times(rate).div(100).toFixed(8),
          at,
        ],
      );
    await tx.query(
      "UPDATE affiliate_customer_links SET affiliate_id=$2,affiliate_code_id=$3,qualifying_purchase_count=qualifying_purchase_count+1,updated_at=$4,version=version+1 WHERE user_id=$1",
      [
        user,
        affiliate?.affiliate_id ?? link.affiliate_id,
        affiliate?.id ?? link.affiliate_code_id,
        at,
      ],
    );
  }
  private async recordReceipt(
    tx: DatabaseTransaction,
    user: string,
    o: Obligation,
    payment: string,
    at: Date,
  ) {
    const ledger = randomUUID();
    await tx.query(
      `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at) VALUES($1,'WEEKLY_BILLING_RECEIPT','Payment',$2,$3,'POSTED',$4,$4,$4)`,
      [ledger, payment, `weekly-receipt:${payment}`, at],
    );
    for (const [scope, direction] of [
      ["PROVIDER_CLEARING", "DEBIT"],
      ["SUBSCRIPTION_REVENUE", "CREDIT"],
    ])
      await tx.query(
        `INSERT INTO ledger_entries(id,ledger_transaction_id,ledger_scope,user_id,entry_type,direction,amount,currency,created_at) VALUES($1,$2,$3,$4,'WEEKLY_BILLING_RECEIPT',$5,$6,'USD',$7)`,
        [randomUUID(), ledger, scope, user, direction, o.amount, at],
      );
  }
  private async refreshLocked(tx: DatabaseTransaction, s: SubscriptionAuthority, at: Date) {
    if (s.billing_state === "PAYMENT_REVIEW" || !s.paid_through || s.paid_through > at) return;
    const state = s.funded_account_id ? "FUNDED_LOCKED" : "EVALUATION_EXPIRED";
    if (s.billing_state !== state) {
      await tx.query(
        "UPDATE weekly_subscriptions SET billing_state=$2,updated_at=$3,version=version+1 WHERE id=$1",
        [s.id, state, at],
      );
      await tx.query(
        `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at) VALUES($1,'WeeklySubscriptionExpired','Subscription',$2,$3::jsonb,$4,$4)`,
        [
          randomUUID(),
          s.id,
          JSON.stringify({
            billingState: state,
            paidThrough: s.paid_through.toISOString(),
            independentRiskUnchanged: true,
          }),
          at,
        ],
      );
    }
    s.billing_state = state;
  }
  async recoverCouponReservations() {
    await new CouponService(this.database).recover(this.calendar.now());
  }
  async expireDueSubscriptions() {
    await recordWorkerHeartbeat(this.database, "WEEKLY_BILLING_RECONCILIATION", "PROCESSING");
    const at = this.calendar.now();
    const rows = await this.database.query<{ id: string } & QueryResultRow>(
      "SELECT id FROM weekly_subscriptions WHERE paid_through <= $1 AND billing_state='PAID' ORDER BY id LIMIT 250",
      [at],
    );
    for (const row of rows.rows)
      await this.transaction(async (tx) =>
        this.refreshLocked(tx, await lockBillingSubscription(tx, row.id), at),
      );
    await recordWorkerHeartbeat(this.database, "WEEKLY_BILLING_RECONCILIATION", "COMPLETED", {
      processed: rows.rowCount ?? 0,
      batchLimit: 250,
    });
    return rows.rowCount ?? 0;
  }
  async eligibility(user: string, id: string) {
    return this.transaction(async (tx) => {
      const s = await this.ownedSubscription(tx, id, user);
      const at = this.calendar.now();
      if (s.user_id !== user) throw new Error("SUBSCRIPTION_NOT_FOUND");
      await this.refreshLocked(tx, s, at);
      const period = (
        await tx.query(
          "SELECT period_start,period_end FROM billing_periods WHERE subscription_id=$1 AND period_start <= $2 AND period_end > $2",
          [id, at],
        )
      ).rows[0];
      const risk = s.trading_account_id
        ? (
            await tx.query<{ status: string } & QueryResultRow>(
              "SELECT status FROM trading_accounts WHERE id=$1",
              [s.trading_account_id],
            )
          ).rows[0]?.status
        : null;
      return Object.freeze({
        independentRiskStatus: risk,
        billingAndRiskStatusAllow:
          s.billing_state === "PAID" && period !== undefined && risk === "ACTIVE",
        subscriptionId: id,
        billingState: s.billing_state,
        billingEntitled: s.billing_state === "PAID" && period !== undefined,
        renewalAnchor: s.renewal_anchor.toISOString(),
        paidThrough: s.paid_through?.toISOString() ?? null,
        weeklyFee: s.weekly_fee,
        fundedUnlockFee: s.unlock_fee,
        currency: "USD",
        paymentWindowOpen: this.calendar.paymentWindowOpen(at),
        renewalEligible:
          s.billing_state !== "PAYMENT_REVIEW" &&
          s.paid_through !== null &&
          this.calendar.renewalEligible(s.paid_through, at),
        fundedUnlockEligible:
          s.funded_account_id !== null &&
          s.billing_state !== "PAYMENT_REVIEW" &&
          s.paid_through !== null &&
          s.paid_through <= at &&
          this.calendar.paymentWindowOpen(at),
        evaluationChallengeId: s.evaluation_challenge_id,
        fundedAccountId: s.funded_account_id,
        requiresIndependentRiskAndCompliance: true,
      });
    });
  }
}
