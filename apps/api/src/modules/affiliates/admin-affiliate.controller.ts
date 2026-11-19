/**
 * Admin affiliate WITHDRAWAL finance API (PV-ROLLING-MODEL-002 Phase 5; staged, Phase 9).
 *
 * Withdrawal queue reads, decisions and attempt recording. Phase 8 split the configuration routes
 * out into `AdminAffiliateConfigController`; this controller remains registered only by the staged
 * `AffiliateModule` (OI-10, `RBS-INERT-1`) and is NOT reachable from `app.module.ts`. Guards are the
 * shared ones of `admin-affiliate-guards.ts`.
 */
import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AdminAuthService } from "../auth/admin/index.js";
import {
  AdminAffiliateGuardedController,
  uuid,
  type HttpRequest,
} from "./admin-affiliate-guards.js";
import { AffiliateWithdrawalService } from "./affiliate-withdrawal-service.js";
import {
  withdrawalAttemptSchema,
  withdrawalDecisionSchema,
  withdrawalListSchema,
  type WithdrawalAttemptInput,
  type WithdrawalDecisionInput,
  type WithdrawalListInput,
} from "./affiliate.schemas.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

@AdminRoute()
@Controller("admin")
export class AdminAffiliateController extends AdminAffiliateGuardedController {
  constructor(
    @Inject(AdminAuthService) auth: AdminAuthService,
    @Inject(RuntimeClients) clients: RuntimeClients,
    @Inject(AffiliateWithdrawalService) private readonly withdrawals: AffiliateWithdrawalService,
  ) {
    super(auth, clients);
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
