import "reflect-metadata";
import { MODULE_METADATA, PATH_METADATA, METHOD_METADATA } from "@nestjs/common/constants.js";
import { RequestMethod } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { AppModule } from "../../app.module.js";
import { ADMIN_AUDIT_EXEMPT_METADATA, ADMIN_AUDIT_METADATA } from "./admin-audit.decorators.js";

type Constructor = abstract new (...args: never[]) => object;

function collectControllers(root: Constructor): Constructor[] {
  const seen = new Set<unknown>();
  const controllers: Constructor[] = [];
  const visit = (module: unknown): void => {
    const target = (module as { module?: unknown }).module ?? module;
    if (seen.has(target) || typeof target !== "function") return;
    seen.add(target);
    for (const controller of (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, target) ??
      []) as Constructor[])
      controllers.push(controller);
    for (const imported of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, target) ??
      []) as unknown[])
      visit(imported);
  };
  visit(root);
  return controllers;
}

const MUTATING: ReadonlySet<RequestMethod> = new Set([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

function first(path: unknown): string {
  const value = Array.isArray(path) ? String(path[0] ?? "") : typeof path === "string" ? path : "";
  return value.replace(/^\/+|\/+$/g, "");
}

interface Handler {
  readonly handler: string;
  readonly route: string;
  readonly classification: string;
}

function adminSupportMutations(): Handler[] {
  const handlers: Handler[] = [];
  for (const controller of collectControllers(AppModule)) {
    const base = first(Reflect.getMetadata(PATH_METADATA, controller));
    const prototype = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const method = prototype[name];
      if (name === "constructor" || typeof method !== "function") continue;
      const verb = Reflect.getMetadata(METHOD_METADATA, method) as RequestMethod | undefined;
      if (verb === undefined || !MUTATING.has(verb)) continue;
      const path = [base, first(Reflect.getMetadata(PATH_METADATA, method))]
        .filter((part) => part !== "")
        .join("/");
      if (!/^(admin|support-agent)(\/|$)/.test(path)) continue;
      const audit = Reflect.getMetadata(ADMIN_AUDIT_METADATA, method) as
        { action: string; targetType: string } | undefined;
      const exempt = Reflect.getMetadata(ADMIN_AUDIT_EXEMPT_METADATA, method) as string | undefined;
      handlers.push({
        handler: `${controller.name}.${name}`,
        route: `${RequestMethod[verb]} /${path}`,
        classification:
          audit !== undefined && exempt !== undefined
            ? "CONFLICT"
            : audit !== undefined
              ? `AUDITED ${audit.action} ${audit.targetType}`
              : exempt !== undefined
                ? "EXEMPT"
                : "UNCLASSIFIED",
      });
    }
  }
  return handlers.sort((a, b) => a.route.localeCompare(b.route));
}

// O-02: every administrative/support mutation is classified. A new handler under admin/* or
// support-agent/* that is neither @AdminAudit nor @AdminAuditExempt fails this test; the pinned
// list below must then be updated deliberately in the same change. The 15 AdminAffiliateConfigController
// mutations and the gated AdminSubscriptionPriceController.publish are pinned here since Phase 8
// registered their modules; the Phase 9 cutover merged the five mutations of the then-staged
// controllers (Admin withdrawal decision and attempt, held-receipt release, rolling coupon create
// and update; rolling-cutover-composition.test.ts also pins them).
const PINNED_AUDITED_AND_EXEMPT = [
  "DELETE /admin/auth/sessions/:sessionId | AdminAuthController.revokeSession | AUDITED ADMIN_SESSION_REVOKE ADMIN_SESSION",
  "DELETE /admin/policies/:id | AdminPolicyApiController.discard | AUDITED POLICY_DRAFT_DISCARD POLICY_DOCUMENT",
  "DELETE /support-agent/auth/sessions/:sessionId | SupportAuthController.revokeSession | AUDITED SUPPORT_SESSION_REVOKE SUPPORT_SESSION",
  "PATCH /admin/admin-users/:id/access | AdminGovernanceController.changeAccess | AUDITED ADMIN_USER_CHANGE_ACCESS ADMIN_IDENTITY",
  "PATCH /admin/competitions/:competitionId | AdminCompetitionsController.update | AUDITED COMPETITION_UPDATE COMPETITION",
  "PATCH /admin/coupons/:id | AdminCouponController.edit | AUDITED COUPON_UPDATE COUPON",
  "PATCH /admin/inventory/windows/:id | AdminInventoryApiController.update | AUDITED INVENTORY_WINDOW_UPDATE INVENTORY_WINDOW",
  "POST /admin/accounts/:id/boundary-days/:day/release | BoundaryDayReleaseController.release | AUDITED RISK_BOUNDARY_DAY_RELEASE TRADING_ACCOUNT",
  "POST /admin/accounts/:id/deletion-preview | AccountOperationsController.deletionPreview | AUDITED ACCOUNT_DELETION_PREVIEW TRADING_ACCOUNT",
  "POST /admin/accounts/:id/lock | AccountOperationsController.lock | AUDITED ACCOUNT_LOCK TRADING_ACCOUNT",
  "POST /admin/accounts/:id/unlock | AccountOperationsController.unlock | AUDITED ACCOUNT_UNLOCK TRADING_ACCOUNT",
  "POST /admin/admin-users | AdminGovernanceController.createAdmin | AUDITED ADMIN_USER_CREATE ADMIN_IDENTITY",
  "POST /admin/admin-users/:id/disable | AdminGovernanceController.disable | AUDITED ADMIN_USER_DISABLE ADMIN_IDENTITY",
  "POST /admin/admin-users/:id/enable | AdminGovernanceController.enable | AUDITED ADMIN_USER_ENABLE ADMIN_IDENTITY",
  "POST /admin/admin-users/:id/revoke-sessions | AdminGovernanceController.revokeSessions | AUDITED ADMIN_USER_REVOKE_SESSIONS ADMIN_IDENTITY",
  "POST /admin/auth/login | AdminAuthController.login | EXEMPT",
  "POST /admin/auth/logout | AdminAuthController.logout | AUDITED ADMIN_SESSION_LOGOUT ADMIN_SESSION",
  "POST /admin/auth/logout-all | AdminAuthController.logoutAll | EXEMPT",
  "POST /admin/auth/reauth | AdminAuthController.reauthenticate | EXEMPT",
  "POST /admin/auth/refresh | AdminAuthController.refresh | EXEMPT",
  "POST /admin/auth/verify-2fa | AdminAuthController.verifySecondFactor | EXEMPT",
  "POST /admin/billing/schedules | AdminBillingController.schedule | AUDITED MARKET_SCHEDULE_CREATE INSTRUMENT_SESSION_SCHEDULE",
  "POST /admin/break-glass/accounts/:id/balance-preview | AdminGovernanceController.previewBalance | EXEMPT",
  "POST /admin/break-glass/accounts/:id/force-balance | AdminGovernanceController.forceSetBalance | AUDITED FORCE_SET_BALANCE TRADING_ACCOUNT",
  "POST /admin/break-glass/activate | AdminGovernanceController.activateBreakGlass | AUDITED BREAK_GLASS_ACTIVATE BREAK_GLASS_SESSION",
  "POST /admin/break-glass/order-halt | AdminGovernanceController.changeGlobalOrderHalt | AUDITED GLOBAL_ORDER_HALT_CHANGE GLOBAL_ORDER_HALT",
  "POST /admin/break-glass/revoke | AdminGovernanceController.revokeBreakGlass | AUDITED BREAK_GLASS_REVOKE BREAK_GLASS_SESSION",
  "POST /admin/challenge-reviews/:attemptId/decision | AdminChallengeReviewController.decide | AUDITED CHALLENGE_REVIEW_DECIDE CHALLENGE_PHASE_ATTEMPT",
  "POST /admin/challenge-reviews/:attemptId/reconciliation/resolve | AdminQualificationResolveController.resolve | AUDITED EVALUATION_RECONCILIATION_RESOLVE CHALLENGE_PHASE_ATTEMPT",
  "POST /admin/competitions | AdminCompetitionsController.create | AUDITED COMPETITION_CREATE COMPETITION",
  "POST /admin/competitions/:competitionId/actions/:action | AdminCompetitionsController.action | AUDITED COMPETITION_ACTION COMPETITION",
  "POST /admin/competitions/:competitionId/cancel | AdminCompetitionsController.cancel | AUDITED COMPETITION_CANCEL COMPETITION",
  "POST /admin/competitions/:competitionId/entries/:entryId/correct | AdminCompetitionsController.correct | AUDITED COMPETITION_ENTRY_CORRECT COMPETITION_ENTRY",
  "POST /admin/competitions/:competitionId/entries/:entryId/disqualify | AdminCompetitionsController.disqualify | AUDITED COMPETITION_ENTRY_DISQUALIFY COMPETITION_ENTRY",
  "POST /admin/competitions/:competitionId/open-registration | AdminCompetitionsController.openRegistration | AUDITED COMPETITION_OPEN_REGISTRATION COMPETITION",
  "POST /admin/competitions/:competitionId/test-participants | AdminCompetitionsController.createTestParticipant | AUDITED COMPETITION_TEST_PARTICIPANT_CREATE COMPETITION",
  "POST /admin/coupons | AdminCouponController.create | AUDITED COUPON_CREATE COUPON",
  "POST /admin/coupons/:id/activate | AdminCouponController.activate | AUDITED COUPON_ACTIVATE COUPON",
  "POST /admin/coupons/:id/deactivate | AdminCouponController.deactivate | AUDITED COUPON_DEACTIVATE COUPON",
  "POST /admin/coupons/:id/duplicate | AdminCouponController.duplicate | AUDITED COUPON_DUPLICATE COUPON",
  "POST /admin/coupons/estimate | AdminCouponController.estimate | EXEMPT",
  "POST /admin/funded/:id/activate | AdminUniversalFundedController.activate | AUDITED FUNDED_ACCOUNT_ACTIVATE FUNDED_ACCOUNT",
  "POST /admin/governance | AdminGovernanceController.requestGovernance | AUDITED GOVERNANCE_REQUEST GOVERNANCE_REQUEST",
  "POST /admin/governance/:id/decision | AdminGovernanceController.decideGovernance | AUDITED GOVERNANCE_DECIDE GOVERNANCE_REQUEST",
  "POST /admin/inventory/windows | AdminInventoryApiController.create | AUDITED INVENTORY_WINDOW_CREATE INVENTORY_WINDOW",
  "POST /admin/invitations/complete | AdminGovernanceController.completeInvitation | AUDITED ADMIN_INVITATION_COMPLETE ADMIN_INVITATION",
  "POST /admin/invitations/setup | AdminGovernanceController.setupInvitation | AUDITED ADMIN_INVITATION_TOTP_ENROLLMENT_START ADMIN_INVITATION",
  "POST /admin/kyc/:caseId/decision | AdminKycApiController.decide | AUDITED KYC_DECIDE KYC_CASE",
  "POST /admin/kyc/:caseId/screening | AdminKycApiController.recordScreening | AUDITED KYC_SCREENING_RECORD KYC_CASE",
  "POST /admin/kyc/:caseId/start-review | AdminKycApiController.start | AUDITED KYC_START_REVIEW KYC_CASE",
  "POST /admin/kyc/documents/:documentId/access | AdminKycApiController.issueAccess | AUDITED KYC_DOCUMENT_ACCESS_ISSUE KYC_DOCUMENT",
  "POST /admin/news-calendar/:week/publish | NewsCalendarController.publish | AUDITED NEWS_CALENDAR_PUBLISH NEWS_CALENDAR_WEEK",
  "POST /admin/news-calendar/draft | NewsCalendarController.save | AUDITED NEWS_CALENDAR_DRAFT_SAVE NEWS_CALENDAR_WEEK",
  "POST /admin/payments/:paymentId/manual-inventory-fulfill | AdminPaymentApiController.fulfillManualInventoryReview | AUDITED PAYMENT_MANUAL_INVENTORY_FULFILL PAYMENT",
  "POST /admin/payments/:paymentId/manual-review | AdminPaymentApiController.manualReview | AUDITED PAYMENT_KEEP_IN_MANUAL_REVIEW PAYMENT",
  "POST /admin/payments/:paymentId/reconcile | AdminPaymentApiController.reconcile | AUDITED PAYMENT_RECONCILE PAYMENT",
  "POST /admin/payments/:paymentId/retry-fulfillment | AdminPaymentApiController.retryFulfillment | AUDITED PAYMENT_RETRY_FULFILLMENT PAYMENT",
  "POST /admin/payouts/:payoutId/paid | AdminPayoutApiController.paid | AUDITED PAYOUT_MARK_PAID PAYOUT",
  "POST /admin/payouts/:payoutId/proceed | AdminPayoutApiController.proceed | AUDITED PAYOUT_PROCEED PAYOUT",
  "POST /admin/payouts/:payoutId/reconciliation/resolve | AdminPayoutReconciliationController.resolve | AUDITED PAYOUT_RECONCILIATION_RESOLVE PAYOUT",
  "POST /admin/payouts/:payoutId/transition | AdminPayoutApiController.transition | AUDITED PAYOUT_TRANSITION PAYOUT",
  "POST /admin/payouts/competition-prizes/:payoutId/paid | AdminPayoutApiController.competitionPrizePaid | AUDITED COMPETITION_PRIZE_PAYOUT_MARK_PAID PAYOUT",
  "POST /admin/payouts/competition-prizes/:payoutId/transition | AdminPayoutApiController.transitionCompetitionPrize | AUDITED COMPETITION_PRIZE_PAYOUT_TRANSITION PAYOUT",
  "POST /admin/policies | AdminPolicyApiController.createDraft | AUDITED POLICY_DRAFT_CREATE POLICY_DOCUMENT",
  "POST /admin/policies/:id/publish | AdminPolicyApiController.publish | AUDITED POLICY_PUBLISH POLICY_DOCUMENT",
  "POST /admin/privacy/erasures | AdminPrivacyController.requestErasure | AUDITED PRIVACY_ERASURE_REQUEST DATA_ERASURE_REQUEST",
  "POST /admin/privacy/erasures/:requestId/execute | AdminPrivacyController.execute | AUDITED PRIVACY_ERASURE_EXECUTE DATA_ERASURE_REQUEST",
  "POST /admin/privacy/erasures/:requestId/review | AdminPrivacyController.review | AUDITED PRIVACY_ERASURE_REVIEW DATA_ERASURE_REQUEST",
  "POST /admin/risk-flags/:id/review | RiskFlagsController.review | AUDITED RISK_FLAG_REVIEW RISK_FLAG",
  "POST /admin/risk-holds/:id/resolve | RiskHoldsController.resolve | AUDITED RISK_HOLD_RESOLVE ACCOUNT_RISK_HOLD",
  "POST /admin/users/:id/logout-all | AdminUsersController.logoutAll | AUDITED USER_LOGOUT_ALL USER",
  "POST /admin/users/:id/reactivate | AdminUsersController.reactivate | AUDITED USER_REACTIVATE USER",
  "POST /admin/users/:id/suspend | AdminUsersController.suspend | AUDITED USER_SUSPEND USER",
  "POST /admin/users/search | AdminUsersController.search | EXEMPT",
  "POST /support-agent/auth/login | SupportAuthController.login | EXEMPT",
  "POST /support-agent/auth/logout | SupportAuthController.logout | AUDITED SUPPORT_SESSION_LOGOUT SUPPORT_SESSION",
  "POST /support-agent/auth/logout-all | SupportAuthController.logoutAll | EXEMPT",
  "POST /support-agent/auth/refresh | SupportAuthController.refresh | EXEMPT",
  "POST /support-agent/tickets/:id/claim | SupportAgentController.claim | AUDITED SUPPORT_TICKET_CLAIM SUPPORT_TICKET",
  "POST /support-agent/tickets/:id/escalate | SupportAgentController.escalate | AUDITED SUPPORT_TICKET_ESCALATE SUPPORT_TICKET",
  "POST /support-agent/tickets/:id/internal-notes | SupportAgentController.internalNote | AUDITED SUPPORT_TICKET_INTERNAL_NOTE SUPPORT_TICKET",
  "POST /support-agent/tickets/:id/messages | SupportAgentController.message | AUDITED SUPPORT_TICKET_REPLY SUPPORT_TICKET",
  "POST /support-agent/tickets/:id/release | SupportAgentController.release | AUDITED SUPPORT_TICKET_RELEASE SUPPORT_TICKET",
  "POST /support-agent/tickets/:id/reopen | SupportAgentController.reopen | AUDITED SUPPORT_TICKET_REOPEN SUPPORT_TICKET",
  "POST /support-agent/tickets/:id/resolve | SupportAgentController.resolve | AUDITED SUPPORT_TICKET_RESOLVE SUPPORT_TICKET",
  "POST /support-agent/tickets/:id/transfer | SupportAgentController.transfer | AUDITED SUPPORT_TICKET_CHANGE_OWNER SUPPORT_TICKET",
  "POST /support-agent/tickets/search | SupportAgentController.search | EXEMPT",
  "PATCH /admin/affiliate-discounts/drafts/:id | AdminAffiliateConfigController.updateGlobalDiscountDraft | AUDITED AFFILIATE_DISCOUNT_DRAFT_UPDATE AFFILIATE_DISCOUNT",
  "PATCH /admin/affiliates/category-policy/drafts/:id | AdminAffiliateConfigController.updateCategoryPolicyDraft | AUDITED AFFILIATE_CATEGORY_POLICY_DRAFT_UPDATE CATEGORY_POLICY",
  "PATCH /admin/affiliates/codes/:codeId/discount-settings/drafts/:id | AdminAffiliateConfigController.updateCodeDiscountDraft | AUDITED AFFILIATE_CODE_DISCOUNT_DRAFT_UPDATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/:id/activate | AdminAffiliateConfigController.activateGlobalDiscount | AUDITED AFFILIATE_DISCOUNT_ACTIVATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/:id/disable | AdminAffiliateConfigController.disableGlobalDiscount | AUDITED AFFILIATE_DISCOUNT_DISABLE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/drafts | AdminAffiliateConfigController.createGlobalDiscountDraft | AUDITED AFFILIATE_DISCOUNT_DRAFT_CREATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/preview | AdminAffiliateConfigController.previewGlobalDiscount | AUDITED AFFILIATE_DISCOUNT_PREVIEW AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/category-policy/:id/activate | AdminAffiliateConfigController.activateCategoryPolicy | AUDITED AFFILIATE_CATEGORY_POLICY_ACTIVATE CATEGORY_POLICY",
  "POST /admin/affiliates/category-policy/drafts | AdminAffiliateConfigController.createCategoryPolicyDraft | AUDITED AFFILIATE_CATEGORY_POLICY_DRAFT_CREATE CATEGORY_POLICY",
  "POST /admin/affiliates/category-policy/preview | AdminAffiliateConfigController.previewCategoryPolicy | AUDITED AFFILIATE_CATEGORY_POLICY_PREVIEW CATEGORY_POLICY",
  "POST /admin/affiliates/codes/:codeId/discount-settings/:id/activate | AdminAffiliateConfigController.activateCodeDiscount | AUDITED AFFILIATE_CODE_DISCOUNT_ACTIVATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/codes/:codeId/discount-settings/:id/disable | AdminAffiliateConfigController.disableCodeDiscount | AUDITED AFFILIATE_CODE_DISCOUNT_DISABLE AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/codes/:codeId/discount-settings/drafts | AdminAffiliateConfigController.createCodeDiscountDraft | AUDITED AFFILIATE_CODE_DISCOUNT_DRAFT_CREATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/codes/:codeId/discount-settings/preview | AdminAffiliateConfigController.previewCodeDiscount | AUDITED AFFILIATE_CODE_DISCOUNT_PREVIEW AFFILIATE_DISCOUNT",
  "POST /admin/billing/prices | AdminSubscriptionPriceController.publish | AUDITED SUBSCRIPTION_PRICE_PUBLISH SUBSCRIPTION_PRICE",
  "PUT /admin/affiliates/codes/:codeId/commission-settings | AdminAffiliateConfigController.setCommission | AUDITED AFFILIATE_COMMISSION_OVERRIDE_SET AFFILIATE_CODE",
  "POST /admin/affiliates/withdrawals/:id/attempts | AdminAffiliateController.recordWithdrawalAttempt | AUDITED AFFILIATE_WITHDRAWAL_ATTEMPT_RECORD AFFILIATE_WITHDRAWAL",
  "POST /admin/affiliates/withdrawals/:id/decision | AdminAffiliateController.decideWithdrawal | AUDITED AFFILIATE_WITHDRAWAL_DECIDE AFFILIATE_WITHDRAWAL",
  "POST /admin/billing/obligations/:id/release-held-receipt | AdminRollingBillingController.releaseHeldReceipt | AUDITED BILLING_HELD_RECEIPT_RELEASE BILLING_OBLIGATION",
  "PATCH /admin/coupons/rolling/:id | AdminRollingCouponController.edit | AUDITED COUPON_ROLLING_UPDATE COUPON",
  "POST /admin/coupons/rolling | AdminRollingCouponController.create | AUDITED COUPON_ROLLING_CREATE COUPON",
].sort();

describe("admin/support mutation audit coverage (O-02)", () => {
  const handlers = adminSupportMutations();

  it("classifies every admin and support-agent mutation handler as audited or explicitly exempt", () => {
    expect(handlers.filter((h) => h.classification === "UNCLASSIFIED")).toEqual([]);
    expect(handlers.filter((h) => h.classification === "CONFLICT")).toEqual([]);
  });

  it("pins the complete handler inventory so a new or changed handler must be reviewed", () => {
    expect(handlers.map((h) => `${h.route} | ${h.handler} | ${h.classification}`).sort()).toEqual(
      PINNED_AUDITED_AND_EXEMPT,
    );
  });

  it("keeps exemptions few and every one justified with a reason", () => {
    const exempt = handlers.filter((h) => h.classification === "EXEMPT");
    expect(exempt.length).toBeLessThanOrEqual(12);
  });
});
