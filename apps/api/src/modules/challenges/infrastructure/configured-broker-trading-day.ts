import type { BrokerTradingDayPort } from "../application/index.js";

/** API-side adapter for the explicitly configured broker calendar. */
export class ConfiguredBrokerTradingDay implements BrokerTradingDayPort {
  private readonly formatter: Intl.DateTimeFormat;

  constructor(timeZone: string) {
    this.formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  forInstant(instant: Date): Promise<string> {
    const parts = this.formatter.formatToParts(instant);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year === undefined || month === undefined || day === undefined) {
      throw new RangeError("Broker trading day could not be derived");
    }
    return Promise.resolve(`${year}-${month}-${day}`);
  }
}

/** Canonical evaluation calendar. Commercial broker timezones never affect challenge metrics. */
export class UtcEvaluationTradingDay implements BrokerTradingDayPort {
  forInstant(instant: Date): Promise<string> {
    if (!Number.isFinite(instant.getTime())) throw new RangeError("Evaluation instant is invalid");
    return Promise.resolve(instant.toISOString().slice(0, 10));
  }
}
