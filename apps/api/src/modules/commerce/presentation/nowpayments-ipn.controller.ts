import { Controller, HttpCode, HttpException, Post, Req } from "@nestjs/common";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import {
  assertRateLimit,
  rateLimitFingerprint,
  RedisSecurityCoordinator,
} from "../../../platform/security/redis-security.js";
import {
  PaymentIpnRejectedError,
  PaymentIpnSignatureError,
  ReceivePaymentIpnUseCase,
} from "../application/receive-payment-ipn.js";
import { CommerceDomainError } from "../domain/commerce-domain.js";
import { Public } from "../../../platform/security/route-audience.js";

interface RawCallbackRequest {
  readonly rawBody?: Buffer;
  readonly ip?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly rawHeaders?: readonly string[];
}

/** Header the provider signs with (HMAC-SHA512); exactly one value is accepted. */
const SIGNATURE_HEADER = "x-nowpayments-sig";
const MAXIMUM_BODY_BYTES = 65_536;

function refusal(status: number, code: string, message: string): HttpException {
  return new HttpException({ code, message }, status);
}

/** Every occurrence of the signature header, so a repeated header cannot be collapsed. */
function signatureValues(request: RawCallbackRequest): string | string[] | undefined {
  const raw = request.rawHeaders;
  if (raw !== undefined) {
    const values: string[] = [];
    for (let index = 0; index + 1 < raw.length; index += 2) {
      if (raw[index]?.toLowerCase() === SIGNATURE_HEADER) values.push(raw[index + 1] ?? "");
    }
    if (values.length > 1) return values;
    if (values.length === 1) return values[0];
    return undefined;
  }
  return request.headers[SIGNATURE_HEADER];
}

/**
 * NOWPayments IPN receiver (design section 9). Verify, one durable INSERT ... ON CONFLICT, then
 * 200. Nothing is processed inline (three second budget): the scheduler drains the inbox. A
 * database failure answers 503 so the provider retries; a bad signature answers 401.
 */
@Public(
  "NOWPayments calls this webhook without a session; the handler verifies the HMAC-SHA512 signature.",
)
@Controller("webhooks/payments")
export class NowPaymentsIpnController {
  constructor(
    private readonly receiver: ReceivePaymentIpnUseCase,
    private readonly clients: RuntimeClients,
  ) {}

  @Post("nowpayments")
  @HttpCode(200)
  async receive(@Req() request: RawCallbackRequest) {
    const userAgent = request.headers["user-agent"];
    const sourceFingerprint = rateLimitFingerprint(
      request.ip ?? "unknown",
      Array.isArray(userAgent) ? userAgent.join(",") : (userAgent ?? "unknown"),
    );
    // R-06: on a cold process the Redis client is not open yet; connect before the rate limit.
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      "nowpayments-ipn",
      sourceFingerprint,
      300,
      60,
    );
    if (!Buffer.isBuffer(request.rawBody)) {
      throw refusal(400, "PAYMENT_CALLBACK_RAW_BODY_REQUIRED", "A raw callback body is required");
    }
    const declared = request.headers["content-length"];
    const declaredLength = Number(Array.isArray(declared) ? declared[0] : declared);
    if (
      request.rawBody.length > MAXIMUM_BODY_BYTES ||
      (Number.isFinite(declaredLength) && declaredLength > MAXIMUM_BODY_BYTES)
    ) {
      throw refusal(413, "PAYMENT_CALLBACK_TOO_LARGE", "Payment callback body is too large");
    }
    const contentType = request.headers["content-type"];
    const mediaType = (Array.isArray(contentType) ? contentType[0] : contentType)
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (mediaType !== "application/json") {
      throw refusal(400, "PAYMENT_CALLBACK_CONTENT_TYPE", "Callbacks must be application/json");
    }
    const signatureHeader = signatureValues(request);
    // A repeated signature header is ambiguous: refused without any verification or database work.
    if (Array.isArray(signatureHeader)) {
      throw refusal(400, "PAYMENT_CALLBACK_SIGNATURE_HEADER", "Exactly one signature is required");
    }
    try {
      await this.receiver.execute({
        rawBody: request.rawBody,
        signatureHeader,
        sourceFingerprint,
      });
    } catch (error: unknown) {
      if (error instanceof PaymentIpnSignatureError) {
        throw refusal(401, error.code, "Payment callback signature is invalid");
      }
      if (error instanceof PaymentIpnRejectedError) {
        throw refusal(400, error.code, "Payment callback cannot be stored");
      }
      if (error instanceof CommerceDomainError && error.code === "PAYMENT_CALLBACK_TOO_LARGE") {
        throw refusal(413, "PAYMENT_CALLBACK_TOO_LARGE", "Payment callback body is too large");
      }
      // The database (or anything else) failed before the durable commit: nothing was stored.
      throw refusal(503, "PAYMENT_CALLBACK_UNAVAILABLE", "Payment callback could not be stored");
    }
    return Object.freeze({ received: true });
  }
}
