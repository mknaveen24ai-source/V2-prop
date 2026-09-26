import type { BrokerCalendarPort } from "../application/index.js";

/** Broker calendar with an explicit IANA timezone and no production default. */
export class ConfiguredBrokerCalendar implements BrokerCalendarPort {
  private readonly formatter: Intl.DateTimeFormat;

  constructor(readonly timeZone: string) {
    if (timeZone.trim().length === 0) throw new TypeError("Broker calendar timezone is required.");
    this.formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  brokerTradingDay(instant: Date): string {
    const parts = this.formatter.formatToParts(instant);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year === undefined || month === undefined || day === undefined) {
      throw new RangeError("Broker trading day could not be derived from configured calendar.");
    }
    return `${year}-${month}-${day}`;
  }
}

/** Canonical UTC calendar for evaluation risk, day, week, and duration boundaries. */
export class UtcEvaluationCalendar implements BrokerCalendarPort {
  brokerTradingDay(instant: Date): string {
    if (!Number.isFinite(instant.getTime())) throw new RangeError("Evaluation instant is invalid");
    return instant.toISOString().slice(0, 10);
  }
}
