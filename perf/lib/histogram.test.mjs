// node --test perf/lib/histogram.test.mjs
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deltaHistogram,
  maxBucketSeconds,
  parseHistogram,
  quantile,
  summarizeMilliseconds,
} from "./histogram.mjs";

const NAME = "prop_venturas_engine_breach_latency_seconds";
const scrape = (disabled, extra = "") => `# HELP ${NAME} x
# TYPE ${NAME} histogram
${NAME}_bucket{le="0.5",service="engine",stage="disabled"} ${disabled[0]}
${NAME}_bucket{le="1",service="engine",stage="disabled"} ${disabled[1]}
${NAME}_bucket{le="2",service="engine",stage="disabled"} ${disabled[2]}
${NAME}_bucket{le="5",service="engine",stage="disabled"} ${disabled[3]}
${NAME}_bucket{le="+Inf",service="engine",stage="disabled"} ${disabled[4]}
${NAME}_sum{service="engine",stage="disabled"} ${disabled[5]}
${NAME}_count{service="engine",stage="disabled"} ${disabled[4]}
${NAME}_bucket{le="0.5",service="engine",stage="detected"} 7
${NAME}_bucket{le="+Inf",service="engine",stage="detected"} 7
${NAME}_sum{service="engine",stage="detected"} 1
${NAME}_count{service="engine",stage="detected"} 7
${extra}`;

// 10 observations: 2 <= 0.5, 6 <= 1, 9 <= 2, 10 <= 5.
const TEN = [2, 6, 9, 10, 10, 11.2];

describe("parseHistogram", () => {
  it("reads one stage and ignores the other series and the default service label", () => {
    const histogram = parseHistogram(scrape(TEN), NAME, { stage: "disabled" });
    assert.deepEqual(histogram.buckets, [
      { le: 0.5, count: 2 },
      { le: 1, count: 6 },
      { le: 2, count: 9 },
      { le: 5, count: 10 },
      { le: Number.POSITIVE_INFINITY, count: 10 },
    ]);
    assert.equal(histogram.count, 10);
    assert.equal(histogram.sum, 11.2);
  });

  it("returns null when the metric is not exposed", () => {
    assert.equal(parseHistogram("up 1\n", NAME, { stage: "disabled" }), null);
    assert.equal(parseHistogram(scrape(TEN), NAME, { stage: "liquidated" }), null);
  });

  it("does not confuse a metric that merely starts with the same name", () => {
    const text = `${NAME}_extra_count{stage="disabled"} 99\n`;
    assert.equal(parseHistogram(text, NAME, { stage: "disabled" }), null);
  });
});

describe("quantile (histogram_quantile)", () => {
  const histogram = parseHistogram(scrape(TEN), NAME, { stage: "disabled" });

  it("interpolates linearly inside the bucket holding the rank", () => {
    // rank 5 is in (0.5, 1]: 0.5 + 0.5 * (5 - 2) / 4
    assert.equal(quantile(histogram, 0.5), 0.875);
    // rank 9.5 is in (2, 5]: 2 + 3 * (9.5 - 9) / 1
    assert.equal(quantile(histogram, 0.95), 3.5);
    assert.ok(Math.abs(quantile(histogram, 0.99) - 4.7) < 1e-9);
  });

  it("starts the first bucket at zero", () => {
    const first = {
      buckets: [
        { le: 1, count: 4 },
        { le: Number.POSITIVE_INFINITY, count: 4 },
      ],
      sum: 2,
      count: 4,
    };
    assert.equal(quantile(first, 0.5), 0.5);
  });

  it("returns null for an empty histogram", () => {
    assert.equal(
      quantile(parseHistogram(scrape([0, 0, 0, 0, 0, 0]), NAME, { stage: "disabled" }), 0.95),
      null,
    );
    assert.equal(quantile(null, 0.95), null);
  });

  it("answers with the highest finite bound for a rank in the +Inf bucket", () => {
    const slow = {
      buckets: [
        { le: 5, count: 1 },
        { le: Number.POSITIVE_INFINITY, count: 10 },
      ],
      sum: 100,
      count: 10,
    };
    assert.equal(quantile(slow, 0.95), 5);
  });
});

describe("deltaHistogram", () => {
  it("subtracts the earlier scrape so only the run's observations remain", () => {
    const before = parseHistogram(scrape([1, 1, 1, 1, 1, 0.2]), NAME, { stage: "disabled" });
    const after = parseHistogram(scrape([3, 7, 10, 11, 11, 11.4]), NAME, { stage: "disabled" });
    const delta = deltaHistogram(before, after);
    assert.equal(delta.count, 10);
    assert.ok(Math.abs(delta.sum - 11.2) < 1e-9);
    assert.deepEqual(
      delta.buckets.map(({ count }) => count),
      [2, 6, 9, 10, 10],
    );
    assert.equal(quantile(delta, 0.5), 0.875);
  });

  it("treats a missing earlier scrape as zero and a missing later one as absent", () => {
    const after = parseHistogram(scrape(TEN), NAME, { stage: "disabled" });
    assert.equal(deltaHistogram(null, after).count, 10);
    assert.equal(deltaHistogram(after, null), null);
  });
});

describe("summaries", () => {
  it("reports count, mean and p50/p95/p99 in milliseconds", () => {
    const histogram = parseHistogram(scrape(TEN), NAME, { stage: "disabled" });
    assert.deepEqual(summarizeMilliseconds(histogram), {
      count: 10,
      meanMs: 1120,
      p50Ms: 875,
      p95Ms: 3500,
      p99Ms: 4700,
    });
    assert.deepEqual(summarizeMilliseconds(null), { count: 0 });
  });

  it("finds the bucket that holds the slowest observation", () => {
    assert.equal(maxBucketSeconds(parseHistogram(scrape(TEN), NAME, { stage: "disabled" })), 5);
    const overflow = parseHistogram(scrape([0, 0, 0, 0, 3, 90]), NAME, { stage: "disabled" });
    assert.equal(maxBucketSeconds(overflow), 5);
  });
});
