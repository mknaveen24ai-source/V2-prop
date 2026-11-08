/**
 * Display clock for the two account timers. Time advances from a server instant using a monotonic
 * clock (`performance.now()`), never device wall time, so a device clock change, a timezone change
 * or a long hidden tab cannot extend paid time. The display is conservative: the server instant
 * was produced somewhere between request start and response receipt, so the earliest possible
 * receipt gives the largest possible true "now", i.e. the smallest remaining time. Unknown
 * transport delay is reported as uncertainty and is never added to the remaining time.
 */
export interface LifecycleClockAnchor {
  readonly serverMilliseconds: number;
  /** Monotonic reading taken immediately before the request was sent. */
  readonly requestStartedMonotonic: number;
  /** Monotonic reading taken when the response arrived. */
  readonly receivedMonotonic: number;
  /** Upper bound of the unknown transport delay, in milliseconds (never negative). */
  readonly uncertaintyMilliseconds: number;
}

/**
 * Parses every instant form the contract accepts (`Z`, `+HH:MM`, `+HH`, space separator, 1-9
 * fraction digits). Returns `NaN` for anything else; the device zone is never assumed.
 */
export function parseLifecycleInstant(value: string): number {
  const match =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(
      value,
    );
  if (match === null) return Number.NaN;
  const [, day, time, fraction = "", zone = "Z"] = match;
  const offset =
    zone.toUpperCase() === "Z"
      ? "Z"
      : zone.length === 3
        ? `${zone}:00`
        : zone.includes(":")
          ? zone
          : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  return Date.parse(`${day}T${time}.${fraction.padEnd(3, "0").slice(0, 3)}${offset}`);
}

export function lifecycleClockAnchor(
  serverNow: string,
  requestStartedMonotonic: number,
  receivedMonotonic: number = requestStartedMonotonic,
): LifecycleClockAnchor {
  const serverMilliseconds = parseLifecycleInstant(serverNow);
  if (
    !Number.isFinite(serverMilliseconds) ||
    !Number.isFinite(requestStartedMonotonic) ||
    !Number.isFinite(receivedMonotonic)
  ) {
    throw new Error("ACCOUNT_LIFECYCLE_CLOCK_UNAVAILABLE");
  }
  return {
    serverMilliseconds,
    requestStartedMonotonic,
    receivedMonotonic: Math.max(receivedMonotonic, requestStartedMonotonic),
    uncertaintyMilliseconds: Math.max(0, receivedMonotonic - requestStartedMonotonic),
  };
}

/** Conservative server "now": server instant plus the time since the request started. */
export function lifecycleDisplayNow(anchor: LifecycleClockAnchor, monotonicNow: number): number {
  return anchor.serverMilliseconds + Math.max(0, monotonicNow - anchor.requestStartedMonotonic);
}

/** Whole seconds remaining, rounded up, clamped at zero; `null` when there is no deadline. */
export function lifecycleRemainingSeconds(
  deadline: string | null,
  serverNowMilliseconds: number,
): number | null {
  if (deadline === null) return null;
  const end = parseLifecycleInstant(deadline);
  if (!Number.isFinite(end)) return null;
  return Math.max(0, Math.ceil((end - serverNowMilliseconds) / 1000));
}

/** DD:HH:MM:SS. */
export function formatLifecycleRemaining(seconds: number | null): string {
  if (seconds === null) return "Not started";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [days, hours, minutes, remainder].map((part) => String(part).padStart(2, "0")).join(":");
}

export type LifecycleSeverity = "none" | "normal" | "warning" | "urgent" | "reached";

const HOUR = 3600;

/** Subscription: warning under 24 hours (visual only). */
export function subscriptionSeverity(seconds: number | null): LifecycleSeverity {
  if (seconds === null) return "none";
  if (seconds === 0) return "reached";
  return seconds < 24 * HOUR ? "warning" : "normal";
}

/** Inactivity: warning under 48 hours, urgent under 24 hours. */
export function inactivitySeverity(seconds: number | null): LifecycleSeverity {
  if (seconds === null) return "none";
  if (seconds === 0) return "reached";
  if (seconds < 24 * HOUR) return "urgent";
  return seconds < 48 * HOUR ? "warning" : "normal";
}

/** Exact UTC instant, e.g. "2026-11-12 12:00:00 UTC"; the readable deadline. */
export function formatLifecycleInstant(value: string | null): string {
  if (value === null) return "Not started";
  const milliseconds = parseLifecycleInstant(value);
  if (!Number.isFinite(milliseconds)) return "Unavailable";
  return new Date(milliseconds)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d+Z$/, " UTC");
}
