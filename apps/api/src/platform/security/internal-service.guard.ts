import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";

interface InternalRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

/**
 * S-13: authenticates an internal (Worker or Engine) caller before any pipe parses the request.
 * A Nest guard runs before pipes, so a caller without the shared service secret, or a browser
 * (an Origin header), gets INTERNAL_AUTHENTICATION_FAILED whatever the body or parameters hold.
 * The comparison stays `isInternalServiceAuthorized` (constant time). Apply it with
 * `@UseGuards(InternalServiceGuard)` beside `@InternalRoute()`.
 */
@Injectable()
export class InternalServiceGuard implements CanActivate {
  private readonly config = loadApiConfig();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<InternalRequest>();
    const authorization = request.headers["authorization"];
    if (
      request.headers["origin"] !== undefined ||
      typeof authorization !== "string" ||
      !isInternalServiceAuthorized(authorization, this.config.internal.authSecret)
    ) {
      const error = new Error("Internal service authentication failed") as Error & { code: string };
      error.code = "INTERNAL_AUTHENTICATION_FAILED";
      throw error;
    }
    return true;
  }
}
