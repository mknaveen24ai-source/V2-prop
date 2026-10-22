import type {
  RiskBreachCandidate,
  RiskObligationCaptureResult,
  RiskObligationPersistencePort,
  RiskObligationResolution,
  StoredRiskObligation,
} from "./ports.js";

type RecordStatus = "IN_PROGRESS" | "COMPLETED" | "FAILED_FINAL";

/** In-memory model of the ENGINE_RISK_OBLIGATION idempotency contract: account-version keyed
 * capture, superseded evidence retained as FAILED_FINAL, and completion only after the durable
 * account left ACTIVE. Unit tests model durable account truth through `durableAccounts`. */
export class InMemoryRiskObligations implements RiskObligationPersistencePort {
  readonly records = new Map<
    string,
    { status: RecordStatus; candidate: RiskBreachCandidate; resolution?: unknown }
  >();
  readonly durableAccounts = new Map<string, { status: string; version: bigint }>();
  readonly captures: RiskBreachCandidate[] = [];
  captureFailure: Error | undefined;
  /** The insert commits, but its acknowledgement is lost before the caller sees it. */
  acknowledgementLoss: Error | undefined;

  capture(candidate: RiskBreachCandidate): Promise<RiskObligationCaptureResult> {
    this.captures.push(candidate);
    if (this.captureFailure !== undefined) return Promise.reject(this.captureFailure);
    const previous = this.records.get(candidate.key);
    if (previous !== undefined)
      return Promise.resolve({
        outcome: "EXISTING",
        status:
          previous.status === "IN_PROGRESS"
            ? "PENDING"
            : previous.status === "FAILED_FINAL"
              ? "SUPERSEDED"
              : "RESOLVED",
      });
    const durable = this.durableAccounts.get(candidate.accountId);
    if (durable !== undefined && durable.status !== "ACTIVE")
      return Promise.resolve({ outcome: "ACCOUNT_NOT_ACTIVE" });
    const superseded =
      durable !== undefined && durable.version.toString() !== candidate.accountVersion;
    this.records.set(candidate.key, {
      status: superseded ? "FAILED_FINAL" : "IN_PROGRESS",
      candidate,
    });
    if (this.acknowledgementLoss !== undefined) return Promise.reject(this.acknowledgementLoss);
    return Promise.resolve(superseded ? { outcome: "SUPERSEDED" } : { outcome: "CAPTURED" });
  }

  listOpen(): Promise<readonly StoredRiskObligation[]> {
    return Promise.resolve(
      [...this.records.values()]
        .filter((record) => record.status !== "COMPLETED")
        .map((record) => ({
          status: record.status === "IN_PROGRESS" ? ("PENDING" as const) : ("SUPERSEDED" as const),
          candidate: record.candidate,
        })),
    );
  }

  resolve(
    candidate: RiskBreachCandidate,
    resolution: RiskObligationResolution,
  ): Promise<"RESOLVED" | "ALREADY_RESOLVED" | "ACCOUNT_ACTIVE"> {
    const record = this.records.get(candidate.key);
    if (record === undefined || record.status !== "IN_PROGRESS")
      return Promise.resolve("ALREADY_RESOLVED");
    if (this.durableAccounts.get(candidate.accountId)?.status === "ACTIVE")
      return Promise.resolve("ACCOUNT_ACTIVE");
    this.records.set(candidate.key, { ...record, status: "COMPLETED", resolution });
    return Promise.resolve("RESOLVED");
  }

  supersede(candidate: RiskBreachCandidate, reason: string): Promise<void> {
    const record = this.records.get(candidate.key);
    if (record === undefined || record.status === "IN_PROGRESS")
      this.records.set(candidate.key, {
        status: "FAILED_FINAL",
        candidate,
        resolution: { kind: "EPOCH_SUPERSEDED", reason },
      });
    return Promise.resolve();
  }

  statuses(): readonly RecordStatus[] {
    return [...this.records.values()].map((record) => record.status);
  }
}
