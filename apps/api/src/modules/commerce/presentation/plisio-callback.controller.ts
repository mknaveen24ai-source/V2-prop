import { Controller, HttpCode, Post, Req } from "@nestjs/common";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import {
  assertRateLimit,
  rateLimitFingerprint,
  RedisSecurityCoordinator,
} from "../../../platform/security/redis-security.js";
import { ProcessPlisioCallbackUseCase } from "../application/index.js";

interface RawCallbackRequest {
  readonly rawBody?: Buffer;
  readonly ip?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

@Controller("webhooks/payments")
export class PlisioCallbackController {
  constructor(
    private readonly callback: ProcessPlisioCallbackUseCase,
    private readonly clients: RuntimeClients,
  ) {}

  @Post("plisio")
  @HttpCode(200)
  async receive(@Req() request: RawCallbackRequest) {
    const userAgent = request.headers["user-agent"];
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      "plisio-callback",
      rateLimitFingerprint(
        request.ip ?? "unknown",
        Array.isArray(userAgent) ? userAgent.join(",") : (userAgent ?? "unknown"),
      ),
      300,
      60,
    );
    if (!Buffer.isBuffer(request.rawBody)) throw new Error("PAYMENT_CALLBACK_RAW_BODY_REQUIRED");
    await this.callback.execute(request.rawBody);
    return Object.freeze({ received: true });
  }
}
