import { describe, expect, it, vi } from "vitest";
import type { SessionPrincipal } from "../../../platform/security/auth-surface.js";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));

import { AdminCompetitionsController } from "../../competitions/admin-competitions.controller.js";
import { AdminPrivilegedActionPolicy } from "../../admin-governance/admin-privileged-action.policy.js";
import { AdminKycApiController } from "../../compliance/presentation/admin-kyc-api.controller.js";
import { AdminBundleApiController } from "../../commerce/presentation/admin-bundle-api.controller.js";
import { AdminInventoryApiController } from "../../commerce/presentation/admin-inventory-api.controller.js";
import { AdminPaymentApiController } from "../../commerce/presentation/admin-payment-api.controller.js";
import { AdminProductApiController } from "../../commerce/presentation/admin-product-api.controller.js";
import { AdminUniversalFundedController } from "../../funded/presentation/universal-funded-api.controller.js";
import { AdminPayoutApiController } from "../../payouts/presentation/payout-api.controller.js";
import type { AdminPermission } from "./admin-permissions.js";

const identifier = "10000000-0000-4000-8000-000000000001";
const csrf = "a".repeat(32);
const readRequest = Object.freeze({
  headers: { cookie: "pf_admin_access=token" },
  requestId: "request-1",
});
const mutationRequest = Object.freeze({
  headers: {
    cookie: `pf_admin_access=token; pf_csrf=${csrf}`,
    origin: "http://localhost:3001",
    "x-csrf-token": csrf,
  },
  requestId: "request-1",
});

function authDouble() {
  return {
    authenticate: vi.fn().mockResolvedValue({
      subjectId: "admin-1",
      sessionId: "session-1",
      surface: "ADMIN",
      role: "ADMIN",
      tokenVersion: 1n,
    }),
    authorize: vi.fn().mockResolvedValue(undefined),
    authorizeSuperAdmin: vi.fn(),
    consumeReauthProof: vi.fn().mockResolvedValue(undefined),
  };
}

interface AuthorizationCase {
  readonly name: string;
  readonly permission: AdminPermission;
  readonly invoke: () => Promise<unknown>;
  readonly serviceCall: ReturnType<typeof vi.fn>;
  readonly authorize: ReturnType<typeof vi.fn>;
}

function readCases(): readonly AuthorizationCase[] {
  const cases: AuthorizationCase[] = [];
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue([]);
    const controller = new AdminKycApiController(
      { adminQueue: serviceCall } as never,
      auth as never,
    );
    cases.push({
      name: "KYC queue",
      permission: "KYC_READ",
      invoke: () => controller.queue(readRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({ items: [] });
    const controller = new AdminPaymentApiController(
      { list: serviceCall } as never,
      {} as never,
      auth as never,
    );
    cases.push({
      name: "payment operations list",
      permission: "PAYMENTS_READ",
      invoke: () =>
        controller.list(
          {
            limit: 50,
            offset: 0,
          },
          readRequest,
        ),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue([]);
    const controller = new AdminProductApiController({ list: serviceCall } as never, auth as never);
    cases.push({
      name: "product catalog",
      permission: "PRODUCTS_READ",
      invoke: () => controller.list(readRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue([]);
    const controller = new AdminInventoryApiController(
      { list: serviceCall } as never,
      auth as never,
    );
    cases.push({
      name: "inventory windows",
      permission: "INVENTORY_READ",
      invoke: () => controller.list(readRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue([]);
    const controller = new AdminBundleApiController({ list: serviceCall } as never, auth as never);
    cases.push({
      name: "bundle catalog",
      permission: "BUNDLES_READ",
      invoke: () => controller.list(readRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue([]);
    const controller = new AdminUniversalFundedController(
      { list: serviceCall } as never,
      auth as never,
    );
    cases.push({
      name: "funded accounts",
      permission: "FUNDED_READ",
      invoke: () => controller.list(readRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue([]);
    const controller = new AdminPayoutApiController(
      { adminQueue: serviceCall } as never,
      {} as never,
      auth as never,
    );
    cases.push({
      name: "payout queue",
      permission: "PAYOUTS_READ",
      invoke: () => controller.queue(readRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue([]);
    const controller = new AdminCompetitionsController(
      { listForAdmin: serviceCall } as never,
      auth as never,
      {} as never,
    );
    cases.push({
      name: "competition catalog",
      permission: "COMPETITIONS_READ",
      invoke: () => controller.list({ limit: 50, offset: 0 } as never, readRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  return cases;
}

function mutationCases(): readonly AuthorizationCase[] {
  const cases: AuthorizationCase[] = [];
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({});
    const controller = new AdminKycApiController(
      { startReview: serviceCall } as never,
      auth as never,
    );
    cases.push({
      name: "KYC review claim",
      permission: "KYC_REVIEW",
      invoke: () => controller.start(identifier, { expectedVersion: "1" }, mutationRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({});
    const controller = new AdminPaymentApiController(
      { keepInManualReview: serviceCall } as never,
      {} as never,
      auth as never,
    );
    cases.push({
      name: "payment manual review",
      permission: "PAYMENTS_REVIEW",
      invoke: () =>
        controller.manualReview(
          identifier,
          { reason: "Provider evidence needs human review" },
          mutationRequest,
        ),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({});
    const controller = new AdminProductApiController(
      { publish: serviceCall } as never,
      auth as never,
    );
    cases.push({
      name: "product rule publication",
      permission: "PRODUCTS_MANAGE",
      invoke: () => controller.publish(identifier, {} as never, mutationRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({});
    const controller = new AdminInventoryApiController(
      { create: serviceCall } as never,
      auth as never,
    );
    cases.push({
      name: "inventory window creation",
      permission: "INVENTORY_MANAGE",
      invoke: () => controller.create({} as never, mutationRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({});
    const controller = new AdminUniversalFundedController(
      { activatePending: serviceCall } as never,
      auth as never,
    );
    cases.push({
      name: "funded activation",
      permission: "FUNDED_MANAGE",
      invoke: () =>
        controller.activate(identifier, { reason: "Qualification reviewed" }, mutationRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({});
    const controller = new AdminPayoutApiController(
      { transition: serviceCall } as never,
      {} as never,
      auth as never,
    );
    cases.push({
      name: "payout transition",
      permission: "PAYOUTS_MANAGE",
      invoke: () =>
        controller.transition(
          identifier,
          { action: "REJECT", expectedVersion: "1", reason: "Compliance review failed" } as never,
          undefined,
          mutationRequest,
        ),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  {
    const auth = authDouble();
    const serviceCall = vi.fn().mockResolvedValue({});
    const controller = new AdminCompetitionsController(
      { create: serviceCall } as never,
      auth as never,
      {} as never,
    );
    cases.push({
      name: "competition creation",
      permission: "COMPETITIONS_MANAGE",
      invoke: () => controller.create({} as never, mutationRequest),
      serviceCall,
      authorize: auth.authorize,
    });
  }
  return cases;
}

describe("Admin operational permission boundaries", () => {
  for (const testCase of readCases()) {
    it(`denies ${testCase.name} before operational data is read`, async () => {
      testCase.authorize.mockRejectedValue(
        Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
      );
      await expect(testCase.invoke()).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
      expect(testCase.authorize).toHaveBeenCalledWith(
        expect.objectContaining({ surface: "ADMIN" }),
        testCase.permission,
      );
      expect(testCase.serviceCall).not.toHaveBeenCalled();
    });
  }

  for (const testCase of mutationCases()) {
    it(`denies ${testCase.name} before state is mutated`, async () => {
      testCase.authorize.mockRejectedValue(
        Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
      );
      await expect(testCase.invoke()).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
      expect(testCase.authorize).toHaveBeenCalledWith(
        expect.objectContaining({ surface: "ADMIN" }),
        testCase.permission,
      );
      expect(testCase.serviceCall).not.toHaveBeenCalled();
    });
  }

  it("allows a scoped Admin to create and edit competition drafts", async () => {
    const auth = authDouble();
    const create = vi.fn().mockResolvedValue({ id: identifier });
    const update = vi.fn().mockResolvedValue({ id: identifier });
    const controller = new AdminCompetitionsController(
      { create, update } as never,
      auth as never,
      { authorize: vi.fn() } as never,
    );

    await expect(
      controller.create({ title: "Draft competition" } as never, mutationRequest),
    ).resolves.toMatchObject({ data: { id: identifier } });
    await expect(
      controller.update(
        identifier,
        { title: "Updated draft", changeSummary: "Reviewed schedule" },
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });

    expect(auth.authorize).toHaveBeenCalledTimes(2);
    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ADMIN" }),
      "COMPETITIONS_MANAGE",
    );
    expect(auth.authorizeSuperAdmin).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ adminId: "admin-1", actorRole: "ADMIN" }),
    );
    expect(update).toHaveBeenCalledWith(
      identifier,
      expect.anything(),
      expect.objectContaining({ adminId: "admin-1", actorRole: "ADMIN" }),
    );
  });

  it("allows scoped competition governance only after reauthentication", async () => {
    const auth = authDouble();
    const openRegistration = vi.fn().mockResolvedValue({ id: identifier });
    const enqueueAction = vi.fn().mockResolvedValue({ id: identifier });
    const privileged = vi.fn();
    const controller = new AdminCompetitionsController(
      { openRegistration, enqueueAction } as never,
      auth as never,
      { authorize: privileged } as never,
    );
    const input = {
      reason: "Competition state reviewed",
      confirmation: "OPEN REGISTRATION",
      idempotencyKey: "competition-governance-1",
    };

    await expect(
      controller.openRegistration(identifier, input, "proof-open", mutationRequest),
    ).resolves.toMatchObject({ data: { id: identifier } });
    await expect(
      controller.action(
        identifier,
        "REBUILD_RANKING",
        { ...input, confirmation: "REBUILD RANKING" },
        "proof-rebuild",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });
    await expect(
      controller.action(
        identifier,
        "RECONCILE",
        { ...input, confirmation: "RECONCILE COMPETITION" },
        "proof-reconcile",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });

    expect(auth.authorize).toHaveBeenCalledTimes(3);
    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ADMIN" }),
      "COMPETITIONS_MANAGE",
    );
    expect(auth.consumeReauthProof).toHaveBeenNthCalledWith(
      1,
      "proof-open",
      expect.objectContaining({ role: "ADMIN" }),
      "COMPETITION_GOVERNANCE",
    );
    expect(auth.consumeReauthProof).toHaveBeenNthCalledWith(
      2,
      "proof-rebuild",
      expect.objectContaining({ role: "ADMIN" }),
      "COMPETITION_GOVERNANCE",
    );
    expect(auth.consumeReauthProof).toHaveBeenNthCalledWith(
      3,
      "proof-reconcile",
      expect.objectContaining({ role: "ADMIN" }),
      "COMPETITION_GOVERNANCE",
    );
    expect(privileged).not.toHaveBeenCalled();
    expect(openRegistration).toHaveBeenCalledOnce();
    expect(enqueueAction).toHaveBeenCalledTimes(2);
    expect(openRegistration).toHaveBeenCalledWith(
      identifier,
      expect.anything(),
      expect.objectContaining({ adminId: "admin-1", actorRole: "ADMIN" }),
    );
    expect(enqueueAction).toHaveBeenCalledWith(
      identifier,
      "REBUILD_RANKING",
      expect.anything(),
      expect.objectContaining({ adminId: "admin-1", actorRole: "ADMIN" }),
    );
    expect(enqueueAction).toHaveBeenCalledWith(
      identifier,
      "RECONCILE",
      expect.anything(),
      expect.objectContaining({ adminId: "admin-1", actorRole: "ADMIN" }),
    );
  });

  it("denies scoped competition governance without a reauthentication proof", async () => {
    const auth = authDouble();
    const openRegistration = vi.fn();
    const controller = new AdminCompetitionsController(
      { openRegistration } as never,
      auth as never,
      { authorize: vi.fn() } as never,
    );

    await expect(
      controller.openRegistration(
        identifier,
        {
          reason: "Registration reviewed",
          confirmation: "OPEN REGISTRATION",
          idempotencyKey: "open-registration-1",
        },
        undefined,
        mutationRequest,
      ),
    ).rejects.toThrow("ADMIN_REAUTH_PROOF_REQUIRED");
    expect(openRegistration).not.toHaveBeenCalled();
  });

  it("keeps high-risk competition actions behind the Super Admin policy", async () => {
    const auth = authDouble();
    auth.authorizeSuperAdmin.mockImplementation((principal: SessionPrincipal) => {
      if (principal.role !== "SUPER_ADMIN") {
        throw Object.assign(new Error("Super Admin permission is required"), {
          code: "ADMIN_PERMISSION_DENIED",
        });
      }
    });
    const createTestParticipant = vi.fn();
    const cancel = vi.fn();
    const enqueueAction = vi.fn();
    const disqualify = vi.fn();
    const correct = vi.fn();
    const controller = new AdminCompetitionsController(
      { createTestParticipant, cancel, enqueueAction, disqualify, correct } as never,
      auth as never,
      new AdminPrivilegedActionPolicy(auth as never),
    );
    const actionInput = {
      reason: "High-risk action reviewed",
      confirmation: "CONFIRM ACTION",
      idempotencyKey: "high-risk-action-1",
    };
    const highRiskActions = ["START", "END", "FINALIZE", "FULFILL_REWARDS"] as const;
    const invocations = [
      () =>
        controller.createTestParticipant(
          identifier,
          actionInput as never,
          "proof-test",
          mutationRequest,
        ),
      () => controller.cancel(identifier, actionInput, "proof-cancel", mutationRequest),
      ...highRiskActions.map(
        (action) => () =>
          controller.action(identifier, action, actionInput, `proof-${action}`, mutationRequest),
      ),
      () =>
        controller.disqualify(
          identifier,
          identifier,
          actionInput as never,
          "proof-disqualify",
          mutationRequest,
        ),
      () =>
        controller.correct(
          identifier,
          identifier,
          actionInput as never,
          "proof-correct",
          mutationRequest,
        ),
    ];

    for (const invoke of invocations) {
      await expect(invoke()).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
    }
    expect(auth.authorizeSuperAdmin).toHaveBeenCalledTimes(invocations.length);
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(createTestParticipant).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(enqueueAction).not.toHaveBeenCalled();
    expect(disqualify).not.toHaveBeenCalled();
    expect(correct).not.toHaveBeenCalled();
  });

  it("checks the competition permission before the Super Admin policy", async () => {
    const auth = authDouble();
    auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    const enqueueAction = vi.fn();
    const privileged = vi.fn();
    const controller = new AdminCompetitionsController(
      { enqueueAction } as never,
      auth as never,
      { authorize: privileged } as never,
    );

    await expect(
      controller.action(
        identifier,
        "FINALIZE",
        {
          reason: "Final ranking reviewed",
          confirmation: "FINALIZE COMPETITION",
          idempotencyKey: "finalize-competition-1",
        },
        "proof-finalize",
        mutationRequest,
      ),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });

    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ADMIN" }),
      "COMPETITIONS_MANAGE",
    );
    expect(privileged).not.toHaveBeenCalled();
    expect(enqueueAction).not.toHaveBeenCalled();
  });

  it("retains Super Admin reauthentication for high-risk competition actions", async () => {
    const auth = authDouble();
    auth.authenticate.mockResolvedValue({
      subjectId: "admin-1",
      sessionId: "session-1",
      surface: "ADMIN",
      role: "SUPER_ADMIN",
      tokenVersion: 1n,
    });
    const enqueueAction = vi.fn().mockResolvedValue({ id: identifier });
    const controller = new AdminCompetitionsController(
      { enqueueAction } as never,
      auth as never,
      new AdminPrivilegedActionPolicy(auth as never),
    );

    await expect(
      controller.action(
        identifier,
        "FINALIZE",
        {
          reason: "Final ranking reviewed",
          confirmation: "FINALIZE COMPETITION",
          idempotencyKey: "finalize-competition-1",
        },
        "proof-finalize",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });

    expect(auth.authorizeSuperAdmin).toHaveBeenCalledWith(
      expect.objectContaining({ role: "SUPER_ADMIN" }),
    );
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "proof-finalize",
      expect.objectContaining({ role: "SUPER_ADMIN" }),
      "COMPETITION_GOVERNANCE",
    );
    expect(enqueueAction).toHaveBeenCalledOnce();
    expect(enqueueAction).toHaveBeenCalledWith(
      identifier,
      "FINALIZE",
      expect.anything(),
      expect.objectContaining({ adminId: "admin-1", actorRole: "SUPER_ADMIN" }),
    );
  });

  it("allows scoped Admins to perform ordinary competition-prize payout reviews", async () => {
    const auth = authDouble();
    const transition = vi.fn().mockResolvedValue({ id: identifier });
    const controller = new AdminPayoutApiController(
      {} as never,
      { transition } as never,
      auth as never,
    );

    for (const action of ["START_REVIEW", "REJECT", "CANCEL"] as const) {
      await expect(
        controller.transitionCompetitionPrize(
          identifier,
          { action, expectedVersion: "1", reason: "Review evidence checked" },
          undefined,
          mutationRequest,
        ),
      ).resolves.toMatchObject({ data: { id: identifier } });
    }

    expect(transition).toHaveBeenCalledTimes(3);
    expect(auth.authorize).toHaveBeenCalledTimes(3);
    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ADMIN" }),
      "PAYOUTS_MANAGE",
    );
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
  });

  it("retains reauthentication for scoped competition-prize approval", async () => {
    const auth = authDouble();
    const transition = vi.fn().mockResolvedValue({ id: identifier });
    const controller = new AdminPayoutApiController(
      {} as never,
      { transition } as never,
      auth as never,
    );

    await expect(
      controller.transitionCompetitionPrize(
        identifier,
        { action: "APPROVE", expectedVersion: "1", reason: "Prize award verified" },
        undefined,
        mutationRequest,
      ),
    ).rejects.toThrow("ADMIN_REAUTH_PROOF_REQUIRED");
    expect(transition).not.toHaveBeenCalled();

    await expect(
      controller.transitionCompetitionPrize(
        identifier,
        { action: "APPROVE", expectedVersion: "1", reason: "Prize award verified" },
        "proof-approve",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "proof-approve",
      expect.objectContaining({ role: "ADMIN" }),
      "PAYOUT_PROVIDER_SEND",
    );
    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ADMIN" }),
      "PAYOUTS_MANAGE",
    );
  });

  it("denies provider-send and mark-paid prize actions to scoped Admins", async () => {
    const auth = authDouble();
    const transition = vi.fn();
    const markPaid = vi.fn();
    const controller = new AdminPayoutApiController(
      {} as never,
      { transition, markPaid } as never,
      auth as never,
    );

    await expect(
      controller.transitionCompetitionPrize(
        identifier,
        { action: "MARK_PROCESSING", expectedVersion: "1", reason: "Provider send reviewed" },
        "proof-send",
        mutationRequest,
      ),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
    await expect(
      controller.competitionPrizePaid(
        identifier,
        {
          expectedVersion: "1",
          provider: "provider",
          providerReference: "provider-reference",
          providerIdempotencyKey: "provider-idempotency-key",
          assetQuantity: "1.00000000",
        },
        "proof-paid",
        mutationRequest,
      ),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });

    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
    expect(markPaid).not.toHaveBeenCalled();
  });

  it("retains Super Admin reauthentication for prize provider-send and mark-paid", async () => {
    const auth = authDouble();
    auth.authenticate.mockResolvedValue({
      subjectId: "admin-1",
      sessionId: "session-1",
      surface: "ADMIN",
      role: "SUPER_ADMIN",
      tokenVersion: 1n,
    });
    const transition = vi.fn().mockResolvedValue({ id: identifier });
    const markPaid = vi.fn().mockResolvedValue({ id: identifier });
    const controller = new AdminPayoutApiController(
      {} as never,
      { transition, markPaid } as never,
      auth as never,
    );

    await expect(
      controller.transitionCompetitionPrize(
        identifier,
        { action: "MARK_PROCESSING", expectedVersion: "1", reason: "Provider send reviewed" },
        "proof-send",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });
    await expect(
      controller.competitionPrizePaid(
        identifier,
        {
          expectedVersion: "1",
          provider: "provider",
          providerReference: "provider-reference",
          providerIdempotencyKey: "provider-idempotency-key",
          assetQuantity: "1.00000000",
        },
        "proof-paid",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });

    expect(auth.consumeReauthProof).toHaveBeenNthCalledWith(
      1,
      "proof-send",
      expect.objectContaining({ role: "SUPER_ADMIN" }),
      "PAYOUT_PROVIDER_SEND",
    );
    expect(auth.consumeReauthProof).toHaveBeenNthCalledWith(
      2,
      "proof-paid",
      expect.objectContaining({ role: "SUPER_ADMIN" }),
      "PAYOUT_MARK_PAID",
    );
    expect(transition).toHaveBeenCalledOnce();
    expect(markPaid).toHaveBeenCalledOnce();
  });

  it("denies Universal provider-send and mark-paid actions to scoped Admins", async () => {
    const auth = authDouble();
    const transition = vi.fn();
    const markPaid = vi.fn();
    const controller = new AdminPayoutApiController(
      { transition, markPaid } as never,
      {} as never,
      auth as never,
    );

    await expect(
      controller.transition(
        identifier,
        { action: "MARK_PROCESSING", expectedVersion: "1", reason: "Provider send reviewed" },
        "proof-send",
        mutationRequest,
      ),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
    await expect(
      controller.paid(
        identifier,
        {
          expectedVersion: "1",
          provider: "provider",
          providerReference: "provider-reference",
          providerIdempotencyKey: "provider-idempotency-key",
          assetQuantity: "1.00000000",
        },
        "proof-paid",
        mutationRequest,
      ),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });

    expect(auth.authorize).toHaveBeenCalledTimes(2);
    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ADMIN" }),
      "PAYOUTS_MANAGE",
    );
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
    expect(markPaid).not.toHaveBeenCalled();
  });

  it("retains Super Admin reauthentication for Universal provider-send and mark-paid", async () => {
    const auth = authDouble();
    auth.authenticate.mockResolvedValue({
      subjectId: "admin-1",
      sessionId: "session-1",
      surface: "ADMIN",
      role: "SUPER_ADMIN",
      tokenVersion: 1n,
    });
    const transition = vi.fn().mockResolvedValue({ id: identifier });
    const markPaid = vi.fn().mockResolvedValue({ id: identifier });
    const controller = new AdminPayoutApiController(
      { transition, markPaid } as never,
      {} as never,
      auth as never,
    );

    await expect(
      controller.transition(
        identifier,
        { action: "MARK_PROCESSING", expectedVersion: "1", reason: "Provider send reviewed" },
        "proof-send",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });
    await expect(
      controller.paid(
        identifier,
        {
          expectedVersion: "1",
          provider: "provider",
          providerReference: "provider-reference",
          providerIdempotencyKey: "provider-idempotency-key",
          assetQuantity: "1.00000000",
        },
        "proof-paid",
        mutationRequest,
      ),
    ).resolves.toMatchObject({ data: { id: identifier } });

    expect(auth.authorize).toHaveBeenCalledTimes(2);
    expect(auth.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ role: "SUPER_ADMIN" }),
      "PAYOUTS_MANAGE",
    );
    expect(auth.consumeReauthProof).toHaveBeenNthCalledWith(
      1,
      "proof-send",
      expect.objectContaining({ role: "SUPER_ADMIN" }),
      "PAYOUT_PROVIDER_SEND",
    );
    expect(auth.consumeReauthProof).toHaveBeenNthCalledWith(
      2,
      "proof-paid",
      expect.objectContaining({ role: "SUPER_ADMIN" }),
      "PAYOUT_MARK_PAID",
    );
    expect(transition).toHaveBeenCalledOnce();
    expect(markPaid).toHaveBeenCalledOnce();
  });
});
