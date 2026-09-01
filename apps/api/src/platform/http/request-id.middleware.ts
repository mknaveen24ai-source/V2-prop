import { Injectable, type NestMiddleware } from "@nestjs/common";
import { attachRequestId, type RequestWithId, type ResponseWithHeader } from "./request-id.js";

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(request: RequestWithId, response: ResponseWithHeader, next: () => void): void {
    attachRequestId(request, response);
    next();
  }
}
