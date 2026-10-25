import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// O-01: browser error tracking is off without a DSN and scrubs everything it sends.
const init = vi.fn();
const captureException = vi.fn();
vi.mock("@sentry/browser", () => ({ init, captureException }));

const DSN = "https://0123456789abcdef@o1.ingest.sentry.io/2";

describe("support error tracking (O-01)", () => {
  beforeEach(() => {
    init.mockReset();
    captureException.mockReset();
    vi.resetModules();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("loads and initialises nothing when no DSN is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const { initErrorTracking, reportBrowserError } = await import("./error-tracking");
    initErrorTracking();
    await new Promise((resolve) => setTimeout(resolve, 20));
    reportBrowserError(new Error("ignored"));
    expect(init).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it("initialises with PII off, release/environment tags and the shared scrubber", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    vi.stubEnv("NEXT_PUBLIC_SENTRY_RELEASE", "prop-venturas-edge:sha-abc");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT", "production");
    const { initErrorTracking, reportBrowserError } = await import("./error-tracking");
    initErrorTracking();
    await vi.waitFor(() => expect(init).toHaveBeenCalledOnce());
    const options = init.mock.calls[0]?.[0] as {
      dsn: string;
      release: string;
      environment: string;
      sendDefaultPii: boolean;
      initialScope: { tags: { service: string } };
      beforeSend: (event: object) => object;
    };
    expect(options).toMatchObject({
      dsn: DSN,
      release: "prop-venturas-edge:sha-abc",
      environment: "production",
      sendDefaultPii: false,
      initialScope: { tags: { service: "support" } },
    });
    const scrubbed = JSON.stringify(
      options.beforeSend({
        message: "failed for jane@example.com",
        request: { url: "https://x.test/reset?token=Zq3vN8xR1mTk5Yc7Wd2Pb9LsHf4GjA6eUoXiCnV0tBw" },
        user: { email: "jane@example.com" },
      }),
    );
    expect(scrubbed).not.toContain("jane@example.com");
    expect(scrubbed).not.toContain("Zq3vN8xR1mTk5Yc7Wd2Pb9LsHf4GjA6eUoXiCnV0tBw");
    const failure = new Error("render failed");
    reportBrowserError(failure);
    expect(captureException).toHaveBeenCalledWith(failure);
  });
});
