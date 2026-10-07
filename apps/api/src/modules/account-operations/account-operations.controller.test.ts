import { describe, expect, it, vi } from "vitest";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));

import type { AdminAuthService } from "../auth/admin/index.js";
import {
  accountDeletionPreviewSchema,
  accountStatusMutationSchema,
  accountListFiltersSchema,
} from "./account-operations.schemas.js";
import { AccountOperationsController } from "./account-operations.controller.js";
import type { AccountOperationsService } from "./account-operations.service.js";

const accountId = "81000000-0000-4000-8000-000000000001";
const csrf = "a".repeat(32);
const request = {
  headers: {
    cookie: `pf_admin_access=token; pf_csrf=${csrf}`,
    origin: "http://localhost:3001",
    "x-csrf-token": csrf,
    "x-correlation-id": "correlation-1",
  },
  requestId: "request-1",
};

function harness() {
  const accounts = {
    changeStatus: vi.fn().mockResolvedValue({ accountId, status: "LOCKED" }),
    list: vi.fn().mockResolvedValue({ items: [], pagination: { limit: 50, offset: 0 } }),
    detail: vi.fn().mockResolvedValue({ account: { id: accountId } }),
    deletionPreview: vi.fn().mockResolvedValue({ previewOnly: true }),
  };
  const auth = {
    authenticate: vi.fn().mockResolvedValue({
      subjectId: "81000000-0000-4000-8000-000000000002",
      sessionId: "81000000-0000-4000-8000-000000000003",
      surface: "ADMIN",
      role: "ADMIN",
      tokenVersion: 1n,
    }),
    authorize: vi.fn().mockResolvedValue(undefined),
  };
  return {
    controller: new AccountOperationsController(
      accounts as unknown as AccountOperationsService,
      auth as unknown as AdminAuthService,
    ),
    accounts,
    auth,
  };
}

describe("Admin account operations boundary", () => {
  it("requires an authenticated principal with the dedicated read permission", async () => {
    const unauthenticated = harness();
    await expect(
      unauthenticated.controller.list({ limit: 50, offset: 0 }, { headers: {} }),
    ).rejects.toThrow("AUTHENTICATION_REQUIRED");
    expect(unauthenticated.accounts.list).not.toHaveBeenCalled();

    const denied = harness();
    denied.auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    await expect(denied.controller.detail(accountId, request)).rejects.toMatchObject({
      code: "ADMIN_PERMISSION_DENIED",
    });
    expect(denied.accounts.detail).not.toHaveBeenCalled();
    expect(denied.auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "ADMIN" }),
      "ACCOUNT_OPERATIONS_READ",
    );
  });

  it("applies CSRF and forwards immutable actor context for an audited preview", async () => {
    const test = harness();
    await expect(
      test.controller.deletionPreview(accountId, { reason: "Assess safe disposal" }, request),
    ).resolves.toMatchObject({ data: { previewOnly: true } });
    expect(test.accounts.deletionPreview).toHaveBeenCalledWith(
      accountId,
      {
        actorId: "81000000-0000-4000-8000-000000000002",
        actorRole: "ADMIN",
        sessionId: "81000000-0000-4000-8000-000000000003",
        requestId: "request-1",
        correlationId: "correlation-1",
      },
      "Assess safe disposal",
    );
  });

  it("rejects a preview without CSRF before authorization or persistence", async () => {
    const test = harness();
    await expect(
      test.controller.deletionPreview(
        accountId,
        { reason: "Assess safe disposal" },
        { headers: { cookie: "pf_admin_access=token", origin: "http://localhost:3001" } },
      ),
    ).rejects.toBeDefined();
    expect(test.auth.authenticate).not.toHaveBeenCalled();
    expect(test.accounts.deletionPreview).not.toHaveBeenCalled();
  });

  it("validates bounded filters and a meaningful preview reason", () => {
    expect(
      accountListFiltersSchema.safeParse({ limit: 101, offset: 0, status: "ACTIVE" }).success,
    ).toBe(false);
    expect(accountListFiltersSchema.safeParse({ query: "%", limit: 25, offset: 0 }).success).toBe(
      true,
    );
    expect(accountDeletionPreviewSchema.safeParse({ reason: "no" }).success).toBe(false);
    expect(
      accountDeletionPreviewSchema.safeParse({ reason: "Data retention review" }).success,
    ).toBe(true);
  });
  it("requires management permission and CSRF for lock and unlock and forwards authenticated actor", async () => {
    const test = harness();
    const input = { reason: "Review requested", idempotencyKey: accountId };
    await test.controller.lock(accountId, input, request);
    expect(test.auth.authorize).toHaveBeenCalledWith(
      expect.anything(),
      "ACCOUNT_OPERATIONS_MANAGE",
    );
    expect(test.accounts.changeStatus).toHaveBeenCalledWith(
      accountId,
      "LOCK",
      input,
      expect.objectContaining({
        actorId: "81000000-0000-4000-8000-000000000002",
        sessionId: "81000000-0000-4000-8000-000000000003",
        requestId: "request-1",
      }),
    );
    const denied = harness();
    denied.auth.authorize.mockRejectedValue(new Error("ADMIN_PERMISSION_DENIED"));
    await expect(denied.controller.unlock(accountId, input, request)).rejects.toThrow(
      "ADMIN_PERMISSION_DENIED",
    );
    expect(denied.accounts.changeStatus).not.toHaveBeenCalled();
    const csrfMissing = harness();
    await expect(
      csrfMissing.controller.lock(accountId, input, {
        headers: { cookie: "pf_admin_access=token" },
      }),
    ).rejects.toBeDefined();
    expect(csrfMissing.accounts.changeStatus).not.toHaveBeenCalled();
    expect(accountStatusMutationSchema.safeParse({ ...input, reason: "no" }).success).toBe(false);
    expect(accountStatusMutationSchema.safeParse({ ...input, actorId: accountId }).success).toBe(
      false,
    );
  });
});
