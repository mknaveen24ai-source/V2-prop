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

function reliableScheduledStart(value: string | Date): Date {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new RangeError("Invalid scheduled start");
    return new Date(value);
  }
  const parts =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!parts) throw new TypeError("Scheduled start requires an ISO timestamp with timezone");
  const year = Number(parts[1]),
    month = Number(parts[2]),
    day = Number(parts[3]),
    hour = Number(parts[4]),
    minute = Number(parts[5]),
    second = Number(parts[6]);
  const zone = parts[7]!;
  const zoneHour = zone === "Z" ? 0 : Number(zone.slice(1, 3)),
    zoneMinute = zone === "Z" ? 0 : Number(zone.slice(4, 6));
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    zoneHour > 14 ||
    zoneMinute > 59 ||
    (zoneHour === 14 && zoneMinute !== 0)
  )
    throw new RangeError("Invalid scheduled start components");
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) throw new RangeError("Invalid scheduled start");
  return at;
}

export function normalizeForexFactoryEvent(
  event: ProviderEconomicEvent,
): NormalizedEconomicEvent | null {
  if (
    !event ||
    typeof event !== "object" ||
    typeof event.impact !== "string" ||
    !["HIGH", "MEDIUM", "LOW", "NONE"].includes(event.impact.trim().toUpperCase())
  )
    throw new TypeError("Economic calendar impact is invalid");
  if (event.impact.trim().toUpperCase() !== "HIGH") return null;
  if (
    typeof event.currency !== "string" ||
    typeof event.providerEventId !== "string" ||
    typeof event.title !== "string" ||
    (!(event.scheduledAt instanceof Date) &&
      (typeof event.scheduledAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(event.scheduledAt)))
  )
    throw new TypeError("High-impact event requires a reliable zoned scheduled start");
  const currency = event.currency.trim().toUpperCase();
  const providerEventId = event.providerEventId.trim();
  const title = event.title.trim();
  const scheduledAt = reliableScheduledStart(event.scheduledAt);
  if (
    !/^[A-Z]{3}$/.test(currency) ||
    providerEventId.length === 0 ||
    title.length === 0 ||
    !Number.isFinite(scheduledAt.getTime())
  ) {
    throw new RangeError("Economic calendar event is invalid");
  }
  const status = event.status?.trim().toUpperCase() || "SCHEDULED";
  if (!["SCHEDULED", "CANCELLED"].includes(status))
    throw new TypeError("Economic calendar status is invalid");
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
