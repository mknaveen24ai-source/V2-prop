// Test-stack preload: shifts the process wall clock by SEC_CLOCK_OFFSET_MS so a disposable stack
// can start at another instant (SEC_CLOCK_AT) or be moved forward on restart (SEC_CLOCK_ADVANCE_HOURS);
// zero by default. Loaded only by security-tests/stack.mjs.
const offset = Number(process.env.SEC_CLOCK_OFFSET_MS ?? 0);
if (offset !== 0) {
  const RealDate = Date;
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = ShiftedDate;
}
