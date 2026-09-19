import {
  Catch,
  HttpException,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import type { RequestWithId } from "./request-id.js";

interface ErrorResponse {
  status(code: number): ErrorResponse;
  json(body: unknown): void;
}

function stableCode(value: unknown): string | null {
  return typeof value === "string" && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(value) ? value : null;
}

function statusForCode(code: string): number {
  if (code === "RATE_LIMITED") return HttpStatus.TOO_MANY_REQUESTS;
  if (code === "PROVIDER_TIMEOUT") return HttpStatus.GATEWAY_TIMEOUT;
  if (code === "PROVIDER_UNAVAILABLE") return HttpStatus.BAD_GATEWAY;
  if (code === "VALIDATION_FAILED") return HttpStatus.BAD_REQUEST;
  if (
    code === "SECURITY_COORDINATION_UNAVAILABLE" ||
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
      return {
        status: error.getStatus(),
        code: stableCode(row["code"]) ?? "REQUEST_FAILED",
        message: typeof row["message"] === "string" ? row["message"] : "Request failed",
        ...(row["details"] === undefined ? {} : { details: row["details"] }),
      };
    }
    return { status: error.getStatus(), code: "REQUEST_FAILED", message: "Request failed" };
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = stableCode((error as { code?: unknown }).code);
    if (code !== null) {
      return {
        status: statusForCode(code),
        code,
        message: error instanceof Error ? error.message : "Request could not be completed",
      };
    }
  }
  if (error instanceof Error) {
    const code = stableCode(error.message);
    if (code !== null) {
      return { status: statusForCode(code), code, message: "Request could not be completed" };
    }
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: "INTERNAL_ERROR",
    message: "An unexpected error occurred",
  };
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithId>();
    const response = http.getResponse<ErrorResponse>();
    const mapped = publicException(exception);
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
