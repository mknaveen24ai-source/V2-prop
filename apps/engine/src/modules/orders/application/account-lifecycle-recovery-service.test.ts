import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { EngineRuntime } from "../../runtime/application/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import type { PositionCloseResult } from "../infrastructure/postgres-position-close-persistence.js";
import {
  AccountLifecycleRecoveryService,
  type AccountLifecycleRecoveryPersistence,
  type ClaimOutcome,
  type ClosurePlan,
  type IntentLease,
  type IntentScanRow,
  type LifecycleRecoveryEvent,
  type PlannedClosure,
  type ReconcileOutcome,
} from "./account-lifecycle-recovery-service.js";
import { PositionCloseError } from "./position-close-service.js";

const ACCOUNT = "account-1";
const INTENT = "intent-1";
const REQUIRED_AT = new Date("2026-10-01T00:00:00.000Z");

function lease(overrides: Partial<IntentLease> = {}): IntentLease {
  return {
    intentId: INTENT,
    lifecycleId: "lifecycle-1",
    tradingAccountId: ACCOUNT,
    cause: "SUBSCRIPTION_EXPIRY",
    state: "CANCELLING",
    leaseToken: "token-1",
    ownerId: "engine-1",
    accountStatus: "ACTIVE",
    attempts: 1,
    ...overrides,
  };
}

function scanRow(overrides: Partial<IntentScanRow> = {}): IntentScanRow {
  return {
    id: INTENT,
    tradingAccountId: ACCOUNT,
    cause: "SUBSCRIPTION_EXPIRY",
    state: "REQUIRED",
    requiredAt: REQUIRED_AT,
    due: true,
    leaseLive: false,
    ...overrides,
  };
}

function closure(overrides: Partial<PlannedClosure> = {}): PlannedClosure {
  return {
    attemptId: "attempt-1",
    positionId: "position-1",
    positionVersion: 3n,
    symbol: "EURUSD",
    requestedVolume: "1.00000000",
    closeCommandId: "lifecycle-liquidation:intent-1:position-1:3",
    ...overrides,
  };
}

function work(...closures: PlannedClosure[]): ClosurePlan {
  return { kind: "WORK", closures, linkedFromReplay: 0, supersededFailed: 0 };
}

const FLAT: ClosurePlan = { kind: "FLAT", supersededFailed: 0 };

function settled(overrides: Partial<PositionCloseResult> = {}): PositionCloseResult {
  return {
    executionId: "execution-1",
    positionId: "position-1",
    closedVolume: "1.00000000",
    remainingVolume: "0.00000000",
    positionVersion: 4n,
    balance: "100000.00000000",
    realizedPnl: "0",
    netRealizedPnl: "0",
    replayed: false,
    ...overrides,
  } as PositionCloseResult;
}

type AsyncMock = Mock<(...args: unknown[]) => Promise<unknown>>;

interface Harness {
  readonly log: string[];
  readonly events: LifecycleRecoveryEvent[];
  readonly runtime: { terminalRecoveryAvailable: boolean } & Record<string, unknown>;
  readonly persistence: Record<keyof AccountLifecycleRecoveryPersistence, AsyncMock>;
  readonly close: Mock<(...args: unknown[]) => Promise<PositionCloseResult>>;
  readonly hotPositions: { id: string; version: bigint; openVolume: string }[];
  readonly hotState: Record<string, ReturnType<typeof vi.fn>>;
  service(
    options?: ConstructorParameters<typeof AccountLifecycleRecoveryService>[1],
  ): AccountLifecycleRecoveryService;
}

function harness(
  script: {
    scan?: IntentScanRow[];
    claim?: ClaimOutcome;
    plans?: (ClosurePlan | "LEASE_LOST")[];
    sync?: "SYNCED" | "ABSENT";
    reconcile?: ReconcileOutcome | "LEASE_LOST";
    cancel?: ReturnType<AccountLifecycleRecoveryPersistence["cancelAndAdvance"]> extends Promise<
      infer R
    >
      ? R
      : never;
  } = {},
): Harness {
  const log: string[] = [];
  const events: LifecycleRecoveryEvent[] = [];
  const hotPositions = [{ id: "position-1", version: 3n, openVolume: "1.00000000" }];
  const plans = [...(script.plans ?? [work(closure()), FLAT])];
  const note = <T>(name: string, value: T) =>
    vi.fn<(...args: unknown[]) => Promise<T>>(() => {
      log.push(name);
      return Promise.resolve(value);
    });
  const persistence = {
    scan: note("scan", script.scan ?? [scanRow()]),
    claim: note("claim", script.claim ?? { kind: "CLAIMED", lease: lease() }),
    renew: note("renew", true),
    cancelAndAdvance: note("cancel", script.cancel ?? []),
    planClosures: vi.fn<(...args: unknown[]) => Promise<ClosurePlan | "LEASE_LOST">>(() => {
      log.push("plan");
      return Promise.resolve(plans.length > 1 ? plans.shift()! : plans[0]!);
    }),
    readSession: note("session", { executable: true, code: "MARKET_OPEN" }),
    linkAttempt: note("link", "LINKED" as const),
    release: note("release", true),
    reconcile: note(
      "reconcile",
      script.reconcile ?? { kind: "RECONCILED", proofSha256: "a".repeat(64) },
    ),
  } as unknown as Harness["persistence"];
  const hotState = {
    getAccount: vi.fn(() => ({ positions: hotPositions })),
    removePendingOrder: vi.fn(),
    removeAcceptedOrder: vi.fn(),
    removeTriggeredOrder: vi.fn(),
  };
  const runtime = {
    terminalRecoveryAvailable: true,
    hotState,
    synchronizeLifecycleAccount: vi.fn(() => {
      log.push("sync");
      return Promise.resolve(script.sync ?? "SYNCED");
    }),
    synchronizeMarketDataRequirements: vi.fn(() => {
      log.push("market-data");
    }),
  };
  const close = vi.fn<(...args: unknown[]) => Promise<PositionCloseResult>>(() => {
    log.push("close");
    return Promise.resolve(settled());
  });
  return {
    log,
    events,
    runtime,
    persistence,
    close,
    hotPositions,
    hotState,
    service: (options) =>
      new AccountLifecycleRecoveryService(
        {
          runtime: runtime as unknown as EngineRuntime,
          persistence: persistence as unknown as AccountLifecycleRecoveryPersistence,
          positions: { close },
          clock: { now: () => new Date("2026-10-01T00:00:00.000Z") },
          ownerId: "engine-1",
          onEvent: (event) => events.push(event),
        },
        options,
      ),
  };
}

const here = dirname(fileURLToPath(import.meta.url));

afterEach(() => {
  vi.useRealTimers();
});

describe("AccountLifecycleRecoveryService (P4D section 3)", () => {
  it("RS-INERT an empty scan makes exactly one persistence call and touches nothing else", async () => {
    const h = harness({ scan: [] });
    const result = await h.service().recover();
    expect(h.log).toEqual(["scan"]);
    expect(result).toEqual({
      scanned: 0,
      claimed: 0,
      reconciled: 0,
      waiting: 0,
      retryable: 0,
      deferred: 0,
      skipped: 0,
    });
    expect(h.runtime["synchronizeLifecycleAccount"]).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it("RS-NOTOWN without terminal recovery ownership no persistence call is made", async () => {
    const h = harness();
    h.runtime.terminalRecoveryAvailable = false;
    await h.service().recover();
    expect(h.log).toEqual([]);
  });

  it("RS-1 happy path runs claim, sync, cancel, plan, renew, session, close, link, plan, reconcile", async () => {
    const h = harness({
      cancel: [
        { id: "o-pending", previousStatus: "PENDING" },
        { id: "o-accepted", previousStatus: "ACCEPTED" },
        { id: "o-triggered", previousStatus: "TRIGGERED" },
      ],
    });
    const result = await h.service().recover();
    expect(h.log).toEqual([
      "scan",
      "claim",
      "sync",
      "cancel",
      "market-data",
      "plan",
      "renew",
      "session",
      "close",
      "link",
      "plan",
      "reconcile",
    ]);
    expect(h.hotState["removePendingOrder"]).toHaveBeenCalledWith("o-pending", ACCOUNT);
    expect(h.hotState["removeAcceptedOrder"]).toHaveBeenCalledWith("o-accepted", ACCOUNT);
    expect(h.hotState["removeTriggeredOrder"]).toHaveBeenCalledWith("o-triggered", ACCOUNT);
    expect(result).toMatchObject({ scanned: 1, claimed: 1, reconciled: 1, retryable: 0 });
    expect(h.events).toEqual([
      {
        kind: "RECONCILED",
        intentId: INTENT,
        cause: "SUBSCRIPTION_EXPIRY",
        proofSha256: "a".repeat(64),
      },
    ]);
    expect(h.persistence.release).not.toHaveBeenCalled();
  });

  it("RS-2 the close command equals the planned identity, fence and cause, and is stable across a retry", async () => {
    const h = harness({ plans: [work(closure()), work(closure()), FLAT] });
    h.close.mockRejectedValueOnce(new PositionCloseError("FEED_UNAVAILABLE", "no quote"));
    h.persistence.claim.mockResolvedValue({ kind: "CLAIMED", lease: lease({ state: "CLOSING" }) });
    const service = h.service();
    await service.recover();
    await service.recover();
    expect(h.close).toHaveBeenCalledTimes(2);
    const first = h.close.mock.calls[0]![0] as Record<string, unknown>;
    const second = h.close.mock.calls[1]![0] as Record<string, unknown>;
    expect(first).toEqual({
      accountId: ACCOUNT,
      positionId: "position-1",
      clientCommandId: "lifecycle-liquidation:intent-1:position-1:3",
      volume: "1.00000000",
      reason: "SUBSCRIPTION_EXPIRY",
      lifecycleFence: { intentId: INTENT, leaseToken: "token-1", attemptId: "attempt-1" },
    });
    expect(second).toEqual(first);
  });

  it.each([
    "MARKET_CLOSED",
    "MARKET_SUSPENDED",
    "MARKET_SCHEDULE_UNAVAILABLE",
    "MARKET_SCHEDULE_STALE",
  ])(
    "RS-3 %s for one symbol never closes it, still closes the open symbol, then waits",
    async (code) => {
      const second = closure({
        attemptId: "attempt-2",
        positionId: "position-2",
        symbol: "NAS100",
        closeCommandId: "lifecycle-liquidation:intent-1:position-2:3",
      });
      const h = harness({ plans: [work(closure(), second)] });
      h.hotPositions.push({ id: "position-2", version: 3n, openVolume: "1.00000000" });
      h.persistence.claim.mockResolvedValue({
        kind: "CLAIMED",
        lease: lease({ state: "CLOSING" }),
      });
      h.persistence.readSession.mockImplementation((...args: unknown[]) =>
        Promise.resolve(
          args[0] === "EURUSD"
            ? { executable: false, code }
            : { executable: true, code: "MARKET_OPEN" },
        ),
      );
      const result = await h.service().recover();
      expect(h.close).toHaveBeenCalledTimes(1);
      expect((h.close.mock.calls[0]![0] as { positionId: string }).positionId).toBe("position-2");
      expect(h.persistence.release).toHaveBeenCalledWith(
        expect.objectContaining({ intentId: INTENT }),
        "WAITING_EXECUTABLE_MARKET",
        code,
        30,
      );
      expect(h.persistence.reconcile).not.toHaveBeenCalled();
      expect(result.waiting).toBe(1);
    },
  );

  it("RS-4 FEED_UNAVAILABLE from the close waits with QUOTE_UNAVAILABLE", async () => {
    const h = harness({ plans: [work(closure())] });
    h.persistence.claim.mockResolvedValue({ kind: "CLAIMED", lease: lease({ state: "CLOSING" }) });
    h.close.mockRejectedValue(new PositionCloseError("FEED_UNAVAILABLE", "stale"));
    const result = await h.service({ waitingRetrySeconds: 45 }).recover();
    expect(h.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "WAITING_EXECUTABLE_MARKET",
      "QUOTE_UNAVAILABLE",
      45,
    );
    expect(h.persistence.linkAttempt).not.toHaveBeenCalled();
    expect(result.waiting).toBe(1);
  });

  it.each([
    ["ENGINE", "RUNTIME_NOT_READY"],
    ["ACCOUNT", "ACCOUNT_QUARANTINED"],
    ["ACCOUNT", "RISK_OBLIGATION_PENDING"],
    ["GLOBAL", "OWNERSHIP_UNAVAILABLE"],
  ] as const)(
    "RS-5 runtime refusal %s/%s releases RETRY_REQUIRED with that reason",
    async (_scope, reason) => {
      const h = harness({ plans: [work(closure())] });
      h.persistence.claim.mockResolvedValue({
        kind: "CLAIMED",
        lease: lease({ state: "CLOSING" }),
      });
      h.close.mockRejectedValue(new EngineRuntimeUnavailableError("refused", reason));
      const result = await h.service().recover();
      expect(h.persistence.release).toHaveBeenCalledWith(
        expect.anything(),
        "RETRY_REQUIRED",
        reason,
        5,
      );
      expect(result.retryable).toBe(1);
    },
  );

  it("RS-5 the retry backoff doubles from 5 seconds and is capped at 300", async () => {
    const seen: number[] = [];
    for (const attempts of [1, 2, 3, 6, 7, 20]) {
      const h = harness({ plans: [{ kind: "BUSY", reason: "POSITION_CLOSING" }] });
      h.persistence.claim.mockResolvedValue({
        kind: "CLAIMED",
        lease: lease({ state: "CLOSING", attempts }),
      });
      await h.service().recover();
      expect(h.persistence.release).toHaveBeenCalledWith(
        expect.anything(),
        "RETRY_REQUIRED",
        "POSITION_CLOSING",
        expect.any(Number),
      );
      seen.push(h.persistence.release.mock.calls[0]![3] as number);
    }
    expect(seen).toEqual([5, 10, 20, 160, 300, 300]);
  });

  it("RS-5 a breach restriction defers to breach recovery and a day fence is its own code", async () => {
    const restricted = harness({ plans: [work(closure())] });
    restricted.persistence.claim.mockResolvedValue({
      kind: "CLAIMED",
      lease: lease({ state: "CLOSING" }),
    });
    restricted.close.mockRejectedValue(
      new EngineRuntimeUnavailableError("x", "ACCOUNT_RESTRICTED"),
    );
    const deferred = await restricted.service().recover();
    expect(restricted.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "DEFERRED_TO_BREACH_RECOVERY",
      5,
    );
    expect(deferred).toMatchObject({ deferred: 1, retryable: 0 });

    const fenced = harness({ plans: [work(closure())] });
    fenced.persistence.claim.mockResolvedValue({
      kind: "CLAIMED",
      lease: lease({ state: "CLOSING" }),
    });
    fenced.close.mockRejectedValue(
      new PositionCloseError("PERSISTENCE_FAILURE", "failed", {
        cause: new Error("ACCOUNT_DAY_FENCED: boundary evidence is missing"),
      }),
    );
    await fenced.service().recover();
    expect(fenced.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "DAY_WRITE_FENCED",
      5,
    );
  });

  it("RS-5 a LOCKED challenge account refused by the close keeps the duty RETRY_REQUIRED", async () => {
    const h = harness({ plans: [work(closure())] });
    h.persistence.claim.mockResolvedValue({
      kind: "CLAIMED",
      lease: lease({ state: "CLOSING", accountStatus: "LOCKED" }),
    });
    h.close.mockRejectedValue(
      new PositionCloseError("ACCOUNT_NOT_ACTIVE", "Account is not active"),
    );
    const result = await h.service().recover();
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(h.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "ACCOUNT_NOT_ACTIVE",
      5,
    );
    expect(h.persistence.linkAttempt).not.toHaveBeenCalled();
    expect(result).toMatchObject({ retryable: 1, reconciled: 0 });
  });

  it("RS-6 POSITION_NOT_OPEN resynchronizes and re-plans, then gives up after maxRoundsPerClaim", async () => {
    const h = harness({ plans: [work(closure())] });
    h.persistence.claim.mockResolvedValue({ kind: "CLAIMED", lease: lease({ state: "CLOSING" }) });
    h.close.mockRejectedValue(new PositionCloseError("POSITION_NOT_OPEN", "moved"));
    await h.service({ maxRoundsPerClaim: 3 }).recover();
    expect(h.persistence.planClosures).toHaveBeenCalledTimes(3);
    expect(h.close).toHaveBeenCalledTimes(3);
    // One initial sync plus one resynchronization per round.
    expect(h.runtime["synchronizeLifecycleAccount"]).toHaveBeenCalledTimes(4);
    expect(h.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "ROUNDS_EXHAUSTED",
      5,
    );
  });

  it("RS-6 hot state that disagrees with the plan is resynchronized and nothing is closed", async () => {
    const h = harness({ plans: [work(closure({ positionVersion: 9n }))] });
    h.persistence.claim.mockResolvedValue({ kind: "CLAIMED", lease: lease({ state: "CLOSING" }) });
    await h.service({ maxRoundsPerClaim: 2 }).recover();
    expect(h.close).not.toHaveBeenCalled();
    expect(h.runtime["synchronizeLifecycleAccount"]).toHaveBeenCalledTimes(3);
    expect(h.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "ROUNDS_EXHAUSTED",
      5,
    );
  });

  describe("RS-7 a lost lease stops every write", () => {
    it("renew returns false", async () => {
      const h = harness({ plans: [work(closure())] });
      h.persistence.claim.mockResolvedValue({
        kind: "CLAIMED",
        lease: lease({ state: "CLOSING" }),
      });
      h.persistence.renew.mockResolvedValue(false);
      const result = await h.service().recover();
      expect(h.close).not.toHaveBeenCalled();
      expect(h.persistence.release).not.toHaveBeenCalled();
      expect(h.persistence.reconcile).not.toHaveBeenCalled();
      expect(result.retryable).toBe(0);
    });

    it.each(["cancelAndAdvance", "planClosures", "linkAttempt", "reconcile"] as const)(
      "%s returns LEASE_LOST",
      async (step) => {
        const h = harness({ plans: [work(closure()), FLAT] });
        if (step === "planClosures") h.persistence.planClosures.mockResolvedValue("LEASE_LOST");
        else h.persistence[step].mockResolvedValue("LEASE_LOST");
        if (step === "reconcile") h.persistence.planClosures.mockResolvedValue(FLAT);
        if (step !== "cancelAndAdvance") {
          h.persistence.claim.mockResolvedValue({
            kind: "CLAIMED",
            lease: lease({ state: "CLOSING" }),
          });
        }
        await h.service().recover();
        expect(h.persistence.release).not.toHaveBeenCalled();
        if (step === "cancelAndAdvance") expect(h.persistence.planClosures).not.toHaveBeenCalled();
        if (step === "linkAttempt") expect(h.persistence.planClosures).toHaveBeenCalledTimes(1);
      },
    );

    it("a LIFECYCLE_AUTHORITY_LOST close abandons without a release", async () => {
      const h = harness({ plans: [work(closure())] });
      h.persistence.claim.mockResolvedValue({
        kind: "CLAIMED",
        lease: lease({ state: "CLOSING" }),
      });
      h.close.mockRejectedValue(new PositionCloseError("LIFECYCLE_AUTHORITY_LOST", "lost"));
      await h.service().recover();
      expect(h.persistence.release).not.toHaveBeenCalled();
      expect(h.persistence.linkAttempt).not.toHaveBeenCalled();
    });
  });

  it("RS-8 ownership lost between plan and dispatch closes nothing", async () => {
    const h = harness({ plans: [work(closure())] });
    h.persistence.claim.mockResolvedValue({ kind: "CLAIMED", lease: lease({ state: "CLOSING" }) });
    h.persistence.renew.mockImplementation(() => {
      h.runtime.terminalRecoveryAvailable = false;
      return Promise.resolve(true);
    });
    await h.service().recover();
    expect(h.close).not.toHaveBeenCalled();
    expect(h.persistence.release).not.toHaveBeenCalled();
  });

  it("RS-9 a partial settlement plans the remainder in a second round with a new identity", async () => {
    const remainder = closure({
      attemptId: "attempt-2",
      positionVersion: 4n,
      requestedVolume: "0.60000000",
      closeCommandId: "lifecycle-liquidation:intent-1:position-1:4",
    });
    const h = harness({ plans: [work(closure()), work(remainder), FLAT] });
    h.persistence.claim.mockResolvedValue({ kind: "CLAIMED", lease: lease({ state: "CLOSING" }) });
    h.close
      .mockResolvedValueOnce(
        settled({ closedVolume: "0.40000000", remainingVolume: "0.60000000", positionVersion: 4n }),
      )
      .mockResolvedValueOnce(settled());
    h.persistence.linkAttempt.mockResolvedValue("LINKED");
    h.hotPositions[0] = { id: "position-1", version: 3n, openVolume: "1.00000000" };
    h.persistence.planClosures.mockImplementation(() => {
      const plan = [work(closure()), work(remainder), FLAT][
        h.persistence.planClosures.mock.calls.length - 1
      ]!;
      if (h.persistence.planClosures.mock.calls.length === 2) {
        h.hotPositions[0] = { id: "position-1", version: 4n, openVolume: "0.60000000" };
      }
      return Promise.resolve(plan);
    });
    const result = await h.service().recover();
    expect(h.close).toHaveBeenCalledTimes(2);
    const ids = h.close.mock.calls.map(
      (call) => (call[0] as { clientCommandId: string }).clientCommandId,
    );
    expect(ids).toEqual([
      "lifecycle-liquidation:intent-1:position-1:3",
      "lifecycle-liquidation:intent-1:position-1:4",
    ]);
    expect(result.reconciled).toBe(1);
  });

  it("RS-10 a settlement invariant releases SETTLEMENT_INVARIANT and emits INVARIANT", async () => {
    const h = harness({ plans: [work(closure())] });
    h.persistence.claim.mockResolvedValue({ kind: "CLAIMED", lease: lease({ state: "CLOSING" }) });
    h.close.mockRejectedValue(
      new PositionCloseError("PERSISTENCE_FAILURE", "bad evidence", {
        cause: Object.assign(new Error("evidence"), { invariant: true }),
      }),
    );
    await h.service().recover();
    expect(h.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "SETTLEMENT_INVARIANT",
      5,
    );
    expect(h.events).toContainEqual({
      kind: "INVARIANT",
      intentId: INTENT,
      cause: "SUBSCRIPTION_EXPIRY",
    });
  });

  it("RS-11 deferred and non-lead claims are counted and write nothing", async () => {
    const deferred = harness({ claim: { kind: "SKIPPED", reason: "DEFERRED_BREACH" } });
    expect(await deferred.service().recover()).toMatchObject({
      deferred: 1,
      skipped: 0,
      claimed: 0,
    });
    expect(deferred.log).toEqual(["scan", "claim"]);
    const notLead = harness({ claim: { kind: "SKIPPED", reason: "NOT_LEAD" } });
    expect(await notLead.service().recover()).toMatchObject({
      deferred: 0,
      skipped: 1,
      claimed: 0,
    });
    expect(notLead.log).toEqual(["scan", "claim"]);
  });

  it("RS-11 only the oldest intent of an account is offered to claim, due rows only", async () => {
    const older = scanRow({ id: "a-older", requiredAt: new Date("2026-09-01T00:00:00Z") });
    const younger = scanRow({ id: "b-younger", requiredAt: new Date("2026-10-01T00:00:00Z") });
    const other = scanRow({ id: "c-other", tradingAccountId: "account-2" });
    const notDue = scanRow({ id: "d-wait", tradingAccountId: "account-3", due: false });
    const live = scanRow({ id: "e-live", tradingAccountId: "account-4", leaseLive: true });
    const h = harness({
      scan: [younger, older, other, notDue, live],
      claim: { kind: "SKIPPED", reason: "NOT_DUE" },
    });
    await h.service().recover();
    expect(h.persistence.claim.mock.calls.map((call) => call[0])).toEqual(["a-older", "c-other"]);
  });

  it("an account that cannot be hydrated is cancelled and planned but never dispatched", async () => {
    const flat = harness({
      sync: "ABSENT",
      plans: [FLAT],
      claim: { kind: "CLAIMED", lease: lease() },
    });
    await flat.service().recover();
    expect(flat.log).toEqual([
      "scan",
      "claim",
      "sync",
      "cancel",
      "market-data",
      "plan",
      "reconcile",
    ]);
    const exposed = harness({ sync: "ABSENT", plans: [work(closure())] });
    await exposed.service().recover();
    expect(exposed.close).not.toHaveBeenCalled();
    expect(exposed.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "ACCOUNT_ABSENT_FROM_HOT_STATE",
      5,
    );
  });

  it("BUSY plans and unreconcilable flat accounts release RETRY_REQUIRED with their reason", async () => {
    const busy = harness({ plans: [{ kind: "BUSY", reason: "ACCOUNT_STATUS_UNSUPPORTED" }] });
    await busy.service().recover();
    expect(busy.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "ACCOUNT_STATUS_UNSUPPORTED",
      5,
    );
    const unreconcilable = harness({
      plans: [FLAT],
      reconcile: { kind: "NOT_RECONCILABLE", reason: "EXPOSURE_REMAINS" },
    });
    const result = await unreconcilable.service().recover();
    expect(unreconcilable.persistence.release).toHaveBeenCalledWith(
      expect.anything(),
      "RETRY_REQUIRED",
      "EXPOSURE_REMAINS",
      5,
    );
    expect(result).toMatchObject({ reconciled: 0, retryable: 1 });
  });

  it("RS-12 recover() is single-flight", async () => {
    const h = harness();
    let release!: (rows: IntentScanRow[]) => void;
    h.persistence.scan.mockImplementation(
      () => new Promise<IntentScanRow[]>((resolve) => (release = resolve)),
    );
    const service = h.service();
    const first = service.recover();
    const second = service.recover();
    expect(second).toBe(first);
    release([]);
    await first;
    expect(h.persistence.scan).toHaveBeenCalledTimes(1);
    release([]);
    h.persistence.scan.mockResolvedValue([]);
    await service.recover();
    expect(h.persistence.scan).toHaveBeenCalledTimes(2);
  });

  it("RS-13 stop() waits for the in-flight pass and prevents the next tick", async () => {
    vi.useFakeTimers();
    const h = harness();
    let release!: (rows: IntentScanRow[]) => void;
    h.persistence.scan.mockImplementation(
      () => new Promise<IntentScanRow[]>((resolve) => (release = resolve)),
    );
    const service = h.service({ intervalMilliseconds: 250 });
    service.start();
    expect(h.persistence.scan).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = service.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stopped).toBe(false);
    release([]);
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.persistence.scan).toHaveBeenCalledTimes(1);
  });

  describe("C2 no error escapes the loop", () => {
    it("a failing scan is reported, changes nothing and the next tick still runs", async () => {
      vi.useFakeTimers();
      const h = harness();
      h.persistence.scan
        .mockRejectedValueOnce(
          Object.assign(new Error("connection terminated"), { code: "ECONNRESET" }),
        )
        .mockResolvedValue([]);
      const service = h.service({ intervalMilliseconds: 250 });
      service.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.events).toEqual([{ kind: "TICK_FAILED", stage: "SCAN", code: "ECONNRESET" }]);
      await vi.advanceTimersByTimeAsync(250);
      expect(h.persistence.scan).toHaveBeenCalledTimes(2);
      await service.stop();
      expect(h.runtime["synchronizeLifecycleAccount"]).not.toHaveBeenCalled();
    });

    it("recover() resolves instead of rejecting when scan throws synchronously", async () => {
      const h = harness();
      h.persistence.scan.mockImplementation(() => {
        throw new Error("boom");
      });
      await expect(h.service().recover()).resolves.toMatchObject({ scanned: 0 });
      expect(h.events[0]).toMatchObject({ kind: "TICK_FAILED", stage: "SCAN" });
    });

    it("an unexpected throw for one account is caught and the next account is still processed", async () => {
      const first = scanRow({ id: "i-1", tradingAccountId: "account-1" });
      const second = scanRow({ id: "i-2", tradingAccountId: "account-2" });
      const h = harness({ scan: [first, second] });
      h.persistence.claim
        .mockRejectedValueOnce(new Error("deadlock detected"))
        .mockResolvedValueOnce({ kind: "SKIPPED", reason: "NOT_LEAD" });
      const result = await h.service().recover();
      expect(h.persistence.claim).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ retryable: 1, skipped: 1 });
      expect(h.events).toContainEqual({ kind: "TICK_FAILED", stage: "ACCOUNT", code: "Error" });
    });

    it("a failing release (database down) is contained and counted", async () => {
      const h = harness({ plans: [work(closure())] });
      h.persistence.claim.mockResolvedValue({
        kind: "CLAIMED",
        lease: lease({ state: "CLOSING" }),
      });
      h.close.mockRejectedValue(new Error("unexpected"));
      h.persistence.release.mockRejectedValue(new Error("db down"));
      const result = await h.service().recover();
      expect(result.retryable).toBe(1);
    });

    it("a throwing onEvent never disturbs recovery", async () => {
      const h = harness({ plans: [FLAT] });
      const service = new AccountLifecycleRecoveryService({
        runtime: h.runtime as unknown as EngineRuntime,
        persistence: h.persistence as unknown as AccountLifecycleRecoveryPersistence,
        positions: { close: h.close },
        clock: { now: () => new Date() },
        ownerId: "engine-1",
        onEvent: () => {
          throw new Error("logger down");
        },
      });
      await expect(service.recover()).resolves.toMatchObject({ reconciled: 1 });
    });

    it("ticks never overlap even when a tick outlasts the interval", async () => {
      vi.useFakeTimers();
      const h = harness();
      let active = 0;
      let maximum = 0;
      let calls = 0;
      h.persistence.scan.mockImplementation(async () => {
        calls += 1;
        active += 1;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        active -= 1;
        return [];
      });
      const service = h.service({ intervalMilliseconds: 250 });
      service.start();
      await vi.advanceTimersByTimeAsync(5_000);
      const stopping = service.stop();
      await vi.advanceTimersByTimeAsync(2_000);
      await stopping;
      expect(calls).toBeGreaterThanOrEqual(3);
      expect(maximum).toBe(1);
    });

    it("a loop keeps running through repeated failures and never touches readiness", async () => {
      vi.useFakeTimers();
      const h = harness();
      h.persistence.scan.mockRejectedValue(new Error("db down"));
      const service = h.service({ intervalMilliseconds: 250 });
      service.start();
      await vi.advanceTimersByTimeAsync(1_000);
      await service.stop();
      expect(h.persistence.scan.mock.calls.length).toBeGreaterThanOrEqual(4);
      // The fake runtime exposes no status(), readiness or lifecycle setters: any such call would throw.
      expect(Object.keys(h.runtime).sort()).toEqual(
        [
          "hotState",
          "synchronizeLifecycleAccount",
          "synchronizeMarketDataRequirements",
          "terminalRecoveryAvailable",
        ].sort(),
      );
    });

    it("rejects an interval below 250 milliseconds", () => {
      const h = harness();
      expect(() => h.service({ intervalMilliseconds: 100 })).toThrow(RangeError);
    });
  });
});

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(entry) && !/\.test\.ts$/.test(entry) ? [path] : [];
  });
}

describe("static guards", () => {
  it("RS-14 the new source files contain no fake CLOSED path", () => {
    const files = [
      join(here, "account-lifecycle-recovery-service.ts"),
      join(here, "../infrastructure/postgres-account-lifecycle-recovery-persistence.ts"),
    ];
    const forbidden = [
      "UPDATE positions",
      "status='CLOSED'",
      "status = 'CLOSED'",
      "DELETE FROM",
      "UPDATE trading_accounts",
      "UPDATE account_lifecycle",
      "account_lifecycle_holds",
    ];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const token of forbidden) expect(text, `${file} contains ${token}`).not.toContain(token);
    }
  });

  it("RS-15 no presentation or realtime file builds a lifecycle close command", () => {
    const modules = join(here, "../..");
    const roots = [
      join(modules, "realtime"),
      ...readdirSync(modules).map((name) => join(modules, name, "presentation")),
    ].filter((path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    });
    expect(roots.length).toBeGreaterThan(3);
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const text = readFileSync(file, "utf8");
        for (const token of [
          "lifecycleFence",
          "SUBSCRIPTION_EXPIRY",
          "EVALUATION_QUALIFICATION",
          "ACCOUNT_TERMINATION",
        ]) {
          expect(text, `${file} references ${token}`).not.toContain(token);
        }
      }
    }
  });
});
