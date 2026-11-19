import { Body, Controller, Get, Header, Param, Post, Req, StreamableFile } from "@nestjs/common";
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
import { DrizzleKycService } from "../infrastructure/index.js";
import {
  decideKycSchema,
  recordKycScreeningSchema,
  startKycReviewSchema,
  type DecideKycRequest,
  type RecordKycScreeningRequest,
  type StartKycReviewRequest,
} from "./kyc-api.schemas.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@AdminRoute()
@Controller("admin/kyc")
export class AdminKycApiController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly kyc: DrizzleKycService,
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

  @Get()
  async queue(@Req() request: HttpRequest) {
    await this.principal(request, "KYC_READ");
    return {
      data: await this.kyc.adminQueue(),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Get(":caseId")
  async detail(
    @Param("caseId", new ZodValidationPipe(z.string().uuid())) caseId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "KYC_READ");
    return {
      data: await this.kyc.adminDetail(caseId),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post(":caseId/start-review")
  @AdminAudit({ action: "KYC_START_REVIEW", targetType: "KYC_CASE", targetParam: "caseId" })
  async start(
    @Param("caseId", new ZodValidationPipe(z.string().uuid())) caseId: string,
    @Body(new ZodValidationPipe(startKycReviewSchema)) input: StartKycReviewRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.principal(request, "KYC_REVIEW");
    return {
      data: await this.kyc.startReview(caseId, input.expectedVersion, new Date()),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post(":caseId/decision")
  @AdminAudit({ action: "KYC_DECIDE", targetType: "KYC_CASE", targetParam: "caseId" })
  async decide(
    @Param("caseId", new ZodValidationPipe(z.string().uuid())) caseId: string,
    @Body(new ZodValidationPipe(decideKycSchema)) input: DecideKycRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "KYC_REVIEW");
    return {
      data: await this.kyc.decide({
        caseId,
        expectedVersion: input.expectedVersion,
        adminId: principal.subjectId,
        action: input.action,
        internalReason: input.internalReason,
        customerSafeReason: input.customerSafeReason,
        requiredCorrections: input.requiredCorrections,
        decidedAt: new Date(),
        screening: input.screening,
      }),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  /** F-03 (D-42): records a sanctions/PEP screening for a case approved before attestations existed. */
  @Post(":caseId/screening")
  @AdminAudit({ action: "KYC_SCREENING_RECORD", targetType: "KYC_CASE", targetParam: "caseId" })
  async recordScreening(
    @Param("caseId", new ZodValidationPipe(z.string().uuid())) caseId: string,
    @Body(new ZodValidationPipe(recordKycScreeningSchema)) input: RecordKycScreeningRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "KYC_REVIEW");
    return {
      data: await this.kyc.recordScreening({
        caseId,
        adminId: principal.subjectId,
        screening: input.screening,
        recordedAt: new Date(),
      }),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post("documents/:documentId/access")
  @AdminAudit({
    action: "KYC_DOCUMENT_ACCESS_ISSUE",
    targetType: "KYC_DOCUMENT",
    targetParam: "documentId",
  })
  async issueAccess(
    @Param("documentId", new ZodValidationPipe(z.string().uuid())) documentId: string,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "KYC_REVIEW");
    return {
      data: await this.kyc.issueDocumentAccess({
        documentId,
        adminId: principal.subjectId,
        adminSessionId: principal.sessionId,
        issuedAt: new Date(),
      }),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Get("document-access/:token")
  @Header("cache-control", "no-store")
  async readAccess(@Param("token") token: string, @Req() request: HttpRequest) {
    const principal = await this.principal(request, "KYC_REVIEW");
    const document = await this.kyc.readAuthorizedDocument({
      token,
      adminId: principal.subjectId,
      adminSessionId: principal.sessionId,
      readAt: new Date(),
    });
    return new StreamableFile(document.bytes, {
      type: document.contentType,
      disposition: `attachment; filename="${document.filename}"`,
    });
  }
}
