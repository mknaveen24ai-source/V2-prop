/**
 * Admin affiliate configuration API (PV-ROLLING-MODEL-002 design 6; spec 18.4 to 18.6).
 *
 * Routes live under `/api/v1/admin/affiliates*`, `/admin/affiliate-discounts*` and
 * `/admin/affiliate-pricing/preview`. They are NOT registered by `app.module.ts` until Phase 8/9
 * (OI-10, `RBS-INERT-1`): `AffiliateModule` exists and is exercised through its own test module.
 *
 * Every mutation, in this order: Admin surface cookie and CSRF/Origin, authentication, permission,
 * rate limit, `Idempotency-Key`, single-use scoped reauth proof (where a scope is named), then one
 * audited idempotent command (`AffiliateAdminCommandRunner`). Previews are read-only and audited
 * (they take the audit event, never an exemption). Wallet addresses never appear in a response.
 */
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES, type SessionPrincipal } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import {
  RedisSecurityCoordinator,
  assertRateLimit,
  rateLimitFingerprint,
} from "../../platform/security/redis-security.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
  type AdminReauthScope,
} from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { AdminAffiliateReadService } from "./admin-affiliate-read-service.js";
import { AffiliateAdminCommandRunner, type AdminCommand } from "./affiliate-admin-command.js";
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
import { AffiliateWithdrawalService } from "./affiliate-withdrawal-service.js";
import {
  IDEMPOTENCY_KEY_PATTERN,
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
  withdrawalAttemptSchema,
  withdrawalDecisionSchema,
  withdrawalListSchema,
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
  type WithdrawalAttemptInput,
  type WithdrawalDecisionInput,
  type WithdrawalListInput,
} from "./affiliate.schemas.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

const uuid = new ZodValidationPipe(postgresUuidSchema);

function envelope(request: HttpRequest, data: unknown, replayed = false) {
  return Object.freeze({
    data,
    meta: Object.freeze({
      requestId: request.requestId ?? "unknown",
      ...(replayed ? { replayed: true } : {}),
    }),
  });
}

function notFound(code: string): HttpException {
  return new HttpException({ code, message: "Request could not be completed" }, 404);
}

function discountFieldsOf(fields: DiscountDraftInput["fields"]): DiscountFields {
  // The schema's optional keys are `T | undefined`; the service type forbids explicit undefined.
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;
  return out;
}

interface MutationArguments<Result> {
  readonly request: HttpRequest;
  readonly permission: AdminPermission;
  readonly reauthScope: AdminReauthScope | null;
  readonly idempotencyKey: string | undefined;
  readonly reauthProof: string | undefined;
  readonly command: string;
  readonly fingerprint: unknown;
  readonly targetId: string | null;
  /** Evaluated after authentication, permission and the pre-flight (never before). */
  readonly before?: () => Promise<unknown>;
  readonly after?: unknown;
  readonly execute: AdminCommand<Result>["execute"];
  /** Optional pre-flight on the authenticated principal (scope ownership checks). */
  readonly preflight?: () => Promise<void>;
}

@Controller("admin")
export class AdminAffiliateController {
  private readonly config = loadApiConfig();
  private readonly commands: AffiliateAdminCommandRunner;

  constructor(
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(AdminAffiliateReadService) private readonly reads: AdminAffiliateReadService,
    @Inject(AffiliateOverrideService) private readonly overrides: AffiliateOverrideService,
    @Inject(AffiliateDiscountService) private readonly discounts: AffiliateDiscountService,
    @Inject(AffiliateCategoryPolicyService)
    private readonly policies: AffiliateCategoryPolicyService,
    @Inject(AffiliatePricingService) private readonly pricing: AffiliatePricingService,
    @Inject(AffiliateWithdrawalService) private readonly withdrawals: AffiliateWithdrawalService,
  ) {
    this.commands = new AffiliateAdminCommandRunner(clients);
  }

  // ------------------------------------------------------------------ guards

  private async principal(
    request: HttpRequest,
    permission: AdminPermission,
    mutation: boolean,
  ): Promise<SessionPrincipal> {
    const cookies = parseCookies(request.headers["cookie"]);
    if (mutation)
      assertCsrf({
        origin: headerValue(request.headers["origin"]),
        allowedOrigins: this.config.corsAllowedOrigins,
        cookieToken: cookies[this.config.cookies.csrfCookieName],
        headerToken: headerValue(request.headers["x-csrf-token"]),
      });
    const access = cookies[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, permission);
    return principal;
  }

  private async rateLimit(principal: SessionPrincipal): Promise<void> {
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      "affiliate-admin",
      rateLimitFingerprint(principal.subjectId),
      60,
      60,
    );
  }

  private async read<T>(
    request: HttpRequest,
    permission: AdminPermission,
    load: () => Promise<T>,
  ): Promise<ReturnType<typeof envelope>> {
    await this.principal(request, permission, false);
    try {
      return envelope(request, await load());
    } catch (error: unknown) {
      throw toHttpError(error);
    }
  }

  private async mutate<Result>(
    args: MutationArguments<Result>,
  ): Promise<ReturnType<typeof envelope>> {
    const principal = await this.principal(args.request, args.permission, true);
    await this.rateLimit(principal);
    if (args.idempotencyKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(args.idempotencyKey))
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (args.reauthScope !== null) {
      if (args.reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
      await this.auth.consumeReauthProof(args.reauthProof, principal, args.reauthScope);
    }
    if (args.preflight !== undefined) await args.preflight();
    const before = args.before === undefined ? undefined : await args.before();
    const outcome = await this.commands.run<Result>({
      command: args.command,
      adminId: principal.subjectId,
      idempotencyKey: args.idempotencyKey,
      fingerprint: args.fingerprint,
      targetId: args.targetId,
      ...(before === undefined ? {} : { before }),
      ...(args.after === undefined ? {} : { after: args.after }),
      execute: args.execute,
    });
    return envelope(args.request, outcome.result, outcome.replayed);
  }

  /** A read-only preview: permission and CSRF, then one audit event (no exemption needed). */
  private async preview<T>(
    request: HttpRequest,
    permission: AdminPermission,
    targetId: string | null,
    load: () => Promise<T>,
  ): Promise<ReturnType<typeof envelope>> {
    const principal = await this.principal(request, permission, true);
    await this.rateLimit(principal);
    let data: T;
    try {
      data = await load();
    } catch (error: unknown) {
      throw toHttpError(error);
    }
    await this.commands.recordRead({ targetId, after: { previewed: true } });
    return envelope(request, data);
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

  @Get("affiliates/withdrawals")
  withdrawalList(
    @Query(new ZodValidationPipe(withdrawalListSchema)) query: WithdrawalListInput,
    @Req() request: HttpRequest,
  ) {
    return this.read(request, "AFFILIATES_READ", () =>
      this.withdrawals.listByStatus(query.status ?? null),
    );
  }

  @Get("affiliates/withdrawals/:id/attempts")
  withdrawalAttempts(@Param("id", uuid) id: string, @Req() request: HttpRequest) {
    return this.read(request, "AFFILIATES_READ", () => this.withdrawals.attempts(id));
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

  // ------------------------------------------------------------------ withdrawals (finance)

  @Post("affiliates/withdrawals/:id/decision")
  @AdminAudit({
    action: "AFFILIATE_WITHDRAWAL_DECIDE",
    targetType: "AFFILIATE_WITHDRAWAL",
    targetParam: "id",
  })
  decideWithdrawal(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(withdrawalDecisionSchema)) body: WithdrawalDecisionInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_WITHDRAWALS_PROCESS",
      reauthScope: "AFFILIATE_WITHDRAWAL_DECISION",
      idempotencyKey: key,
      reauthProof: proof,
      command: "withdrawal-decision",
      fingerprint: { id, body },
      targetId: id,
      after: { action: body.action, expectedVersion: body.expectedVersion, reason: body.reason },
      execute: (actor) =>
        this.withdrawals.decide(actor.adminId, id, {
          action: body.action,
          reason: body.reason,
          expectedVersion: body.expectedVersion,
        }),
    });
  }

  @Post("affiliates/withdrawals/:id/attempts")
  @AdminAudit({
    action: "AFFILIATE_WITHDRAWAL_ATTEMPT_RECORD",
    targetType: "AFFILIATE_WITHDRAWAL",
    targetParam: "id",
  })
  recordWithdrawalAttempt(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(withdrawalAttemptSchema)) body: WithdrawalAttemptInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.mutate({
      request,
      permission: "AFFILIATE_WITHDRAWALS_PROCESS",
      reauthScope: "AFFILIATE_WITHDRAWAL_DECISION",
      idempotencyKey: key,
      reauthProof: proof,
      command: "withdrawal-attempt",
      fingerprint: { id, body },
      targetId: id,
      after: { outcome: body.outcome, evidenceFingerprint: body.evidenceFingerprint },
      execute: (actor) =>
        this.withdrawals.recordAttempt(actor.adminId, id, {
          outcome: body.outcome,
          providerReference: body.providerReference,
          evidenceFingerprint: body.evidenceFingerprint,
          safeNote: body.safeNote,
        }),
    });
  }
}

function categoryValues(values: CategoryPolicyDraftInput["values"]) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) if (value !== undefined) out[key] = value;
  return out as CategoryPolicyValues;
}
