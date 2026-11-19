import { randomUUID } from "node:crypto";
import { Body, Controller, Get, Inject, Post, Req, Query } from "@nestjs/common";
import { z } from "zod";
import { loadApiConfig } from "@propfirm/config/server";
import { validateInstrumentSchedule, withTransaction } from "@propfirm/database";
import { createLaunchSymbolRegistry } from "@propfirm/providers";
import { AdminAudit, recordAdminAuditEvent } from "../../platform/audit/index.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../auth/admin/index.js";
import { parseCookies, headerValue, type BrowserRequest } from "../auth/shared/index.js";
import { BillingReadService } from "./billing-read-service.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

export const marketScheduleSchema = z
  .object({
    symbol: z.string().max(20),
    timeZone: z.string().min(1).max(100),
    authority: z.string().min(1).max(1000),
    reference: z.string().min(1).max(1000),
    verifiedAt: z.string().datetime({ offset: true }),
    validFrom: z.string().datetime({ offset: true }),
    validUntil: z.string().datetime({ offset: true }),
    suspended: z.boolean(),
    sessions: z
      .array(
        z
          .object({
            opensAt: z.string().datetime({ offset: true }),
            closesAt: z.string().datetime({ offset: true }),
            fridayClose: z.boolean(),
            exceptionReason: z.string().trim().min(1).max(1000).optional(),
          })
          .strict(),
      )
      .max(250),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
@AdminRoute()
@Controller("admin/billing")
export class AdminBillingController {
  private readonly config = loadApiConfig();
  constructor(
    @Inject(BillingReadService) private readonly reads: BillingReadService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
  ) {}
  private async principal(
    request: BrowserRequest & { requestId?: string },
    permission: AdminPermission,
  ) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (!access) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, permission);
    return principal;
  }
  @Get()
  async dashboard(
    @Req() request: BrowserRequest & { requestId?: string },
    @Query("page", new ZodValidationPipe(z.coerce.number().int().min(0).max(10000).default(0)))
    page: number,
  ) {
    const p = await this.principal(request, "PAYMENTS_READ");
    await this.auth.authorize(p, "PRODUCTS_READ");
    await this.auth.authorize(p, "ACCOUNT_OPERATIONS_READ");
    return {
      data: await this.reads.admin(page),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
  @Post("schedules")
  @AdminAudit({ action: "MARKET_SCHEDULE_CREATE", targetType: "INSTRUMENT_SESSION_SCHEDULE" })
  async schedule(
    @Body(new ZodValidationPipe(marketScheduleSchema)) input: z.infer<typeof marketScheduleSchema>,
    @Req() request: BrowserRequest & { requestId?: string },
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const principal = await this.principal(request, "PRODUCTS_MANAGE");
    const { reason, ...details } = input;
    const document = { ...details, approvedBy: principal.subjectId };
    if (!createLaunchSymbolRegistry().getByCanonical(input.symbol)?.enabled)
      throw new Error("SYMBOL_NOT_TRADABLE");
    validateInstrumentSchedule(document);
    if (
      this.config.appEnv === "production" &&
      /\b(test|mock|synthetic|fixture)\b/i.test(document.authority + " " + document.reference)
    )
      throw new Error("MARKET_SCHEDULE_INVALID");
    const id = randomUUID();
    await withTransaction(this.clients.database.pool, async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["session:" + input.symbol]);
      const at = (await tx.query("SELECT public.prop_venturas_risk_now() AS at", [])).rows[0]![
        "at"
      ] as Date;
      if (new Date(input.verifiedAt) > at || new Date(input.validUntil) <= at)
        throw new Error("MARKET_SCHEDULE_STALE");
      const newest = (
        await tx.query(
          "SELECT verified_at FROM instrument_session_schedules WHERE symbol=$1 ORDER BY verified_at DESC LIMIT 1",
          [input.symbol],
        )
      ).rows[0];
      if (newest && new Date(input.verifiedAt) <= newest["verified_at"])
        throw new Error("MARKET_SCHEDULE_VERSION_CONFLICT");
      await tx.query(
        "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,$2,$3::jsonb,$4)",
        [id, input.symbol, JSON.stringify(document), input.verifiedAt],
      );
      await tx.query(
        `INSERT INTO rule_audit_history(id,admin_id,target_entity,attribute_name,old_value,new_value,reason,effective_timestamp,affected_scope,rule_version,created_at) VALUES($1,$2,$3,'instrument_session_schedule','null'::jsonb,$4::jsonb,$5,$6,'ACTIVE_AND_FUTURE',1,$6)`,
        [
          randomUUID(),
          principal.subjectId,
          "instrument_session:" + input.symbol,
          JSON.stringify({ scheduleId: id, ...document }),
          reason,
          at,
        ],
      );
      await recordAdminAuditEvent(tx, {
        targetId: id,
        after: { scheduleId: id, ...document, reason },
      });
    });
    return { data: { scheduleId: id }, meta: { requestId: request.requestId ?? "unknown" } };
  }
}
