import "reflect-metadata";
import {
  Controller,
  Get,
  HttpException,
  Module,
  type ExecutionContext,
  type INestApplication,
} from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../http/api-error.filter.js";
import { RuntimeClients } from "../infrastructure/runtime-clients.js";
import {
  PaymentIpnSignatureError,
  ReceivePaymentIpnUseCase,
} from "../../modules/commerce/application/receive-payment-ipn.js";
import { NowPaymentsIpnController } from "../../modules/commerce/presentation/nowpayments-ipn.controller.js";
import {
  AdminRoute,
  InternalRoute,
  Public,
  SupportRoute,
  TraderRoute,
  readRouteAudience,
} from "./route-audience.js";
import { RouteAudienceGuard } from "./route-audience.guard.js";

const REASON = "Fixture route that visitors call without any session.";

function context(controller: object, handler: unknown): ExecutionContext {
  return {
    getType: () => "http",
    getClass: () => controller,
    getHandler: () => handler,
  } as unknown as ExecutionContext;
}

const proto = (controller: abstract new (...args: never[]) => object) =>
  controller.prototype as Record<string, unknown>;

function refusal(run: () => unknown): HttpException {
  let caught: unknown = null;
  try {
    run();
  } catch (error: unknown) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(HttpException);
  return caught as HttpException;
}

class Unmarked {
  handler() {
    return "ok";
  }
}

@TraderRoute()
class TraderClass {
  read() {
    return "ok";
  }
  @Public(REASON)
  open() {
    return "ok";
  }
}

class PerMethod {
  @Public(REASON)
  publicRoute() {
    return "ok";
  }
  @TraderRoute()
  traderRoute() {
    return "ok";
  }
  @AdminRoute()
  adminRoute() {
    return "ok";
  }
  @SupportRoute()
  supportRoute() {
    return "ok";
  }
  @InternalRoute()
  internalRoute() {
    return "ok";
  }
}

describe("route audience markers (A-01)", () => {
  it("reads no audience from an unmarked handler", () => {
    expect(readRouteAudience(proto(Unmarked)["handler"], Unmarked)).toBeUndefined();
  });

  it("reads each of the five audiences from a method marker", () => {
    const read = (name: string) => readRouteAudience(proto(PerMethod)[name], PerMethod)?.kind;
    expect(read("publicRoute")).toBe("PUBLIC");
    expect(read("traderRoute")).toBe("TRADER");
    expect(read("adminRoute")).toBe("ADMIN");
    expect(read("supportRoute")).toBe("SUPPORT");
    expect(read("internalRoute")).toBe("INTERNAL");
    expect(readRouteAudience(proto(PerMethod)["publicRoute"], PerMethod)).toEqual({
      kind: "PUBLIC",
      reason: REASON,
    });
  });

  it("lets a method marker override the class marker", () => {
    expect(readRouteAudience(proto(TraderClass)["read"], TraderClass)?.kind).toBe("TRADER");
    expect(readRouteAudience(proto(TraderClass)["open"], TraderClass)?.kind).toBe("PUBLIC");
  });

  it("refuses two markers on the same method or class when the class loads", () => {
    expect(() => {
      class TwoOnMethod {
        @TraderRoute()
        @AdminRoute()
        handler() {
          return "ok";
        }
      }
      return TwoOnMethod;
    }).toThrow("ROUTE_AUDIENCE_DUPLICATE");
    expect(() => {
      @Public(REASON)
      @InternalRoute()
      class TwoOnClass {}
      return TwoOnClass;
    }).toThrow("ROUTE_AUDIENCE_DUPLICATE");
  });

  it("refuses a public marker without a reason of at least 20 characters", () => {
    expect(() => Public("too short")).toThrow("ROUTE_AUDIENCE_PUBLIC_REASON_REQUIRED");
    expect(() => Public("                         ")).toThrow(
      "ROUTE_AUDIENCE_PUBLIC_REASON_REQUIRED",
    );
  });
});

describe("RouteAudienceGuard (A-01)", () => {
  const guard = new RouteAudienceGuard();

  it("denies a handler without a marker with 403 ROUTE_AUDIENCE_UNDECLARED", () => {
    const error = refusal(() => guard.canActivate(context(Unmarked, proto(Unmarked)["handler"])));
    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toMatchObject({ code: "ROUTE_AUDIENCE_UNDECLARED" });
  });

  it("allows each of the five audiences and does no authentication itself", () => {
    for (const name of [
      "publicRoute",
      "traderRoute",
      "adminRoute",
      "supportRoute",
      "internalRoute",
    ]) {
      expect(guard.canActivate(context(PerMethod, proto(PerMethod)[name]))).toBe(true);
    }
  });

  it("allows a handler covered by its class marker", () => {
    expect(guard.canActivate(context(TraderClass, proto(TraderClass)["read"]))).toBe(true);
  });
});

describe("RouteAudienceGuard in a Nest application (A-01)", () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app !== undefined) await app.close();
    app = undefined;
  });

  it("answers 403 for a route without a marker and 200 for a marked route", async () => {
    @Controller("fixture")
    class FixtureController {
      @Get("unmarked")
      unmarked() {
        return { reached: true };
      }
      @Get("marked")
      @TraderRoute()
      marked() {
        return { reached: true };
      }
    }
    @Module({
      controllers: [FixtureController],
      providers: [
        { provide: APP_FILTER, useClass: ApiErrorFilter },
        { provide: APP_GUARD, useClass: RouteAudienceGuard },
      ],
    })
    class FixtureModule {}

    app = await NestFactory.create(FixtureModule, { logger: false, abortOnError: false });
    await app.listen(0, "127.0.0.1");
    const origin = await app.getUrl();

    // Through the production error filter, so the refusal keeps its 403 and its public code.
    const denied = await fetch(`${origin}/fixture/unmarked`);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "ROUTE_AUDIENCE_UNDECLARED" } });
    const allowed = await fetch(`${origin}/fixture/marked`);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ reached: true });
  });

  it("lets the NOWPayments webhook answer its own 401 for a bad signature", async () => {
    const execute = vi.fn(() => Promise.reject(new PaymentIpnSignatureError()));
    const clients = {
      redis: { isOpen: true, isReady: true, eval: vi.fn(() => Promise.resolve([1, 60])) },
      connect: vi.fn(() => Promise.resolve()),
    };
    @Module({
      controllers: [NowPaymentsIpnController],
      providers: [
        { provide: ReceivePaymentIpnUseCase, useValue: { execute } },
        { provide: RuntimeClients, useValue: clients },
        { provide: APP_FILTER, useClass: ApiErrorFilter },
        { provide: APP_GUARD, useClass: RouteAudienceGuard },
      ],
    })
    class WebhookModule {}

    app = await NestFactory.create(WebhookModule, {
      logger: false,
      abortOnError: false,
      rawBody: true,
    });
    await app.listen(0, "127.0.0.1");
    const origin = await app.getUrl();

    const response = await fetch(`${origin}/webhooks/payments/nowpayments`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-nowpayments-sig": "0".repeat(128) },
      body: JSON.stringify({ payment_id: 1 }),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: "PAYMENT_CALLBACK_SIGNATURE_INVALID" },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
