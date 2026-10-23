// The harness fabricates prices. It must never be importable where real accounts trade.
export const HARNESS_ENVIRONMENTS = Object.freeze(["local", "test"] as const);

export class HarnessEnvironmentError extends Error {
  constructor(appEnv: string | undefined) {
    super(
      `Test harness refuses to load: APP_ENV must be one of ${HARNESS_ENVIRONMENTS.join(", ")} (got ${appEnv === undefined ? "unset" : JSON.stringify(appEnv)})`,
    );
    this.name = "HarnessEnvironmentError";
  }
}

export function assertHarnessEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  const appEnv = env["APP_ENV"];
  if (!(HARNESS_ENVIRONMENTS as readonly string[]).includes(appEnv ?? ""))
    throw new HarnessEnvironmentError(appEnv);
}

assertHarnessEnvironment();
