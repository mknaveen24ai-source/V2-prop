/** F-03 minimum age (DECISIONS.md D-08): 18, checked server-side from the KYC date of birth. */
export const MINIMUM_AGE_YEARS = 18;

export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** A real calendar date from `YYYY-MM-DD`, or null. No time zone is involved. */
export function parseCalendarDate(value: string): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth ? Object.freeze({ year, month, day }) : null;
}

/** Today's calendar date in UTC, so the result never depends on the server's time zone. */
export function utcCalendarDate(now: Date): CalendarDate {
  return Object.freeze({
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1,
    day: now.getUTCDate(),
  });
}

function compareDates(left: CalendarDate, right: CalendarDate): number {
  return left.year - right.year || left.month - right.month || left.day - right.day;
}

/**
 * Whether a person born on `birth` is at least `years` old on `today` (both calendar dates). The
 * birthday is reached on `birth + years`; someone born on 29 February reaches it on 1 March in a
 * year without a 29 February (the conservative reading).
 */
export function hasReachedAge(birth: CalendarDate, today: CalendarDate, years: number): boolean {
  const target = birth.year + years;
  const leapDay = birth.month === 2 && birth.day === 29;
  const isLeapYear = new Date(Date.UTC(target, 1, 29)).getUTCMonth() === 1;
  const birthday: CalendarDate =
    leapDay && !isLeapYear
      ? { year: target, month: 3, day: 1 }
      : { year: target, month: birth.month, day: birth.day };
  return compareDates(today, birthday) >= 0;
}

export type DateOfBirthVerdict = "OK" | "INVALID" | "IN_THE_FUTURE" | "UNDER_MINIMUM_AGE";

/** `INVALID` covers any string that is not a real `YYYY-MM-DD` calendar date. */
export function assessDateOfBirth(value: string, now: Date): DateOfBirthVerdict {
  const birth = parseCalendarDate(value);
  if (birth === null) return "INVALID";
  const today = utcCalendarDate(now);
  if (compareDates(birth, today) > 0) return "IN_THE_FUTURE";
  return hasReachedAge(birth, today, MINIMUM_AGE_YEARS) ? "OK" : "UNDER_MINIMUM_AGE";
}
