/** Adds a compile-time identity while preserving the runtime representation. */
export type Brand<Value, Name extends string> = Value & {
  readonly __brand: Name;
};
