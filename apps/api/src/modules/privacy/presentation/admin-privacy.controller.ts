import { Body, Controller, Get, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { PrivacyService } from "../infrastructure/privacy.service.js";
import {
  adminRequestErasureSchema,
  erasureListQuerySchema,
  reviewErasureSchema,
  type AdminRequestErasure,
  type ErasureListQuery,
  type ReviewErasure,
} from "./privacy-api.schemas.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return { data, meta: { requestId: request.requestId ?? "unknown" } };
}

const uuid = new ZodValidationPipe(z.string().uuid());

/**
 * L-02 / G-02: admin side of the data-subject workflow. Reading needs PRIVACY_READ; filing,
 * approving, rejecting and executing an erasure need PRIVACY_MANAGE and are audited. Admins see
 * export status and counters, never the export files.
 */
@AdminRoute()
@Controller("admin/privacy")
export class AdminPrivacyController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly privacy: PrivacyService,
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

  private assertMutation(request: HttpRequest): void {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
  }

  @Get("exports")
  async exports(@Req() request: HttpRequest) {
    await this.principal(request, "PRIVACY_READ");
    return envelope(request, await this.privacy.listExportsForAdmin());
  }

  @Get("erasures")
  async erasures(
    @Query(new ZodValidationPipe(erasureListQuerySchema)) query: ErasureListQuery,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "PRIVACY_READ");
    return envelope(request, await this.privacy.listErasures(query.status));
  }

  /** On a trader's behalf (for example a request received by e-mail). A different admin approves it. */
  @Post("erasures")
  @AdminAudit({ action: "PRIVACY_ERASURE_REQUEST", targetType: "DATA_ERASURE_REQUEST" })
  async requestErasure(
    @Body(new ZodValidationPipe(adminRequestErasureSchema)) input: AdminRequestErasure,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PRIVACY_MANAGE");
    return envelope(
      request,
      await this.privacy.requestErasure({
        userId: input.userId,
        requestedBy: "ADMIN",
        adminId: principal.subjectId,
        note: input.note,
        context: {},
      }),
    );
  }

  @Post("erasures/:requestId/review")
  @AdminAudit({
    action: "PRIVACY_ERASURE_REVIEW",
    targetType: "DATA_ERASURE_REQUEST",
    targetParam: "requestId",
  })
  async review(
    @Param("requestId", uuid) requestId: string,
    @Body(new ZodValidationPipe(reviewErasureSchema)) input: ReviewErasure,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PRIVACY_MANAGE");
    return envelope(
      request,
      await this.privacy.reviewErasure({
        requestId,
        adminId: principal.subjectId,
        decision: input.decision,
        reason: input.reason,
      }),
    );
  }

  /** Irreversible: anonymises the person, keeps financial records. Needs a fresh re-authentication proof. */
  @Post("erasures/:requestId/execute")
  @AdminAudit({
    action: "PRIVACY_ERASURE_EXECUTE",
    targetType: "DATA_ERASURE_REQUEST",
    targetParam: "requestId",
  })
  async execute(@Param("requestId", uuid) requestId: string, @Req() request: HttpRequest) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PRIVACY_MANAGE");
    const proof = headerValue(request.headers["x-admin-reauth-proof"]);
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.adminAuth.consumeReauthProof(proof, principal, "PRIVACY_ERASURE");
    return envelope(
      request,
      await this.privacy.executeErasure({ requestId, adminId: principal.subjectId }),
    );
  }
}
