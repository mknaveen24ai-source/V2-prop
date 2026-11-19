import {
  Catch,
  HttpException,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import {
  reportError,
  routeTemplate,
  type RoutedRequestLike,
} from "@propfirm/shared/observability/node";
import { scrubString } from "@propfirm/shared/observability";
import type { RequestWithId } from "./request-id.js";

interface ErrorResponse {
  status(code: number): ErrorResponse;
  json(body: unknown): void;
}

function stableCode(value: unknown): string | null {
  return typeof value === "string" && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(value) ? value : null;
}

const PUBLIC_CODE_PREFIXES = [
  "ACCOUNT_",
  "ADMIN_",
  "AFFILIATE_",
  "AUTH_",
  "AUTHENTICATION_",
  "BREAK_GLASS_",
  "BILLING_",
  "BOUNDARY_",
  "MARKET_",
  "FRIDAY_",
  "SUBSCRIPTION_",
  "WEEKLY_",
  "ACCOUNT_RISK_",
  "RISK_HOLD_",
  "RISK_FLAG_",
  "CHALLENGE_",
  "CHECKOUT_",
  "COMPETITION_",
  "COMPLIANCE_",
  "COUPON_",
  "CSRF_",
  "DATA_EXPORT_",
  "EMAIL_",
  "ENGINE_",
  "FEED_",
  "FUNDED_",
  "IDEMPOTENCY_",
  "INTERNAL_AUTHENTICATION_",
  "INVENTORY_",
  "JURISDICTION_",
  "JWT_",
  "KYC_",
  "NEWS_",
  "ORDER_",
  "ORIGIN_",
  "PASSWORD_",
  "PAYMENT_",
  "PAYOUT_",
  "PERMISSION_",
  "POLICY_",
  "POSITION_",
  "PRIVACY_",
  "PROVIDER_",
  "RATE_",
  "REALTIME_",
  "RECONCILIATION_",
  "REGISTRATION_",
  "SANCTIONS_",
  "REQUEST_",
  "SECURITY_COORDINATION_",
  "SERVICE_",
  "SESSION_",
  "SUPPORT_",
  "SYMBOL_",
  "TOKEN_",
  "TRADING_",
  "USER_",
  "VALIDATION_",
] as const;

/**
 * PV-ROLLING-MODEL-002 Phase 9 (DEV-3): the public codes of the rolling model that have no public
 * prefix are listed one by one, never admitted by a new prefix. Anything else without a public
 * prefix stays `INTERNAL_ERROR`.
 */
export const PUBLIC_ROLLING_CODES: ReadonlySet<string> = new Set([
  "AUTHORITY_GENERATION_MISMATCH",
  "LEGACY_BILLING_RETIRED",
  "LEGACY_PURCHASE_RETIRED",
  "ROLLING_BILLING_NOT_ENABLED",
  "STALE_PREVIEW",
]);

function isKnownPublicCode(code: string): boolean {
  return (
    code === "STATE_CONFLICT" ||
    code === "INVALID_PROTECTION" ||
    code === "INVALID_CREDENTIALS" ||
    code === "ROUTE_AUDIENCE_UNDECLARED" || // A-01: keeps its 403 instead of a 500
    PUBLIC_ROLLING_CODES.has(code) ||
    PUBLIC_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
  );
}

function systemException(code: string) {
  if (code === "ETIMEDOUT") {
    return {
      status: HttpStatus.GATEWAY_TIMEOUT,
      code: "DEPENDENCY_TIMEOUT",
      message: "A required dependency timed out",
    } as const;
  }
  if (code === "ECONNREFUSED" || code === "ENOTFOUND") {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: "DEPENDENCY_UNAVAILABLE",
      message: "A required dependency is unavailable",
    } as const;
  }
  return null;
}

function statusForCode(code: string): number {
  if (code === "RATE_LIMITED") return HttpStatus.TOO_MANY_REQUESTS;
  // The owner generation is not LIVE: retryable, nothing was written (provider callbacks stay unprocessed).
  if (code === "AUTHORITY_GENERATION_MISMATCH") return HttpStatus.SERVICE_UNAVAILABLE;
  if (code === "PROVIDER_TIMEOUT") return HttpStatus.GATEWAY_TIMEOUT;
  if (code === "PROVIDER_UNAVAILABLE") return HttpStatus.BAD_GATEWAY;
  if (code === "VALIDATION_FAILED") return HttpStatus.BAD_REQUEST;
  // Payout destination input errors are the caller's to fix (malformed wallet, unsupported rail,
  // confirmation mismatch); they are not state conflicts, so they must not fall to the PAYOUT_ 409.
  if (
    code === "PAYOUT_DESTINATION_INVALID" ||
    code === "PAYOUT_NETWORK_UNSUPPORTED" ||
    code === "PAYOUT_DESTINATION_MISMATCH"
  ) {
    return HttpStatus.BAD_REQUEST;
  }
  // Phase 06: compliance gates and policy acceptance are authorization-style refusals.
  if (
    code === "POLICY_CHECKOUT_ACCEPTANCE_REQUIRED" ||
    code === "KYC_DATE_OF_BIRTH_INVALID" ||
    code === "KYC_SCREENING_COVERAGE_INCOMPLETE" ||
    code === "POLICY_EFFECTIVE_DATE_INVALID"
  ) {
    return HttpStatus.BAD_REQUEST;
  }
  if (
    code.startsWith("JURISDICTION_") ||
    code.startsWith("SANCTIONS_") ||
    code === "POLICY_ACCEPTANCE_REQUIRED" ||
    code === "KYC_UNDER_MINIMUM_AGE"
  ) {
    return HttpStatus.FORBIDDEN;
  }
  if (
    code === "SECURITY_COORDINATION_UNAVAILABLE" ||
    code === "RISK_FLAG_SCAN_UNAVAILABLE" ||
    code === "ENGINE_UNAVAILABLE" ||
    code === "FEED_UNAVAILABLE" ||
    code === "PERSISTENCE_FAILURE"
  ) {
    return HttpStatus.SERVICE_UNAVAILABLE;
  }
  if (code.endsWith("_NOT_FOUND")) return HttpStatus.NOT_FOUND;
  if (code.includes("PERMISSION_DENIED") || code.includes("SURFACE_DENIED")) {
    return HttpStatus.FORBIDDEN;
  }
  if (
    code === "IDEMPOTENCY_KEY_REQUIRED" ||
    code === "INVALID_ORDER" ||
    code === "INVALID_PROTECTION" ||
    code === "SYMBOL_NOT_TRADABLE" ||
    code.endsWith("_QUANTITY_INVALID")
  ) {
    return HttpStatus.BAD_REQUEST;
  }
  if (code === "ORIGIN_NOT_ALLOWED" || code === "CSRF_VALIDATION_FAILED") {
    return HttpStatus.FORBIDDEN;
  }
  if (
    code.includes("AUTHENTICATION") ||
    code === "REALTIME_TICKET_INVALID" ||
    code === "REALTIME_TICKET_SESSION_INVALID" ||
    code.includes("CREDENTIAL") ||
    code.includes("SESSION") ||
    code.includes("JWT") ||
    code.includes("REFRESH") ||
    code.includes("PREAUTH") ||
    code.includes("SECOND_FACTOR") ||
    code.includes("REAUTH")
  ) {
    return HttpStatus.UNAUTHORIZED;
  }
  if (
    code.startsWith("MARKET_") ||
    code === "FRIDAY_CUTOFF" ||
    code === "TRADING_WEEKEND_CLOSED" ||
    code === "BILLING_NOT_ENTITLED"
  )
    return HttpStatus.CONFLICT;
  if (code.includes("TOKEN_INVALID")) return HttpStatus.BAD_REQUEST;
  return HttpStatus.CONFLICT;
}

function publicException(
  error: unknown,
): Readonly<{ status: number; code: string; message: string; details?: unknown }> {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === "object" && response !== null && !Array.isArray(response)) {
      const row = response as Record<string, unknown>;
      const code = stableCode(row["code"]);
      if (code === null) {
        return {
          status: error.getStatus(),
          code: "REQUEST_FAILED",
          message: "Request failed",
        };
      }
      if (!isKnownPublicCode(code)) {
        return {
          status: error.getStatus() >= 500 ? error.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR,
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred",
        };
      }
      return {
        status: error.getStatus(),
        code,
        message: typeof row["message"] === "string" ? row["message"] : "Request failed",
        ...(row["details"] === undefined ? {} : { details: row["details"] }),
      };
    }
    return { status: error.getStatus(), code: "REQUEST_FAILED", message: "Request failed" };
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = stableCode((error as { code?: unknown }).code);
    if (code !== null) {
      const system = systemException(code);
      if (system !== null) return system;
      if (!isKnownPublicCode(code)) {
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred",
        };
      }
      return {
        status: statusForCode(code),
        code,
        message: error instanceof Error ? error.message : "Request could not be completed",
      };
    }
  }
  if (error instanceof Error) {
    const code = stableCode(error.message);
    if (code !== null && isKnownPublicCode(code)) {
      return { status: statusForCode(code), code, message: "Request could not be completed" };
    }
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: "INTERNAL_ERROR",
    message: "An unexpected error occurred",
  };
}

function logUnexpectedError(
  exception: unknown,
  context: { requestId: string; method: string | undefined; route: string; status: number },
): void {
  try {
    const error =
      exception instanceof Error
        ? {
            name: scrubString(exception.name).slice(0, 100),
            ...(exception.stack === undefined
              ? {}
              : { stack: scrubString(exception.stack).slice(0, 4_000) }),
          }
        : { name: "NonErrorThrown" };
    console.error(
      JSON.stringify({
        event: "api_unexpected_error",
        requestId: context.requestId,
        method: context.method ?? "unknown",
        route: context.route,
        status: context.status,
        error,
      }),
    );
  } catch {
    // Logging must never change the response.
  }
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<
      RequestWithId & RoutedRequestLike & { readonly method?: string }
    >();
    const response = http.getResponse<ErrorResponse>();
    const mapped = publicException(exception);
    // O-01: unexpected server failures go to error tracking with the route template and request
    // id only (no URL, body, headers or user); the shared scrubber still runs on the event.
    // Deliberate 5xx answers (SERVICE_NOT_READY, ENGINE_UNAVAILABLE, DEPENDENCY_*, PROVIDER_*) are
    // operational states that metrics and alerts cover; reporting them would flood the tracker
    // with one event per probe or request during an outage.
    if (
      mapped.status >= 500 &&
      (mapped.code === "INTERNAL_ERROR" || mapped.code === "REQUEST_FAILED")
    ) {
      const route = routeTemplate(request);
      const requestId = request.requestId ?? "unknown";
      reportError(exception, { route, requestId, status: String(mapped.status) });
      // O-03: one local line for every unexpected 5xx, so a deployment without a Sentry DSN still
      // leaves a trace. Only the request id, route template, method and the (scrubbed) error.
      logUnexpectedError(exception, {
        requestId,
        method: request.method,
        route,
        status: mapped.status,
      });
    }
    response.status(mapped.status).json({
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.details === undefined ? {} : { details: mapped.details }),
      },
      meta: { requestId: request.requestId ?? "unknown" },
    });
  }
}

export { publicException };
