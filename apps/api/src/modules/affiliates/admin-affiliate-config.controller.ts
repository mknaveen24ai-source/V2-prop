/**
 * Admin affiliate CONFIGURATION API (PV-ROLLING-MODEL-002 Phase 8 split of the combined controller;
 * design 5.3; spec 18.4 to 18.6).
 *
 * Routes: affiliate directory/profile/codes, code commission settings (ordinary override 0..100),
 * D10 global and per-code discount drafts/preview/activate/disable, D18 category policy
 * drafts/preview/activate/history and the pricing preview. NOTHING in this controller reaches a
 * withdrawal, a trader balance or a finance dispatch: the withdrawal reads, decisions and attempt
 * recording stay in the separately staged `AdminAffiliateController`, and the own-account
 * withdrawal controller stays staged until Phase 9. `AdminAffiliateConfigModule` composes only the
 * services this controller injects (no withdrawal service).
 *
 * Every mutation follows the order documented in `admin-affiliate-guards.ts`. Previews are
 * read-only and audited. Wallet addresses never appear in a response.
 */
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { z } from "zod";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AdminAuthService } from "../auth/admin/index.js";
import { adminAffiliateLedgerQuerySchema } from "@propfirm/contracts/admin-operations";
import { AdminAffiliateReadService, decodeLedgerCursor } from "./admin-affiliate-read-service.js";
import {
  AdminAffiliateGuardedController,
  notFound,
  uuid,
  type HttpRequest,
} from "./admin-affiliate-guards.js";
import {
  AffiliateCategoryPolicyService,
  type CategoryPolicyValues,
} from "./affiliate-category-policy-service.js";
import {
  AffiliateDiscountService,
  type DiscountFields,
  type DiscountScope,
} from "./affiliate-discount-service.js";
import { toHttpError } from "./affiliate-http-errors.js";
import { AffiliateOverrideService } from "./affiliate-override-service.js";
import { AffiliatePricingService } from "./affiliate-pricing-service.js";
import {
  activationSchema,
  categoryPolicyDraftSchema,
  categoryPolicyPatchSchema,
  commissionSettingsSchema,
  directoryQuerySchema,
  discountDraftPatchSchema,
  discountDraftSchema,
  disableSchema,
  draftReferenceSchema,
  pricingPreviewQuerySchema,
  type ActivationInput,
  type CategoryPolicyDraftInput,
  type CategoryPolicyPatchInput,
  type CommissionSettingsInput,
  type DirectoryQuery,
  type DiscountDraftInput,
  type DiscountDraftPatchInput,
  type DisableInput,
  type DraftReferenceInput,
  type PricingPreviewQuery,
} from "./affiliate.schemas.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

const LEDGER_QUERY = adminAffiliateLedgerQuerySchema.refine(
  (query) => query.cursor === undefined || decodeLedgerCursor(query.cursor) !== null,
  { path: ["cursor"], message: "cursor is not valid" },
);
type LedgerQuery = z.output<typeof adminAffiliateLedgerQuerySchema>;

function discountFieldsOf(fields: DiscountDraftInput["fields"]): DiscountFields {
  // The schema's optional keys are `T | undefined`; the service type forbids explicit undefined.
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;
  return out;
}

@AdminRoute()
@Controller("admin")
export class AdminAffiliateConfigController extends AdminAffiliateGuardedController {
  constructor(
    @Inject(AdminAuthService) auth: AdminAuthService,
    @Inject(RuntimeClients) clients: RuntimeClients,
    @Inject(AdminAffiliateReadService) private readonly reads: AdminAffiliateReadService,
    @Inject(AffiliateOverrideService) private readonly overrides: AffiliateOverrideService,
    @Inject(AffiliateDiscountService) private readonly discounts: AffiliateDiscountService,
    @Inject(AffiliateCategoryPolicyService)
    private readonly policies: AffiliateCategoryPolicyService,
    @Inject(AffiliatePricingService) private readonly pricing: AffiliatePricingService,
  ) {
    super(auth, clients);
  }

  private async assertDiscountInScope(
    id: string,
    scope: DiscountScope,
    codeId: string | null,
  ): Promise<void> {
    const version = await this.discounts.get(id);
    if (
      version === null ||
      version.scope !== scope ||
      (scope === "CODE" && version.affiliateCodeId !== codeId)
    )
      throw notFound("AFFILIATE_DISCOUNT_NOT_FOUND");
  }

  private async assertCode(codeId: string): Promise<void> {
    if ((await this.reads.code(codeId)) === null) throw notFound("AFFILIATE_CODE_NOT_FOUND");
  }

  // ------------------------------------------------------------------ reads

  @Get("affiliates")
  directory(
    @Query(new ZodValidationPipe(directoryQuerySchema)) query: DirectoryQuery,
    @Req() request: HttpRequest,
  ) {
    return this.read(request, "AFFILIATES_READ", () => this.reads.directory(query.limit));
  }

  @Get("affiliates/codes")
  codeList(
    @Query(new ZodValidationPipe(directoryQuerySchema)) query: DirectoryQuery,
    @Req() request: HttpRequest,
  ) {
    return this.read(request, "AFFILIATES_READ", () => this.reads.codes(query.limit));
  }

  @Get("affiliates/codes/:codeId/commission-settings")
  commissionSettings(@Param("codeId", uuid) codeId: string, @Req() request: HttpRequest) {
    return this.read(request, "AFFILIATES_READ", async () => {
      const settings = await this.reads.commissionSettings(codeId);
      if (settings === null) throw notFound("AFFILIATE_CODE_NOT_FOUND");
      return settings;
    });
  }

  @Get("affiliates/codes/:codeId/discount-settings")
  codeDiscounts(@Param("codeId", uuid) codeId: string, @Req() request: HttpRequest) {
    return this.read(request, "AFFILIATES_READ", async () => {
      await this.assertCode(codeId);
      return this.discounts.list("CODE", codeId);
    });
  }

  @Get("affiliates/category-policy")
  categoryPolicy(@Req() request: HttpRequest) {
    return this.read(request, "AFFILIATES_READ", async () => ({
      active: await this.policies.active(),
      versions: await this.policies.history(),
    }));
  }

  @Get("affiliates/category-policy/history")
  categoryPolicyHistory(@Req() request: HttpRequest) {
    return this.read(request, "AFFILIATES_READ", () => this.policies.history());
  }

  @Get("affiliates/:id")
  affiliate(@Param("id", uuid) id: string, @Req() request: HttpRequest) {
    return this.read(request, "AFFILIATES_READ", async () => {
      const found = await this.reads.affiliate(id);
      if (found === null) throw notFound("AFFILIATE_PROFILE_NOT_FOUND");
      return found;
    });
  }

  /** Immutable net-basis commission events, newest first, keyset paged. Read only. */
  @Get("affiliates/:id/ledger")
  ledger(
    @Param("id", uuid) id: string,
    @Query(new ZodValidationPipe(LEDGER_QUERY)) query: LedgerQuery,
    @Req() request: HttpRequest,
  ) {
    return this.read(request, "AFFILIATES_READ", async () => {
      const found = await this.reads.ledger(id, query.limit, query.cursor);
      if (found === null) throw notFound("AFFILIATE_PROFILE_NOT_FOUND");
      return found;
    });
  }

  @Get("affiliate-discounts")
  globalDiscounts(@Req() request: HttpRequest) {
    return this.read(request, "AFFILIATES_READ", () => this.discounts.list("GLOBAL", null));
  }

  @Get("affiliate-pricing/preview")
  pricingPreview(
    @Query(new ZodValidationPipe(pricingPreviewQuerySchema)) query: PricingPreviewQuery,
    @Req() request: HttpRequest,
  ) {
    return this.read(request, "AFFILIATES_READ", async () => {
      try {
        return await this.pricing.preview({
          plan: query.plan,
          size: query.size,
          weeks: query.weeks,
          purpose: query.purpose,
          affiliateCodeId: query.affiliateCodeId ?? null,
          now: new Date(),
        });
      } catch (error: unknown) {
        throw toHttpError(error);
      }
    });
  }

  // ------------------------------------------------------------------ override

  @Put("affiliates/codes/:codeId/commission-settings")
  @AdminAudit({
    action: "AFFILIATE_COMMISSION_OVERRIDE_SET",
    targetType: "AFFILIATE_CODE",
    targetParam: "codeId",
  })
  async setCommission(
    @Param("codeId", uuid) codeId: string,
    @Body(new ZodValidationPipe(commissionSettingsSchema)) body: CommissionSettingsInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_COMMISSION_MANAGE",
      reauthScope: "AFFILIATE_COMMISSION_CHANGE",
      idempotencyKey: key,
      reauthProof: proof,
      command: "commission-settings",
      fingerprint: { codeId, body },
      targetId: codeId,
      before: () => this.overrideSummary(codeId),
      after: { ratePct: body.ratePct, expectedVersion: body.expectedVersion, reason: body.reason },
      preflight: () => this.assertCode(codeId),
      execute: (actor) =>
        this.overrides.set(actor, {
          affiliateCodeId: codeId,
          ratePct: body.ratePct,
          reason: body.reason,
          expectedVersion: body.expectedVersion,
        }),
    });
  }

  private async overrideSummary(codeId: string) {
    try {
      const current = await this.overrides.current(codeId);
      return current === null
        ? { version: 0 }
        : { version: current.versionNumber, active: current.active, ratePct: current.ratePct };
    } catch {
      return { version: null };
    }
  }

  // ------------------------------------------------------------------ discounts (global)

  @Post("affiliate-discounts/drafts")
  @AdminAudit({ action: "AFFILIATE_DISCOUNT_DRAFT_CREATE", targetType: "AFFILIATE_DISCOUNT" })
  createGlobalDiscountDraft(
    @Body(new ZodValidationPipe(discountDraftSchema)) body: DiscountDraftInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountDraft(request, key, "GLOBAL", null, body);
  }

  @Patch("affiliate-discounts/drafts/:id")
  @AdminAudit({
    action: "AFFILIATE_DISCOUNT_DRAFT_UPDATE",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "id",
  })
  updateGlobalDiscountDraft(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(discountDraftPatchSchema)) body: DiscountDraftPatchInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountDraftUpdate(request, key, "GLOBAL", null, id, body);
  }

  @Post("affiliate-discounts/preview")
  @AdminAudit({ action: "AFFILIATE_DISCOUNT_PREVIEW", targetType: "AFFILIATE_DISCOUNT" })
  previewGlobalDiscount(
    @Body(new ZodValidationPipe(draftReferenceSchema)) body: DraftReferenceInput,
    @Req() request: HttpRequest,
  ) {
    return this.discountPreview(request, "GLOBAL", null, body.id);
  }

  @Post("affiliate-discounts/:id/activate")
  @AdminAudit({
    action: "AFFILIATE_DISCOUNT_ACTIVATE",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "id",
  })
  activateGlobalDiscount(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(activationSchema)) body: ActivationInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountActivate(request, key, proof, "GLOBAL", null, id, body);
  }

  @Post("affiliate-discounts/:id/disable")
  @AdminAudit({
    action: "AFFILIATE_DISCOUNT_DISABLE",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "id",
  })
  disableGlobalDiscount(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(disableSchema)) body: DisableInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountDisable(request, key, proof, "GLOBAL", null, id, body);
  }

  // ------------------------------------------------------------------ discounts (per code)

  @Post("affiliates/codes/:codeId/discount-settings/drafts")
  @AdminAudit({
    action: "AFFILIATE_CODE_DISCOUNT_DRAFT_CREATE",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "codeId",
  })
  createCodeDiscountDraft(
    @Param("codeId", uuid) codeId: string,
    @Body(new ZodValidationPipe(discountDraftSchema)) body: DiscountDraftInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountDraft(request, key, "CODE", codeId, body);
  }

  @Patch("affiliates/codes/:codeId/discount-settings/drafts/:id")
  @AdminAudit({
    action: "AFFILIATE_CODE_DISCOUNT_DRAFT_UPDATE",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "id",
  })
  updateCodeDiscountDraft(
    @Param("codeId", uuid) codeId: string,
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(discountDraftPatchSchema)) body: DiscountDraftPatchInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountDraftUpdate(request, key, "CODE", codeId, id, body);
  }

  @Post("affiliates/codes/:codeId/discount-settings/preview")
  @AdminAudit({
    action: "AFFILIATE_CODE_DISCOUNT_PREVIEW",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "codeId",
  })
  previewCodeDiscount(
    @Param("codeId", uuid) codeId: string,
    @Body(new ZodValidationPipe(draftReferenceSchema)) body: DraftReferenceInput,
    @Req() request: HttpRequest,
  ) {
    return this.discountPreview(request, "CODE", codeId, body.id);
  }

  @Post("affiliates/codes/:codeId/discount-settings/:id/activate")
  @AdminAudit({
    action: "AFFILIATE_CODE_DISCOUNT_ACTIVATE",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "id",
  })
  activateCodeDiscount(
    @Param("codeId", uuid) codeId: string,
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(activationSchema)) body: ActivationInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountActivate(request, key, proof, "CODE", codeId, id, body);
  }

  @Post("affiliates/codes/:codeId/discount-settings/:id/disable")
  @AdminAudit({
    action: "AFFILIATE_CODE_DISCOUNT_DISABLE",
    targetType: "AFFILIATE_DISCOUNT",
    targetParam: "id",
  })
  disableCodeDiscount(
    @Param("codeId", uuid) codeId: string,
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(disableSchema)) body: DisableInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.discountDisable(request, key, proof, "CODE", codeId, id, body);
  }

  // ------------------------------------------------------------------ discount helpers

  private discountDraft(
    request: HttpRequest,
    key: string | undefined,
    scope: DiscountScope,
    codeId: string | null,
    body: DiscountDraftInput,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_DISCOUNT_MANAGE",
      reauthScope: null,
      idempotencyKey: key,
      reauthProof: undefined,
      command: "discount-draft-create",
      fingerprint: { scope, codeId, body },
      targetId: codeId,
      after: { scope, expectedLatestVersion: body.expectedLatestVersion, reason: body.reason },
      preflight: async () => {
        if (codeId !== null) await this.assertCode(codeId);
      },
      execute: (actor) =>
        this.discounts.createDraft(actor, {
          scope,
          affiliateCodeId: codeId,
          fields: discountFieldsOf(body.fields),
          reason: body.reason,
          expectedLatestVersion: body.expectedLatestVersion,
        }),
    });
  }

  private discountDraftUpdate(
    request: HttpRequest,
    key: string | undefined,
    scope: DiscountScope,
    codeId: string | null,
    id: string,
    body: DiscountDraftPatchInput,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_DISCOUNT_MANAGE",
      reauthScope: null,
      idempotencyKey: key,
      reauthProof: undefined,
      command: "discount-draft-update",
      fingerprint: { scope, codeId, id, body },
      targetId: id,
      after: { changedFields: Object.keys(body.fields), reason: body.reason ?? null },
      preflight: () => this.assertDiscountInScope(id, scope, codeId),
      execute: (actor) =>
        this.discounts.updateDraft(actor, id, {
          fields: discountFieldsOf(body.fields),
          ...(body.reason === undefined ? {} : { reason: body.reason }),
        }),
    });
  }

  private discountPreview(
    request: HttpRequest,
    scope: DiscountScope,
    codeId: string | null,
    id: string,
  ) {
    return this.preview(request, "AFFILIATE_DISCOUNT_MANAGE", id, async () => {
      await this.assertDiscountInScope(id, scope, codeId);
      return this.discounts.preview(id, new Date());
    });
  }

  private discountActivate(
    request: HttpRequest,
    key: string | undefined,
    proof: string | undefined,
    scope: DiscountScope,
    codeId: string | null,
    id: string,
    body: ActivationInput,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_DISCOUNT_MANAGE",
      reauthScope: "AFFILIATE_DISCOUNT_CHANGE",
      idempotencyKey: key,
      reauthProof: proof,
      command: "discount-activate",
      fingerprint: { scope, codeId, id, body },
      targetId: id,
      after: { expectedActiveVersion: body.expectedActiveVersion, reason: body.reason },
      preflight: () => this.assertDiscountInScope(id, scope, codeId),
      execute: (actor) =>
        this.discounts.activate(actor, id, { expectedActiveVersion: body.expectedActiveVersion }),
    });
  }

  private discountDisable(
    request: HttpRequest,
    key: string | undefined,
    proof: string | undefined,
    scope: DiscountScope,
    codeId: string | null,
    id: string,
    body: DisableInput,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_DISCOUNT_MANAGE",
      reauthScope: "AFFILIATE_DISCOUNT_CHANGE",
      idempotencyKey: key,
      reauthProof: proof,
      command: "discount-disable",
      fingerprint: { scope, codeId, id, body },
      targetId: id,
      after: { reason: body.reason },
      preflight: () => this.assertDiscountInScope(id, scope, codeId),
      execute: (actor) => this.discounts.disable(actor, id),
    });
  }

  // ------------------------------------------------------------------ D18 category policy

  @Post("affiliates/category-policy/drafts")
  @AdminAudit({ action: "AFFILIATE_CATEGORY_POLICY_DRAFT_CREATE", targetType: "CATEGORY_POLICY" })
  createCategoryPolicyDraft(
    @Body(new ZodValidationPipe(categoryPolicyDraftSchema)) body: CategoryPolicyDraftInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_COMMISSION_MANAGE",
      reauthScope: null,
      idempotencyKey: key,
      reauthProof: undefined,
      command: "category-policy-draft-create",
      fingerprint: { body },
      targetId: null,
      after: { expectedLatestVersion: body.expectedLatestVersion, reason: body.reason },
      execute: (actor) =>
        this.policies.createDraft(actor, {
          values: categoryValues(body.values),
          reason: body.reason,
          expectedLatestVersion: body.expectedLatestVersion,
        }),
    });
  }

  @Patch("affiliates/category-policy/drafts/:id")
  @AdminAudit({
    action: "AFFILIATE_CATEGORY_POLICY_DRAFT_UPDATE",
    targetType: "CATEGORY_POLICY",
    targetParam: "id",
  })
  updateCategoryPolicyDraft(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(categoryPolicyPatchSchema)) body: CategoryPolicyPatchInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_COMMISSION_MANAGE",
      reauthScope: null,
      idempotencyKey: key,
      reauthProof: undefined,
      command: "category-policy-draft-update",
      fingerprint: { id, body },
      targetId: id,
      after: { changedValues: Object.keys(body.values), reason: body.reason ?? null },
      execute: (actor) =>
        this.policies.updateDraft(actor, id, {
          values: categoryValues(body.values),
          ...(body.reason === undefined ? {} : { reason: body.reason }),
        }),
    });
  }

  @Post("affiliates/category-policy/preview")
  @AdminAudit({ action: "AFFILIATE_CATEGORY_POLICY_PREVIEW", targetType: "CATEGORY_POLICY" })
  previewCategoryPolicy(
    @Body(new ZodValidationPipe(draftReferenceSchema)) body: DraftReferenceInput,
    @Req() request: HttpRequest,
  ) {
    return this.preview(request, "AFFILIATE_COMMISSION_MANAGE", body.id, () =>
      this.policies.preview(body.id),
    );
  }

  @Post("affiliates/category-policy/:id/activate")
  @AdminAudit({
    action: "AFFILIATE_CATEGORY_POLICY_ACTIVATE",
    targetType: "CATEGORY_POLICY",
    targetParam: "id",
  })
  activateCategoryPolicy(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(activationSchema)) body: ActivationInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_COMMISSION_MANAGE",
      reauthScope: "AFFILIATE_CATEGORY_POLICY_ACTIVATE",
      idempotencyKey: key,
      reauthProof: proof,
      command: "category-policy-activate",
      fingerprint: { id, body },
      targetId: id,
      after: { expectedActiveVersion: body.expectedActiveVersion, reason: body.reason },
      execute: (actor) =>
        this.policies.activate(actor, id, { expectedActiveVersion: body.expectedActiveVersion }),
    });
  }
}

function categoryValues(values: CategoryPolicyDraftInput["values"]) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) if (value !== undefined) out[key] = value;
  return out as CategoryPolicyValues;
}
