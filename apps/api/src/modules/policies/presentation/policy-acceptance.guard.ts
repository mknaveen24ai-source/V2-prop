import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { API_PREFIX } from "../../../application.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { parseCookies } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { PolicyService } from "../application/index.js";

/** First path segments that are not trader routes: other surfaces, machine callbacks, probes. */
const NON_TRADER_ROOTS: ReadonlySet<string> = new Set([
  "admin",
  "support-agent",
  "internal",
  "webhooks",
  "health",
]);

/**
 * Trader routes that stay usable while a new policy version is unaccepted (D-09): authentication and
 * sessions, the profile read the Web app needs after login, reading and accepting policies, and the
 * privacy / data-export endpoints (a trader must always be able to export or erase their data).
 */
export const POLICY_ACCEPTANCE_ALLOWLIST: ReadonlySet<string> = new Set([
  "auth",
  "me",
  "policies",
  "privacy",
  "data-export",
  "data-exports",
]);

export function policyRouteRoot(url: string): string {
  const path = (url.split("?")[0] ?? "").replace(/^\/+/, "");
  const prefix = `${API_PREFIX}/`;
  const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  return (relative.split("/")[0] ?? "").toLowerCase();
}

export function isPolicyGuardExempt(url: string): boolean {
  const root = policyRouteRoot(url);
  return NON_TRADER_ROOTS.has(root) || POLICY_ACCEPTANCE_ALLOWLIST.has(root);
}

interface GuardedRequest {
  readonly method?: string;
  readonly originalUrl?: string;
  readonly url?: string;
  readonly headers: Record<string, string | string[] | undefined>;
}

/**
 * D-09 re-acceptance: while a newer effective version of Terms, Privacy Notice or Risk Disclosure is
 * unaccepted, trader API routes refuse with POLICY_ACCEPTANCE_REQUIRED. The access token is checked
 * for its signature and expiry only; the controller still performs the full session check, so an
 * invalid or expired token passes through to its normal 401.
 */
@Injectable()
export class PolicyAcceptanceGuard implements CanActivate {
  constructor(
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
    @Inject(PolicyService) private readonly policies: PolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const request = context.switchToHttp().getRequest<GuardedRequest>();
    if (request.method === "OPTIONS") return true;
    if (isPolicyGuardExempt(request.originalUrl ?? request.url ?? "")) return true;
    const rawCookie = request.headers["cookie"];
    const access = parseCookies(Array.isArray(rawCookie) ? rawCookie[0] : rawCookie)[
      AUTH_COOKIES.TRADER.access
    ];
    if (access === undefined) return true;
    const subject = await this.traderAuth.tokenSubject(access);
    if (subject === null) return true;
    await this.policies.assertNothingOutstanding(subject);
    return true;
  }
}
