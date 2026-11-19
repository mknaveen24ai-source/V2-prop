import { Body, Controller, Get, Headers, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  assertSuperAdmin,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { PayoutChainReconciliationService } from "../infrastructure/payout-chain-reconciliation.service.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

const resolveReconciliationSchema = z
  .object({
    action: z.enum(["REQUEUE", "CORRECT_REFERENCE"]),
    reason: z.string().trim().min(20).max(4000),
    providerReference: z.string().trim().min(1).max(256).optional(),
  })
  .strict()
  .refine(
    (value) => (value.action === "CORRECT_REFERENCE") === (value.providerReference !== undefined),
    {
      message: "A corrected reference is required for CORRECT_REFERENCE and refused otherwise",
      path: ["providerReference"],
    },
  );

type ResolveReconciliationRequest = z.infer<typeof resolveReconciliationSchema>;

function envelope(request: HttpRequest, data: unknown) {
  return { data, meta: { requestId: request.requestId ?? "unknown" } };
}

/** P-02 (D-44): Admin view of the on-chain reconciliation and the audited way to reopen a final result. */
@AdminRoute()
@Controller("admin/payouts")
export class AdminPayoutReconciliationController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly reconciliation: PayoutChainReconciliationService,
    private readonly adminAuth: AdminAuthService,
  ) {}

  private async principal(request: HttpRequest, permission: AdminPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.adminAuth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.adminAuth.authorize(principal, permission);
    return principal;
  }

  @Get("reconciliation")
  async list(@Req() request: HttpRequest) {
    await this.principal(request, "PAYOUTS_READ");
    return envelope(request, await this.reconciliation.listTransfers());
  }

  /**
   * Sends a final (or stuck) result back to PENDING so chain data decides again, optionally with a
   * corrected transaction reference. It never records an outcome, and it does not clear the risk
   * flag: that stays open until an admin with RISK_FLAGS_REVIEW reviews it.
   */
  @Post(":payoutId/reconciliation/resolve")
  @AdminAudit({
    action: "PAYOUT_RECONCILIATION_RESOLVE",
    targetType: "PAYOUT",
    targetParam: "payoutId",
  })
  async resolve(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Body(new ZodValidationPipe(resolveReconciliationSchema)) input: ResolveReconciliationRequest,
    @Headers("x-admin-reauth-proof") reauthProof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const principal = await this.principal(request, "PAYOUTS_MANAGE");
    assertSuperAdmin(principal);
    if (reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.adminAuth.consumeReauthProof(reauthProof, principal, "PAYOUT_MARK_PAID");
    const common = { payoutId, adminId: principal.subjectId, reason: input.reason, at: new Date() };
    return envelope(
      request,
      await this.reconciliation.resolve(
        input.action === "CORRECT_REFERENCE"
          ? {
              ...common,
              action: "CORRECT_REFERENCE",
              providerReference: input.providerReference ?? "",
            }
          : { ...common, action: "REQUEUE" },
      ),
    );
  }
}
