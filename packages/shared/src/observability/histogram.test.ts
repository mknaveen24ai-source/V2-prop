import { describe, expect, it } from "vitest";
import { createMetricsRegistry } from "./metrics.js";
import { registerHistogram } from "./histogram.js";

const BUCKETS = [0.05, 1, 2, 5];

function line(text: string, series: string): number {
  const found = text.split("\n").find((candidate) => candidate.startsWith(`${series} `));
  if (found === undefined) throw new Error(`missing series ${series}`);
  return Number(found.slice(series.length + 1));
}

describe("registerHistogram (FI-03)", () => {
  function setup() {
    const registry = createMetricsRegistry("engine");
    const histogram = registerHistogram(registry, {
      name: "prop_venturas_test_latency_seconds",
      help: "Test latency.",
      labelNames: ["stage"],
      buckets: BUCKETS,
      zeroLabels: [{ stage: "detected" }, { stage: "disabled" }],
    });
    return { registry, histogram };
  }

  it("exposes every pre-zeroed series before the first observation", async () => {
    const { registry } = setup();
    const text = await registry.metrics();
    for (const stage of ["detected", "disabled"]) {
      for (const le of ["0.05", "1", "2", "5", "+Inf"])
        expect(
          line(
            text,
            `prop_venturas_test_latency_seconds_bucket{le="${le}",service="engine",stage="${stage}"}`,
          ),
        ).toBe(0);
      expect(
        line(text, `prop_venturas_test_latency_seconds_sum{service="engine",stage="${stage}"}`),
      ).toBe(0);
      expect(
        line(text, `prop_venturas_test_latency_seconds_count{service="engine",stage="${stage}"}`),
      ).toBe(0);
    }
  });

  it("counts an observation in the right cumulative buckets and only for its labels", async () => {
    const { registry, histogram } = setup();
    expect(histogram.observe({ stage: "disabled" }, 1.5)).toBe(true);
    const text = await registry.metrics();
    const series = (name: string, stage: string, le?: string) =>
      line(
        text,
        `prop_venturas_test_latency_seconds_${name}{${le === undefined ? "" : `le="${le}",`}service="engine",stage="${stage}"}`,
      );
    expect(series("bucket", "disabled", "0.05")).toBe(0);
    expect(series("bucket", "disabled", "1")).toBe(0);
    expect(series("bucket", "disabled", "2")).toBe(1);
    expect(series("bucket", "disabled", "5")).toBe(1);
    expect(series("bucket", "disabled", "+Inf")).toBe(1);
    expect(series("sum", "disabled")).toBe(1.5);
    expect(series("count", "disabled")).toBe(1);
    expect(series("count", "detected")).toBe(0);
  });

  it("clamps a negative duration to zero and drops non-finite values", async () => {
    const { registry, histogram } = setup();
    expect(histogram.observe({ stage: "detected" }, -3)).toBe(true);
    expect(histogram.observe({ stage: "detected" }, Number.NaN)).toBe(false);
    expect(histogram.observe({ stage: "detected" }, Number.POSITIVE_INFINITY)).toBe(false);
    const text = await registry.metrics();
    const base = 'service="engine",stage="detected"';
    expect(line(text, `prop_venturas_test_latency_seconds_count{${base}}`)).toBe(1);
    expect(line(text, `prop_venturas_test_latency_seconds_sum{${base}}`)).toBe(0);
    expect(line(text, `prop_venturas_test_latency_seconds_bucket{le="0.05",${base}}`)).toBe(1);
  });

  it("carries the service default label on every series", async () => {
    const { registry } = setup();
    const text = await registry.metrics();
    const series = text
      .split("\n")
      .filter((candidate) => candidate.startsWith("prop_venturas_test_latency_seconds"));
    expect(series.length).toBe(2 * (BUCKETS.length + 1 + 2));
    for (const candidate of series) expect(candidate).toContain('service="engine"');
  });

  it("supports an unlabelled histogram", async () => {
    const registry = createMetricsRegistry("engine");
    const histogram = registerHistogram(registry, {
      name: "prop_venturas_test_plain_seconds",
      help: "Plain.",
      buckets: BUCKETS,
      zeroLabels: [{}],
    });
    expect(
      line(await registry.metrics(), 'prop_venturas_test_plain_seconds_count{service="engine"}'),
    ).toBe(0);
    histogram.observe({}, 0.2);
    const text = await registry.metrics();
    expect(line(text, 'prop_venturas_test_plain_seconds_count{service="engine"}')).toBe(1);
    expect(line(text, 'prop_venturas_test_plain_seconds_bucket{le="1",service="engine"}')).toBe(1);
  });

  it("rejects an invalid bucket layout", () => {
    const registry = createMetricsRegistry("engine");
    const make = (buckets: number[]) =>
      registerHistogram(registry, {
        name: `prop_venturas_test_bad_${buckets.length}_seconds`,
        help: "Bad.",
        buckets,
      });
    expect(() => make([])).toThrow(/bucket/i);
    expect(() => make([1, 0.5])).toThrow(/ascending/i);
    expect(() => make([0.5, 0.5])).toThrow(/ascending/i);
    expect(() => make([0.5, Number.NaN, 2])).toThrow(/finite/i);
    expect(() => make([-1, 1])).toThrow(/positive/i);
  });

  it("refuses a label that was not declared instead of widening the series set", () => {
    const { histogram } = setup();
    expect(() =>
      (histogram as { observe(labels: Record<string, string>, seconds: number): boolean }).observe(
        { account: "a-1" },
        1,
      ),
    ).toThrow(/label/i);
  });
});
