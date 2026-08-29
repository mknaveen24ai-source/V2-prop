/**
 * @propfirm/shared - Time & Date Utilities
 * ISO UTC string representations and timestamp contracts.
 */

export type ISODateString = string; // e.g. "2026-08-28T21:50:00.000Z"
export type UnixTimestampMs = number;

export interface DateRange {
  readonly from: ISODateString;
  readonly to: ISODateString;
}

export function getCurrentIsoTimestamp(): ISODateString {
  return new Date().toISOString();
}

export function getCurrentUnixMs(): UnixTimestampMs {
  return Date.now();
}
