import type { Clock } from "./index.js";

const DAY = 86_400_000;
export const UTC_WEEK = 7 * DAY;

/** All billing windows are half-open and share this UTC calendar. */
export class WeeklyBillingCalendar {
  constructor(private readonly clock: Clock) {}

  now(): Date {
    return this.clock.now();
  }
  weekStart(at: Date): Date {
    if (!Number.isFinite(at.getTime())) throw new RangeError("BILLING_TIME_INVALID");
    const midnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
    return new Date(midnight - ((at.getUTCDay() + 6) % 7) * DAY);
  }
  paymentWindowOpen(at: Date = this.now()): boolean {
    const offset = at.getTime() - this.weekStart(at).getTime();
    return offset >= 5 * DAY && offset < UTC_WEEK;
  }
  assertPaymentWindow(at: Date = this.now()): void {
    if (!this.paymentWindowOpen(at)) throw new Error("BILLING_PAYMENT_WINDOW_CLOSED");
  }
  upcomingPeriod(at: Date = this.now()) {
    this.assertPaymentWindow(at);
    const start = new Date(this.weekStart(at).getTime() + UTC_WEEK);
    return Object.freeze({ start, end: new Date(start.getTime() + UTC_WEEK), deadline: start });
  }
  periodEnd(start: Date): Date {
    if (this.weekStart(start).getTime() !== start.getTime())
      throw new Error("BILLING_PERIOD_INVALID");
    return new Date(start.getTime() + UTC_WEEK);
  }
  renewalEligible(paidThrough: Date, at: Date = this.now()): boolean {
    return (
      this.paymentWindowOpen(at) &&
      this.upcomingPeriod(at).start.getTime() === paidThrough.getTime()
    );
  }
}
