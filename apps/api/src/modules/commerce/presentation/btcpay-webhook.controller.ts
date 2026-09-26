import { Controller, Headers, Inject, Post, Req } from "@nestjs/common";
import { ProcessBtcPayWebhookUseCase } from "../application/index.js";

interface RawWebhookRequest {
  readonly rawBody?: Buffer;
}

@Controller("webhooks/payments")
export class BtcPayWebhookController {
  constructor(
    @Inject(ProcessBtcPayWebhookUseCase) private readonly webhook: ProcessBtcPayWebhookUseCase,
  ) {}

  @Post("btcpay")
  async receive(
    @Headers("btcpay-sig") signature: string | undefined,
    @Req() request: RawWebhookRequest,
  ) {
    if (!Buffer.isBuffer(request.rawBody)) throw new Error("PAYMENT_WEBHOOK_RAW_BODY_REQUIRED");
    await this.webhook.execute(request.rawBody, signature);
    return Object.freeze({ received: true });
  }
}
