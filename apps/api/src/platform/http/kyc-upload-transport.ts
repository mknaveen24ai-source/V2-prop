import type { IncomingMessage } from "node:http";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { ApiConfig } from "@propfirm/config/server";
import { TraderAuthService } from "../../modules/auth/trader/trader-auth.service.js";
import { headerValue, parseCookies } from "../../modules/auth/shared/index.js";
import { AUTH_COOKIES } from "../security/auth-surface.js";
import { assertCsrf } from "../security/origin-csrf.js";
import { publicException } from "./api-error.filter.js";

import { KYC_UPLOAD_MAX_TRANSPORT_BYTES } from "../../modules/compliance/domain/kyc-upload-limits.js";

interface TransportRequest extends IncomingMessage {
  readonly originalUrl?: string;
  readonly requestId?: string;
}
interface TransportResponse {
  status(status: number): TransportResponse;
  json(body: unknown): void;
}

function isKycSubmission(request: TransportRequest): boolean {
  const pathname = (request.originalUrl ?? request.url ?? "").split("?")[0];
  return (
    request.method === "POST" && /^\/api\/v1\/kyc\/[^/]+\/submissions\/?$/iu.test(pathname ?? "")
  );
}
function isJson(request: IncomingMessage): boolean {
  return /^application\/json(?:\s*;|$)/iu.test(request.headers["content-type"] ?? "");
}
function respond(
  response: TransportResponse,
  request: TransportRequest,
  status: number,
  code: string,
  message: string,
) {
  response
    .status(status)
    .json({ error: { code, message }, meta: { requestId: request.requestId ?? "unknown" } });
}

/** Must run before app.init/listen, with Nest's automatic bodyParser disabled. */
export function configureKycUploadTransport(
  app: NestExpressApplication,
  config: Pick<ApiConfig, "corsAllowedOrigins" | "cookies">,
  authenticate: Pick<TraderAuthService, "authenticate"> = app.get(TraderAuthService),
): void {
  app.use(
    async (
      request: TransportRequest,
      response: TransportResponse,
      next: (error?: unknown) => void,
    ) => {
      if (!isKycSubmission(request)) return next();
      // Reject known oversized bodies from their headers without consuming them.
      const length = request.headers["content-length"];
      if (length !== undefined && Number(length) > KYC_UPLOAD_MAX_TRANSPORT_BYTES) {
        respond(response, request, 413, "REQUEST_TOO_LARGE", "Request payload is too large");
        return;
      }
      try {
        const cookies = parseCookies(request.headers["cookie"]);
        assertCsrf({
          origin: headerValue(request.headers["origin"]),
          allowedOrigins: config.corsAllowedOrigins,
          cookieToken: cookies[config.cookies.csrfCookieName],
          headerToken: headerValue(request.headers["x-csrf-token"]),
        });
        const access = cookies[AUTH_COOKIES.TRADER.access];
        if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
        await authenticate.authenticate(access);
        next();
      } catch (error: unknown) {
        const mapped = publicException(error);
        respond(response, request, mapped.status, mapped.code, mapped.message);
      }
    },
  );
  // Nest's verify hook retains rawBody for provider signature validation.
  app.useBodyParser("json", {
    limit: KYC_UPLOAD_MAX_TRANSPORT_BYTES,
    inflate: false,
    type: (request: TransportRequest) => isKycSubmission(request) && isJson(request),
  });
  app.useBodyParser("json", {
    limit: "100kb",
    type: (request: TransportRequest) => !isKycSubmission(request) && isJson(request),
  });
  app.useBodyParser("urlencoded", { limit: "100kb", extended: true });
  app.use(
    (
      error: unknown,
      request: TransportRequest,
      response: TransportResponse,
      next: (error?: unknown) => void,
    ) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "type" in error &&
        error.type === "entity.too.large"
      ) {
        respond(response, request, 413, "REQUEST_TOO_LARGE", "Request payload is too large");
        return;
      }
      next(error);
    },
  );
}
