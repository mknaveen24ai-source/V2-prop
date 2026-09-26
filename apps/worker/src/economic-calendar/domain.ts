import { createHash } from "node:crypto";

export interface ProviderEconomicEvent {
  readonly providerEventId: string;
  readonly title: string;
  readonly currency: string;
  readonly impact: string;
  readonly scheduledAt: string | Date;
  readonly status?: string;
}

export interface NormalizedEconomicEvent {
  readonly provider: "FOREX_FACTORY";
  readonly providerEventId: string;
  readonly title: string;
  readonly currency: string;
  readonly impact: "HIGH";
  readonly scheduledAt: Date;
  readonly status: string;
  readonly sourcePayloadHash: string;
}

export function normalizeForexFactoryEvent(
  event: ProviderEconomicEvent,
): NormalizedEconomicEvent | null {
  if (event.impact.trim().toUpperCase() !== "HIGH") return null;
  const currency = event.currency.trim().toUpperCase();
  const providerEventId = event.providerEventId.trim();
  const title = event.title.trim();
  const scheduledAt = new Date(event.scheduledAt);
  if (
    !/^[A-Z]{3}$/.test(currency) ||
    providerEventId.length === 0 ||
    title.length === 0 ||
    !Number.isFinite(scheduledAt.getTime())
  ) {
    throw new RangeError("Economic calendar event is invalid");
  }
  const status = event.status?.trim().toUpperCase() || "SCHEDULED";
  const canonical = JSON.stringify({
    providerEventId,
    title,
    currency,
    impact: "HIGH",
    scheduledAt: scheduledAt.toISOString(),
    status,
  });
  return Object.freeze({
    provider: "FOREX_FACTORY",
    providerEventId,
    title,
    currency,
    impact: "HIGH",
    scheduledAt,
    status,
    sourcePayloadHash: createHash("sha256").update(canonical).digest("hex"),
  });
}
