export type RawEnvironment = Readonly<Record<string, string | undefined>>;

export function readRawEnvironment(override?: RawEnvironment): RawEnvironment {
  return override ?? process.env;
}
