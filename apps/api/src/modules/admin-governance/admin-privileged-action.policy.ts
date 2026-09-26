import { Inject, Injectable } from "@nestjs/common";
import type { SessionPrincipal } from "../../platform/security/auth-surface.js";
import { AdminAuthService, type AdminReauthScope } from "../auth/admin/index.js";
import type { AdminActionContext } from "./admin-governance.service.js";

@Injectable()
export class AdminPrivilegedActionPolicy {
  constructor(@Inject(AdminAuthService) private readonly auth: AdminAuthService) {}

  async authorize(input: {
    principal: SessionPrincipal;
    proof: string | undefined;
    scope: AdminReauthScope;
    reason: string;
    requestId: string;
    correlationId: string | null;
  }): Promise<AdminActionContext> {
    this.auth.authorizeSuperAdmin(input.principal);
    if (input.reason.trim().length < 3) throw new Error("ADMIN_REASON_REQUIRED");
    if (input.proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(input.proof, input.principal, input.scope);
    return Object.freeze({
      actorId: input.principal.subjectId,
      actorRole: "SUPER_ADMIN",
      sessionId: input.principal.sessionId,
      requestId: input.requestId,
      correlationId: input.correlationId,
    });
  }
}
