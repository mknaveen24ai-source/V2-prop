import { decimalFromString } from "@propfirm/shared/decimal";
import { protectionObligationKey, protectiveExitReason } from "../domain/index.js";
import type {
  DurableProtectedPosition,
  ProtectionObligation,
  ProtectionObligationResolution,
  ProtectionObligationResolveResult,
  ProtectionTriggerCaptureRequest,
  ProtectionTriggerCaptureResult,
  ProtectionTriggerPersistencePort,
} from "./ports.js";

export interface DurablePositionFixture {
  accountId: string;
  accountStatus: string;
  symbol: string;
  side: "BUY" | "SELL";
  status: "OPEN" | "CLOSED";
  openVolume: string;
  stopLoss: string | null;
  takeProfit: string | null;
  version: bigint;
}

/** In-memory model of the ENGINE_PROTECTION_TRIGGER idempotency contract for unit and
 * composition tests: durable-level revalidation, one obligation per position, and completion
 * only after a proven-flat position. */
export class InMemoryProtectionTriggers implements ProtectionTriggerPersistencePort {
  readonly positions = new Map<string, DurablePositionFixture>();
  readonly records = new Map<
    string,
    { status: "IN_PROGRESS" | "COMPLETED"; obligation: ProtectionObligation; resolution?: unknown }
  >();
  readonly captureRequests: ProtectionTriggerCaptureRequest[] = [];
  captureFailure: Error | undefined;
  inspectFailure: Error | undefined;

  capture(request: ProtectionTriggerCaptureRequest): Promise<ProtectionTriggerCaptureResult> {
    this.captureRequests.push(request);
    if (this.captureFailure !== undefined) return Promise.reject(this.captureFailure);
    const key = protectionObligationKey(request.accountId, request.positionId);
    const previous = this.records.get(key);
    if (previous !== undefined)
      return Promise.resolve(
        previous.status === "IN_PROGRESS"
          ? { outcome: "PENDING", obligation: previous.obligation }
          : { outcome: "RESOLVED" },
      );
    const position = this.positions.get(request.positionId);
    if (position === undefined || position.accountId !== request.accountId)
      return Promise.resolve({ outcome: "NOT_TRIGGERED", reason: "POSITION_NOT_OPEN" });
    if (position.accountStatus !== "ACTIVE")
      return Promise.resolve({ outcome: "NOT_TRIGGERED", reason: "ACCOUNT_NOT_ACTIVE" });
    if (position.status !== "OPEN")
      return Promise.resolve({ outcome: "NOT_TRIGGERED", reason: "POSITION_NOT_OPEN" });
    const reason = protectiveExitReason(position, request.quote);
    if (reason === null)
      return Promise.resolve({ outcome: "NOT_TRIGGERED", reason: "PROTECTION_NOT_TOUCHED" });
    const obligation: ProtectionObligation = Object.freeze({
      key,
      evidence: Object.freeze({
        accountId: request.accountId,
        positionId: request.positionId,
        symbol: position.symbol,
        side: position.side,
        reason,
        triggeringPositionVersion: position.version.toString(),
        protectionLevel: (reason === "STOP_LOSS" ? position.stopLoss : position.takeProfit)!,
        openVolumeAtTrigger: position.openVolume,
        quote: request.quote,
        observedAt: request.observedAt.toISOString(),
      }),
    });
    this.records.set(key, { status: "IN_PROGRESS", obligation });
    return Promise.resolve({ outcome: "CAPTURED", obligation });
  }

  listUnresolved(): Promise<readonly ProtectionObligation[]> {
    return Promise.resolve(
      [...this.records.values()]
        .filter((record) => record.status === "IN_PROGRESS")
        .map((record) => record.obligation),
    );
  }

  inspect(_accountId: string, positionId: string): Promise<DurableProtectedPosition> {
    if (this.inspectFailure !== undefined) return Promise.reject(this.inspectFailure);
    const position = this.positions.get(positionId);
    return Promise.resolve({
      accountStatus: position?.accountStatus ?? null,
      positionStatus: position?.status ?? null,
      openVolume: position?.openVolume ?? null,
      version: position?.version.toString() ?? null,
    });
  }

  resolve(
    key: string,
    positionId: string,
    resolution: ProtectionObligationResolution,
  ): Promise<ProtectionObligationResolveResult> {
    const record = this.records.get(key);
    if (record === undefined || record.status !== "IN_PROGRESS")
      return Promise.resolve("ALREADY_RESOLVED");
    const position = this.positions.get(positionId);
    const flat =
      position === undefined ||
      position.status === "CLOSED" ||
      decimalFromString(position.openVolume).equals(0);
    if (!flat) return Promise.resolve("NOT_FLAT");
    this.records.set(key, { ...record, status: "COMPLETED", resolution });
    return Promise.resolve("RESOLVED");
  }

  pending(): readonly string[] {
    return [...this.records.entries()]
      .filter(([, record]) => record.status === "IN_PROGRESS")
      .map(([key]) => key);
  }
}
