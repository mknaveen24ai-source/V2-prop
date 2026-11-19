import {
  HttpException,
  HttpStatus,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { readRouteAudience } from "./route-audience.js";

/**
 * A-01 default deny: a handler without an audience marker (`@Public`, `@TraderRoute`,
 * `@AdminRoute`, `@SupportRoute`, `@InternalRoute`) is refused with 403. The guard reads metadata
 * only: no I/O and no authentication. The handlers keep their own session, internal-token and
 * signature checks. Registered as the first `APP_GUARD`.
 */
@Injectable()
export class RouteAudienceGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (readRouteAudience(context.getHandler(), context.getClass()) === undefined) {
      throw new HttpException(
        {
          code: "ROUTE_AUDIENCE_UNDECLARED",
          message: "This route does not declare who may call it",
        },
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
  }
}
