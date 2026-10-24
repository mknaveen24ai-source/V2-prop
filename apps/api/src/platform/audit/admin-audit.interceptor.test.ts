import "reflect-metadata";
import type { CallHandler, ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { defer, lastValueFrom } from "rxjs";
import { describe, expect, it } from "vitest";
import type { RuntimeClients } from "../infrastructure/runtime-clients.js";
import { acknowledgeExternalAdminAuditEvent, currentAdminAudit } from "./admin-audit.context.js";
import { AdminAuditInterceptor } from "./admin-audit.interceptor.js";

class ProbeController {
  readonly handler = (): void => undefined;
}

const handlerFunction = Object.defineProperty(() => undefined, "name", { value: "handler" });

function harness(audited = true) {
  const request = {
    ip: "203.0.113.5",
    requestId: "request-id-for-interceptor-test",
    params: { id: "target-7" },
    headers: { "user-agent": "interceptor-test" },
  };
  const reflector = {
    get: () => (audited ? { action: "PROBE", targetType: "PROBE", targetParam: "id" } : undefined),
  } as unknown as Reflector;
  const interceptor = new AdminAuditInterceptor(reflector, {} as RuntimeClients);
  const context = {
    getType: () => "http",
    getHandler: () => handlerFunction,
    getClass: () => ProbeController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return (run: () => unknown) =>
    lastValueFrom(
      interceptor.intercept(context, {
        handle: () => defer(() => Promise.resolve(run())),
      } as CallHandler),
    );
}

describe("AdminAuditInterceptor", () => {
  it("exposes the server-derived request context to the handler", async () => {
    let seen: ReturnType<typeof currentAdminAudit>;
    const outcome = harness()(() => {
      seen = currentAdminAudit();
      acknowledgeExternalAdminAuditEvent();
      return "done";
    });
    await expect(outcome).resolves.toBe("done");
    expect(seen).toMatchObject({
      handler: "ProbeController.handler",
      surface: "ADMIN",
      action: "PROBE",
      routeTargetId: "target-7",
      ip: "203.0.113.5",
      userAgent: "interceptor-test",
      requestId: "request-id-for-interceptor-test",
    });
  });

  it("is satisfied by an acknowledged external (Engine) audit event", async () => {
    await expect(
      harness()(() => {
        acknowledgeExternalAdminAuditEvent();
        return 1;
      }),
    ).resolves.toBe(1);
  });

  it("fails a handler that succeeded without recording or acknowledging, in test mode", async () => {
    await expect(harness()(() => 1)).rejects.toThrow(
      "ADMIN_AUDIT_NOT_RECORDED: ProbeController.handler",
    );
  });

  it("does not touch handlers that are not audited", async () => {
    let inside: unknown = "unset";
    await expect(
      harness(false)(() => {
        inside = currentAdminAudit();
        return 2;
      }),
    ).resolves.toBe(2);
    expect(inside).toBeUndefined();
  });
});
