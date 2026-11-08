import "reflect-metadata";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { RequestMethod } from "@nestjs/common";

/**
 * PV-ROLLING-MODEL-002 Phase 9 (design 3, 10 T4): the owner-generation classification of every
 * mutating HTTP route.
 *
 * A route is GUARDED unless it is listed here: while the database generation is not `LIVE` a GUARDED
 * mutation is refused with 503 `AUTHORITY_GENERATION_MISMATCH` before it runs, so a stale or unadopted
 * process can never write money, entitlements, lifecycle or payouts. A route is EXEMPT only when it
 * can neither move money, create or extend an entitlement, change a lifecycle, nor touch a payout, and
 * refusing it would lock a person out of authentication or the ability to ask for help. Every exemption
 * carries its reason, and `rolling-cutover-composition.test.ts` pins the complete list so an addition
 * is a reviewed change. Reads (GET/HEAD/OPTIONS) are never guarded.
 *
 * Keys are `METHOD /path` without the global prefix, exactly as `routeKeyOf` builds them.
 */
const AUTH_SESSION =
  "Authentication and session lifecycle: moves no money, entitlement, lifecycle or payout";
const SUPPORT_TICKET =
  "Support ticket write: a person must be able to ask for help during a cutover";
const REALTIME_AUTH = "Realtime ticket exchange: authentication only";

export const AUTHORITY_EXEMPT_ROUTES: Readonly<Record<string, string>> = Object.freeze({
  "POST /auth/forgot-password": AUTH_SESSION,
  "POST /auth/login": AUTH_SESSION,
  "POST /auth/logout": AUTH_SESSION,
  "POST /auth/logout-all": AUTH_SESSION,
  "POST /auth/refresh": AUTH_SESSION,
  "POST /auth/register": AUTH_SESSION,
  "POST /auth/resend-verification": AUTH_SESSION,
  "POST /auth/reset-password": AUTH_SESSION,
  "POST /auth/verify-email": AUTH_SESSION,
  "DELETE /auth/sessions/:sessionId": AUTH_SESSION,
  "POST /admin/auth/login": AUTH_SESSION,
  "POST /admin/auth/logout": AUTH_SESSION,
  "POST /admin/auth/logout-all": AUTH_SESSION,
  "POST /admin/auth/reauth": AUTH_SESSION,
  "POST /admin/auth/refresh": AUTH_SESSION,
  "POST /admin/auth/verify-2fa": AUTH_SESSION,
  "DELETE /admin/auth/sessions/:sessionId": AUTH_SESSION,
  "POST /support-agent/auth/login": AUTH_SESSION,
  "POST /support-agent/auth/logout": AUTH_SESSION,
  "POST /support-agent/auth/logout-all": AUTH_SESSION,
  "POST /support-agent/auth/refresh": AUTH_SESSION,
  "DELETE /support-agent/auth/sessions/:sessionId": AUTH_SESSION,
  "POST /kyc/:caseId/submissions":
    "KYC document upload transport: stores a submission, moves no money, entitlement or lifecycle",
  "POST /support/tickets": SUPPORT_TICKET,
  "POST /support/tickets/:id/messages": SUPPORT_TICKET,
  "POST /support/tickets/:id/reopen": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/claim": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/escalate": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/internal-notes": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/messages": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/release": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/reopen": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/resolve": SUPPORT_TICKET,
  "POST /support-agent/tickets/:id/transfer": SUPPORT_TICKET,
  "POST /support-agent/tickets/search": "Support ticket search (a read carried by POST)",
  "POST /privacy/erasure":
    "Trader privacy request: records the request only; Admin review and execution stay guarded",
  "POST /privacy/exports": "Trader privacy request: records the request only",
  "POST /realtime/ticket": REALTIME_AUTH,
  "POST /internal/realtime/tickets/consume": REALTIME_AUTH,
  "POST /internal/realtime/tickets/validate": REALTIME_AUTH,
});

export type AuthorityRouteClass = "GUARDED" | "EXEMPT";

const first = (path: unknown): string =>
  (Array.isArray(path) ? String(path[0] ?? "") : typeof path === "string" ? path : "").replace(
    /^\/+|\/+$/g,
    "",
  );

/** `METHOD /controller/path` of a handler (Nest metadata, no prefix); `null` when it is not a route. */
export function routeKeyOf(controller: object, handler: unknown): string | null {
  if (typeof handler !== "function") return null;
  const verb = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
  if (verb === undefined) return null;
  const path = [
    first(Reflect.getMetadata(PATH_METADATA, controller)),
    first(Reflect.getMetadata(PATH_METADATA, handler)),
  ]
    .filter((part) => part !== "")
    .join("/");
  return `${RequestMethod[verb] ?? "?"} /${path}`;
}

export const READ_ONLY_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export function classifyRoute(key: string): AuthorityRouteClass {
  const method = key.split(" ", 1)[0] ?? "";
  if (READ_ONLY_METHODS.has(method)) return "EXEMPT";
  return Object.hasOwn(AUTHORITY_EXEMPT_ROUTES, key) ? "EXEMPT" : "GUARDED";
}
