export interface Clock {
  now(): Date;
}

/** The production clock boundary for code that needs the current UTC instant. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
