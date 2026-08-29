export interface Ok<Value> {
  readonly ok: true;
  readonly value: Value;
}

export interface Err<ErrorValue> {
  readonly ok: false;
  readonly error: ErrorValue;
}

export type Result<Value, ErrorValue> = Ok<Value> | Err<ErrorValue>;

export function ok<Value>(value: Value): Ok<Value> {
  return { ok: true, value };
}

export function err<ErrorValue>(error: ErrorValue): Err<ErrorValue> {
  return { error, ok: false };
}
