import { recordAdminAuditEvent } from "../../platform/audit/index.js";
import { calculateCouponPricing } from "../commerce/domain/order-pricing.js";
import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { approvedUnitPrice } from "@propfirm/shared/challenge-products";
import { z } from "zod";
import {
  campaignPricing,
  campaignState,
  rollingCampaignWindowValid,
  type Campaign,
} from "./coupon-policy.js";
import { couponTermsSchema } from "./coupon.schemas.js";

const rollingMoney = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/)
  .refine(
    (v) => /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(v) && decimalFromString(v).gt(0),
    "Must be positive",
  );
const rollingInstant = z.string().datetime({ offset: true });

/**
 * A rolling campaign (Phase 5, design 4.6): no Monday period, a half-open `startsAt < expiresAt`
 * redemption window on any weekday, and only the two rolling purposes (the database CHECK is the
 * backstop). Phase 10: this is the only campaign shape that can be created; a calendar campaign
 * (Monday period, Funded unlock purpose) is history and can only be deactivated.
 */
export const rollingCouponWriteSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
    campaignName: z.string().trim().min(1).max(160),
    description: z.string().trim().max(1000),
    discountType: z.enum(["PERCENTAGE", "FIXED"]),
    discountValue: rollingMoney,
    active: z.boolean(),
    draft: z.boolean(),
    startsAt: rollingInstant,
    expiresAt: rollingInstant,
    globalUsageLimit: z.number().int().min(1).max(1000000000).nullable(),
    budget: rollingMoney.nullable(),
    terms: couponTermsSchema,
    version: z.string().regex(/^\d+$/).optional(),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.discountType === "PERCENTAGE" &&
      /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(v.discountValue) &&
      (decimalFromString(v.discountValue).gt(100) || decimalFromString(v.discountValue).lt(1))
    )
      ctx.addIssue({
        code: "custom",
        path: ["discountValue"],
        message: "Percentage must be between 1 and 100",
      });
    if (!(new Date(v.startsAt).getTime() < new Date(v.expiresAt).getTime()))
      ctx.addIssue({
        code: "custom",
        path: ["startsAt"],
        message: "startsAt must precede expiresAt",
      });
    if (
      !v.terms.purposes.every((p) => p === "SUBSCRIPTION_PURCHASE" || p === "SUBSCRIPTION_RENEWAL")
    )
      ctx.addIssue({
        code: "custom",
        path: ["terms", "purposes"],
        message: "A rolling campaign applies to purchases and renewals only",
      });
    if (v.draft && v.active)
      ctx.addIssue({ code: "custom", path: ["active"], message: "A draft cannot be active" });
  });
export type RollingCouponWrite = z.infer<typeof rollingCouponWriteSchema>;
type PersistInput = RollingCouponWrite & { weeklyPeriodStart: null };

export class CouponService {
  /**
   * `unpaidHoldSeconds` (Phase 5 OI-7, engineering default 3600): how long a reservation on a rolling
   * obligation that never got a payment is held before it is released. A pre-cutover obligation keeps
   * its stored deadline rule (history cleanup only).
   */
  constructor(
    readonly database: DatabaseClient,
    private readonly options: { readonly unpaidHoldSeconds?: number } = {},
  ) {}
  private get unpaidHoldSeconds() {
    return this.options.unpaidHoldSeconds ?? 3600;
  }
  async releaseSafeReservations(tx: DatabaseTransaction, couponId: string, at: Date) {
    // No invoice may subsequently be created for a released obligation. reservePayment checks
    // the reservation under the same campaign lock. Ambiguous/provider-bound creates stay held.
    await tx.query(
      `UPDATE coupon_reservations r SET state='RELEASED',resolved_at=$2
      FROM billing_obligations o WHERE r.obligation_id=o.id AND r.coupon_id=$1 AND r.state='HELD'
      AND (
        (o.deadline <= $2 AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.billing_obligation_id=o.id))
        OR (o.purchased_weeks IS NOT NULL AND o.created_at <= $2::timestamptz - make_interval(secs => $3::double precision)
            AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.billing_obligation_id=o.id))
        OR EXISTS(SELECT 1 FROM payments p WHERE p.billing_obligation_id=o.id AND (
          (p.status='FAILED' AND p.provider_status='create_failed' AND p.provider_reference IS NULL)
          OR (p.status='EXPIRED' AND o.invoice_valid_until<$2 AND NOT EXISTS(
            SELECT 1 FROM payment_events e WHERE e.safe_metadata->>'orderId'=p.public_payment_id
            AND e.received_at<=o.invoice_valid_until AND lower(e.safe_metadata->>'providerStatus')='completed'))
        ))
      )`,
      [couponId, at, this.unpaidHoldSeconds],
    );
  }
  async recover(at: Date) {
    const rows = (
      await this.database.query<{ coupon_id: string }>(
        "SELECT DISTINCT r.coupon_id FROM coupon_reservations r JOIN billing_obligations o ON o.id=r.obligation_id LEFT JOIN payments p ON p.billing_obligation_id=o.id WHERE r.state='HELD' AND ((p.id IS NULL AND o.deadline<= $1) OR (p.id IS NULL AND o.purchased_weeks IS NOT NULL AND o.created_at <= $1::timestamptz - make_interval(secs => $2::double precision)) OR (p.status='FAILED' AND p.provider_status='create_failed') OR (p.status='EXPIRED' AND o.invoice_valid_until<$1)) ORDER BY r.coupon_id LIMIT 100",
        [at, this.unpaidHoldSeconds],
      )
    ).rows;
    for (const row of rows)
      await withTransaction(this.database.pool, async (tx) => {
        await tx.query("SELECT id FROM coupons WHERE id=$1 FOR UPDATE", [row.coupon_id]);
        await this.releaseSafeReservations(tx, row.coupon_id, at);
      });
  }
  async eligible(
    tx: DatabaseTransaction,
    input: {
      userId: string;
      /** `null` only for a rolling invoice without a catalog product (fails closed below). */
      productId: string | null;
      purpose: string;
      couponCode: string;
      baseAmount: string;
      at: Date;
      subscriptionId?: string | undefined;
      expectedVersion?: string;
    },
  ) {
    const c = (
      await tx.query<Campaign>(
        "SELECT * FROM coupons WHERE code_normalized=$1 AND terms IS NOT NULL FOR UPDATE",
        [input.couponCode.trim().toUpperCase()],
      )
    ).rows[0];
    if (!c) throw new Error("COUPON_NOT_FOUND");
    if (input.expectedVersion !== undefined && c.version !== input.expectedVersion)
      throw new Error("COUPON_CHANGED");
    await this.releaseSafeReservations(tx, c.id, input.at);
    const totals = (
      await tx.query<{ pending: string; discount: string }>(
        `SELECT count(*) FILTER(WHERE state='HELD')::text pending,COALESCE(sum(discount_amount) FILTER(WHERE state<>'RELEASED'),0)::text discount FROM coupon_reservations WHERE coupon_id=$1`,
        [c.id],
      )
    ).rows[0]!;
    const state = campaignState(
      c,
      input.at,
      (BigInt(c.usage_count) + BigInt(totals.pending)).toString(),
      totals.discount,
    );
    if (state !== "ACTIVE") throw new Error(`COUPON_${state}`);
    // A rolling invoice can only use a rolling campaign (no Monday period), inside its window.
    if (
      c.weekly_period_start !== null ||
      !rollingCampaignWindowValid(input.at, c.starts_at, c.expires_at)
    )
      throw new Error("COUPON_PERIOD_NOT_ELIGIBLE");
    const t = c.terms!;
    if (!t.purposes.includes(input.purpose as never))
      throw new Error("COUPON_PURPOSE_NOT_ELIGIBLE");
    if (input.purpose !== "SUBSCRIPTION_PURCHASE" && input.purpose !== "SUBSCRIPTION_RENEWAL")
      throw new Error("COUPON_PURPOSE_NOT_ELIGIBLE");
    if (input.productId === null) throw new Error("COUPON_PRODUCT_NOT_ELIGIBLE");
    const p = (
      await tx.query<{ account_size: string }>(
        `SELECT p.account_size FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.id=$1 AND p.status='ACTIVE' AND m.status='ACTIVE' AND p.billing_kind='WEEKLY' AND p.challenge_type='ONE_STEP' FOR SHARE OF p,m`,
        [input.productId],
      )
    ).rows[0];
    if (
      !p ||
      (!t.allActiveProducts && !t.productIds.includes(input.productId)) ||
      (t.accountSizes.length &&
        !t.accountSizes.some((v) => decimalFromString(v).eq(p.account_size)))
    )
      throw new Error("COUPON_PRODUCT_NOT_ELIGIBLE");
    if (t.customerIds.length && !t.customerIds.includes(input.userId))
      throw new Error("COUPON_CUSTOMER_NOT_ELIGIBLE");
    const used = (
      await tx.query<{ n: string }>(
        `SELECT (SELECT count(*) FROM coupon_reservations WHERE coupon_id=$1 AND user_id=$2 AND state<>'RELEASED')+(SELECT count(*) FROM coupon_redemptions WHERE coupon_id=$1 AND user_id=$2) AS n`,
        [c.id, input.userId],
      )
    ).rows[0]!;
    if (BigInt(used.n) > 0n) throw new Error("COUPON_CUSTOMER_LIMIT");
    if (input.purpose === "SUBSCRIPTION_RENEWAL" && input.subscriptionId && t.renewalStages) {
      const stage = (
        await tx.query<{ funded_account_id: string | null }>(
          "SELECT funded_account_id FROM weekly_subscriptions WHERE id=$1",
          [input.subscriptionId],
        )
      ).rows[0];
      if (!t.renewalStages.includes(stage?.funded_account_id ? "FUNDED" : "EVALUATION"))
        throw new Error("COUPON_PURPOSE_NOT_ELIGIBLE");
    }
    if (
      t.firstPurchaseOnly &&
      (
        await tx.query(
          `SELECT 1 FROM weekly_subscriptions WHERE user_id=$1 AND (evaluation_challenge_id IS NOT NULL OR paid_through IS NOT NULL) UNION ALL SELECT 1 FROM payments WHERE user_id=$1 AND status='CONFIRMED' AND purpose IN ('CHALLENGE_PURCHASE','SUBSCRIPTION_PURCHASE') LIMIT 1`,
          [input.userId],
        )
      ).rowCount
    )
      throw new Error("COUPON_FIRST_PURCHASE_ONLY");
    const pricing = campaignPricing(c, input.baseAmount);
    if (
      c.budget !== null &&
      decimalFromString(totals.discount).plus(pricing.discountAmount).gt(c.budget)
    )
      throw new Error("COUPON_BUDGET_EXHAUSTED");
    // D9 (rolling): a coupon with a stored attribution still applies; no affiliate-link refusal exists.
    return { campaign: c, pricing };
  }
  async reserve(
    tx: DatabaseTransaction,
    input: Parameters<CouponService["eligible"]>[1] & { obligationId: string },
  ) {
    const selected = await this.eligible(tx, input),
      id = randomUUID();
    const snapshot = JSON.parse(JSON.stringify(selected.campaign)) as Record<string, unknown>;
    await tx.query(
      `INSERT INTO coupon_reservations(id,coupon_id,user_id,obligation_id,base_amount,discount_amount,final_amount,coupon_snapshot,state,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'HELD',$9)`,
      [
        id,
        selected.campaign.id,
        input.userId,
        input.obligationId,
        selected.pricing.baseAmount,
        selected.pricing.discountAmount,
        selected.pricing.finalAmount,
        JSON.stringify(snapshot),
        input.at,
      ],
    );
    await tx.query(
      // A rolling obligation also moves its discount source and commission basis (the net) in the
      // same statement, as its price guard requires; a legacy row keeps both columns untouched.
      `UPDATE billing_obligations SET base_amount=$2,discount_amount=$3,amount=$4,
         discount_source=CASE WHEN purchased_weeks IS NOT NULL THEN 'COUPON' ELSE discount_source END,
         commission_basis=CASE WHEN purchased_weeks IS NOT NULL THEN $4::numeric ELSE commission_basis END
       WHERE id=$1 AND state='DUE'`,
      [
        input.obligationId,
        selected.pricing.baseAmount,
        selected.pricing.discountAmount,
        selected.pricing.finalAmount,
      ],
    );
    return { ...selected, reservationId: id, snapshot };
  }
  async commit(
    tx: DatabaseTransaction,
    obligationId: string,
    at: Date,
    authority: { paymentId: string } | { grantId: string },
  ) {
    const r = (
      await tx.query<{ id: string; coupon_id: string; state: string }>(
        "SELECT id,coupon_id,state FROM coupon_reservations WHERE obligation_id=$1",
        [obligationId],
      )
    ).rows[0];
    if (!r) return;
    await tx.query("SELECT id FROM coupons WHERE id=$1 FOR UPDATE", [r.coupon_id]);
    if (r.state === "REDEEMED") return;
    if (r.state !== "HELD") throw new Error("COUPON_RESERVATION_RELEASED");
    await tx.query(`UPDATE coupon_reservations SET state='REDEEMED',resolved_at=$2 WHERE id=$1`, [
      r.id,
      at,
    ]);
    await tx.query(
      `INSERT INTO coupon_billing_redemptions(id,reservation_id,payment_id,grant_id,redeemed_at) VALUES($1,$2,$3,$4,$5)`,
      [
        randomUUID(),
        r.id,
        "paymentId" in authority ? authority.paymentId : null,
        "grantId" in authority ? authority.grantId : null,
        at,
      ],
    );
    await tx.query("UPDATE coupons SET usage_count=usage_count+1 WHERE id=$1", [r.coupon_id]);
  }
  async estimate(input: Pick<RollingCouponWrite, "discountType" | "discountValue" | "terms">) {
    const products = (
      await this.database.query<{ id: string; account_size: string; base_price: string }>(
        `SELECT p.id,p.account_size,p.base_price FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.status='ACTIVE' AND m.status='ACTIVE' AND p.billing_kind='WEEKLY' AND p.challenge_type='ONE_STEP' ORDER BY p.account_size`,
        [],
      )
    ).rows;
    return products
      .filter(
        (p) =>
          (input.terms.allActiveProducts || input.terms.productIds.includes(p.id)) &&
          (!input.terms.accountSizes.length ||
            input.terms.accountSizes.some((v) => decimalFromString(v).eq(p.account_size))),
      )
      .map((p) => {
        const pricing = calculateCouponPricing(
          p.base_price,
          input.discountType,
          input.discountValue,
        );
        return {
          productId: p.id,
          accountSize: p.account_size,
          ...pricing,
          free: pricing.finalAmount === "0.00000000",
        };
      });
  }
  /** Writes a rolling campaign (`weekly_period_start` NULL): the only campaign shape that can be created. */
  async writeRolling(raw: RollingCouponWrite, actorId: string, freeApproved: boolean, id?: string) {
    return this.persist(
      { ...rollingCouponWriteSchema.parse(raw), weeklyPeriodStart: null },
      actorId,
      freeApproved,
      id,
    );
  }
  /**
   * Deactivates a pre-cutover calendar campaign (Monday period): the only write that remains for one,
   * because nothing can redeem it after the cutover. Version-fenced and audited like any change; it
   * never creates, re-activates or re-prices a campaign.
   */
  async deactivateCalendarCampaign(
    id: string,
    input: { readonly version: string; readonly reason: string },
    actorId: string,
  ) {
    return withTransaction(this.database.pool, async (tx) => {
      const previous = (
        await tx.query<Campaign>(
          "SELECT * FROM coupons WHERE id=$1 AND terms IS NOT NULL FOR UPDATE",
          [id],
        )
      ).rows[0];
      if (!previous) throw new Error("COUPON_NOT_FOUND");
      if (previous.weekly_period_start === null) throw new Error("COUPON_NOT_CALENDAR_CAMPAIGN");
      if (previous.version !== input.version) throw new Error("COUPON_VERSION_CONFLICT");
      const at = new Date();
      await tx.query(
        "UPDATE coupons SET active=false,updated_by_admin_id=$2,updated_at=$3,version=version+1 WHERE id=$1",
        [id, actorId, at],
      );
      const after = (await tx.query<Campaign>("SELECT * FROM coupons WHERE id=$1", [id])).rows[0]!;
      await tx.query(
        `INSERT INTO coupon_campaign_audit(id,coupon_id,admin_id,reason,"before","after",created_at) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)`,
        [
          randomUUID(),
          id,
          actorId,
          input.reason,
          JSON.stringify(previous),
          JSON.stringify(after),
          at,
        ],
      );
      await recordAdminAuditEvent(tx, {
        targetId: id,
        before: previous,
        after: { ...after, reason: input.reason },
      });
      return after;
    });
  }
  private async persist(input: PersistInput, actorId: string, freeApproved: boolean, id?: string) {
    return withTransaction(this.database.pool, async (tx) => {
      const previous = id
        ? (await tx.query<Campaign>("SELECT * FROM coupons WHERE id=$1 FOR UPDATE", [id])).rows[0]
        : null;
      if (id && !previous) throw new Error("COUPON_NOT_FOUND");
      if (previous && previous.code_normalized !== input.code.toUpperCase())
        throw new Error("COUPON_CODE_IMMUTABLE");
      // A calendar campaign is history: a rolling write can neither edit nor convert it.
      if (previous && previous.weekly_period_start !== null)
        throw new Error("COUPON_PERIOD_IMMUTABLE");
      if (!previous && new Date(input.expiresAt) <= new Date())
        throw new Error("COUPON_WINDOW_ELAPSED");
      if (previous && input.version !== previous.version)
        throw new Error("COUPON_VERSION_CONFLICT");
      if (
        previous &&
        input.globalUsageLimit !== null &&
        BigInt(input.globalUsageLimit) < BigInt(previous.usage_count)
      )
        throw new Error("COUPON_LIMIT_BELOW_USAGE");
      if (previous) {
        const reserved = (
          await tx.query<{ held: string; spent: string }>(
            "SELECT count(*) FILTER(WHERE state='HELD')::text held,COALESCE(sum(discount_amount) FILTER(WHERE state<>'RELEASED'),0)::text spent FROM coupon_reservations WHERE coupon_id=$1",
            [previous.id],
          )
        ).rows[0]!;
        if (
          input.globalUsageLimit !== null &&
          BigInt(input.globalUsageLimit) < BigInt(previous.usage_count) + BigInt(reserved.held)
        )
          throw new Error("COUPON_LIMIT_BELOW_RESERVED");
        if (input.budget !== null && decimalFromString(input.budget).lt(reserved.spent))
          throw new Error("COUPON_BUDGET_BELOW_RESERVED");
      }
      const products = (
        await tx.query<{ id: string; account_size: string; base_price: string }>(
          `SELECT p.id,p.account_size,p.base_price FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.status='ACTIVE' AND m.status='ACTIVE' AND p.billing_kind='WEEKLY' AND p.challenge_type='ONE_STEP' FOR SHARE OF p,m`,
          [],
        )
      ).rows;
      if (
        !products.length ||
        input.terms.productIds.some((id) => !products.some((p) => p.id === id)) ||
        input.terms.accountSizes.some(
          (v) => !products.some((p) => decimalFromString(p.account_size).eq(v)),
        )
      )
        throw new Error("COUPON_PRODUCT_NOT_ELIGIBLE");
      const selected = products.filter(
        (p) =>
          (input.terms.allActiveProducts || input.terms.productIds.includes(p.id)) &&
          (!input.terms.accountSizes.length ||
            input.terms.accountSizes.some((v) => decimalFromString(v).eq(p.account_size))),
      );
      if (!selected.length) throw new Error("COUPON_PRODUCT_NOT_ELIGIBLE");
      const couldBeFree = selected.some(
        (p) =>
          calculateCouponPricing(
            // A rolling invoice is priced from the approved catalog (one week is the smallest invoice).
            approvedUnitPrice("ONE_STEP", p.account_size),
            input.discountType,
            input.discountValue,
          ).finalAmount === "0.00000000",
      );
      if (couldBeFree && !freeApproved) throw new Error("COUPON_FREE_GRANT_APPROVAL_REQUIRED");
      if (input.terms.customerIds.length) {
        const allowed = await tx.query("SELECT id FROM users WHERE id=ANY($1::uuid[])", [
          input.terms.customerIds,
        ]);
        if (allowed.rowCount !== new Set(input.terms.customerIds).size)
          throw new Error("COUPON_CUSTOMER_NOT_FOUND");
      }
      const couponId = id ?? randomUUID(),
        at = new Date();
      const values = [
        couponId,
        input.code.toUpperCase(),
        input.code,
        input.discountType,
        input.discountValue,
        input.active,
        input.startsAt,
        input.expiresAt,
        input.globalUsageLimit,
        actorId,
        at,
        input.campaignName,
        input.description,
        input.draft,
        JSON.stringify(input.terms),
        input.budget,
        freeApproved ? actorId : null,
        input.weeklyPeriodStart,
      ];
      try {
        if (previous)
          await tx.query(
            `UPDATE coupons SET code_normalized=$2,code_display=$3,discount_type=$4,discount_value=$5,active=$6,starts_at=$7,expires_at=$8,global_usage_limit=$9,updated_by_admin_id=$10,updated_at=$11,campaign_name=$12,description=$13,draft=$14,terms=$15::jsonb,budget=$16,free_grant_approved_by=$17,weekly_period_start=$18,version=version+1 WHERE id=$1`,
            values,
          );
        else
          await tx.query(
            `INSERT INTO coupons(id,code_normalized,code_display,discount_type,discount_value,active,starts_at,expires_at,global_usage_limit,created_by_admin_id,updated_by_admin_id,created_at,updated_at,campaign_name,description,draft,terms,budget,free_grant_approved_by,weekly_period_start,reuse_policy) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,'ONE_TIME_PER_USER')`,
            values,
          );
      } catch (error) {
        if ((error as { code?: string }).code === "23505")
          throw new Error("COUPON_CODE_EXISTS", { cause: error });
        throw error;
      }
      const after = (await tx.query<Campaign>("SELECT * FROM coupons WHERE id=$1", [couponId]))
        .rows[0]!;
      await tx.query(
        `INSERT INTO coupon_campaign_audit(id,coupon_id,admin_id,reason,"before","after",created_at) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)`,
        [
          randomUUID(),
          couponId,
          actorId,
          input.reason,
          previous ? JSON.stringify(previous) : null,
          JSON.stringify(after),
          at,
        ],
      );
      await recordAdminAuditEvent(tx, {
        targetId: couponId,
        before: previous ?? null,
        after: { ...after, reason: input.reason },
      });
      return after;
    });
  }
  async list(input: { page: number; search: string; state?: string | undefined }) {
    const cte = `WITH amounts AS (SELECT c.*,
      (c.usage_count+(SELECT count(*) FROM coupon_reservations r WHERE r.coupon_id=c.id AND r.state='HELD'))::text capacity_used,
      COALESCE((SELECT sum(r.discount_amount) FROM coupon_reservations r WHERE r.coupon_id=c.id AND r.state<>'RELEASED'),0)::text budget_used,
      COALESCE((SELECT sum(r.discount_amount) FROM coupon_reservations r WHERE r.coupon_id=c.id AND r.state='REDEEMED'),0)::text discounted
      FROM coupons c WHERE c.terms IS NOT NULL AND (c.code_normalized ILIKE $1 OR c.campaign_name ILIKE $1)),
      states AS (SELECT a.*, CASE WHEN draft THEN 'DRAFT' WHEN NOT active THEN 'INACTIVE'
        WHEN expires_at<=CURRENT_TIMESTAMP THEN 'EXPIRED' WHEN starts_at>CURRENT_TIMESTAMP THEN 'SCHEDULED'
        WHEN capacity_used::bigint>=global_usage_limit OR budget_used::numeric>=budget THEN 'EXHAUSTED' ELSE 'ACTIVE' END state FROM amounts a)
      `;
    const params = ["%" + input.search + "%", input.state ?? null];
    const [list, count] = await Promise.all([
      this.database.query<Campaign>(
        cte +
          `SELECT * FROM states WHERE ($2::text IS NULL OR state=$2) ORDER BY created_at DESC,id LIMIT 25 OFFSET $3`,
        [...params, input.page * 25],
      ),
      this.database.query<{ n: string }>(
        cte + `SELECT count(*)::text n FROM states WHERE ($2::text IS NULL OR state=$2)`,
        params,
      ),
    ]);
    const total = Number(count.rows[0]!.n);
    return {
      items: list.rows,
      page: input.page,
      total,
      nextPage: total > (input.page + 1) * 25 ? input.page + 1 : null,
    };
  }
  async detail(id: string) {
    const campaign = (
      await this.database.query<Campaign>(
        "SELECT * FROM coupons WHERE id=$1 AND terms IS NOT NULL",
        [id],
      )
    ).rows[0];
    if (!campaign) throw new Error("COUPON_NOT_FOUND");
    const stats = (
      await this.database.query(
        `SELECT count(*) FILTER(WHERE r.state='HELD')::text pending,count(*) FILTER(WHERE r.state='RELEASED')::text released,count(*) FILTER(WHERE r.state='REDEEMED')::text redeemed,COALESCE(sum(r.discount_amount) FILTER(WHERE r.state='REDEEMED'),0)::text discounted,COALESCE(sum(r.final_amount) FILTER(WHERE p.status='CONFIRMED'),0)::text cash,count(g.id)::text free_grants,count(g.id) FILTER(WHERE o.purpose='SUBSCRIPTION_PURCHASE')::text free_evaluation_grants,count(*) FILTER(WHERE p.status='FAILED')::text failed_invoices,count(*) FILTER(WHERE p.status='EXPIRED')::text expired_invoices FROM coupon_reservations r JOIN billing_obligations o ON o.id=r.obligation_id LEFT JOIN coupon_billing_redemptions d ON d.reservation_id=r.id LEFT JOIN payments p ON p.billing_obligation_id=r.obligation_id LEFT JOIN coupon_grants g ON g.id=d.grant_id WHERE r.coupon_id=$1`,
        [id],
      )
    ).rows[0];
    const pending = String(stats?.["pending"] ?? "0");
    const budgetUsed = (
      await this.database.query<{ v: string }>(
        "SELECT COALESCE(sum(discount_amount),0)::text v FROM coupon_reservations WHERE coupon_id=$1 AND state<>'RELEASED'",
        [id],
      )
    ).rows[0]!.v;
    return {
      campaign,
      state: campaignState(
        campaign,
        new Date(),
        (BigInt(campaign.usage_count) + BigInt(pending)).toString(),
        budgetUsed,
      ),
      stats,
    };
  }
  async history(id: string, kind: "audit" | "redemptions", page = 0) {
    await this.detail(id);
    return kind === "audit"
      ? (
          await this.database.query(
            "SELECT * FROM coupon_campaign_audit WHERE coupon_id=$1 ORDER BY created_at DESC LIMIT 25 OFFSET $2",
            [id, page * 25],
          )
        ).rows
      : (
          await this.database.query(
            `SELECT r.*,d.payment_id,d.grant_id,d.redeemed_at FROM coupon_reservations r LEFT JOIN coupon_billing_redemptions d ON d.reservation_id=r.id WHERE r.coupon_id=$1 ORDER BY r.created_at DESC LIMIT 25 OFFSET $2`,
            [id, page * 25],
          )
        ).rows;
  }
}
