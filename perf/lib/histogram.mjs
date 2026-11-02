// Prometheus histogram helpers for the perf scripts (FI-03): parse a /metrics scrape, take the
// difference between two scrapes and read quantiles the way PromQL's histogram_quantile does
// (linear interpolation inside the bucket, so the error is at most the bucket width).

const LABEL = /([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g;

function parseLabels(text) {
  const labels = {};
  for (const [, key, value] of text.matchAll(LABEL)) labels[key] = value;
  return labels;
}

function matches(labels, filter) {
  return Object.entries(filter).every(([key, value]) => labels[key] === value);
}

/**
 * Reads one histogram out of a Prometheus text exposition. Series whose labels match `filter`
 * (ignoring `le`) are summed, so a `service` default label never matters.
 * Returns null when the metric is absent from the scrape.
 */
export function parseHistogram(text, name, filter = {}) {
  const bucketCounts = new Map(); // le (number) -> cumulative count
  let sum = 0;
  let count = 0;
  let found = false;
  for (const line of text.split("\n")) {
    if (!line.startsWith(name)) continue;
    const match = /^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{([^}]*)\})?\s+(\S+)/.exec(line);
    if (match === null) continue;
    const [, series, rawLabels = "", rawValue] = match;
    const value = Number(rawValue);
    const labels = parseLabels(rawLabels);
    if (!matches(labels, filter)) continue;
    if (series === `${name}_bucket` && labels.le !== undefined) {
      const le = labels.le === "+Inf" ? Number.POSITIVE_INFINITY : Number(labels.le);
      bucketCounts.set(le, (bucketCounts.get(le) ?? 0) + value);
      found = true;
    } else if (series === `${name}_sum`) {
      sum += value;
      found = true;
    } else if (series === `${name}_count`) {
      count += value;
      found = true;
    }
  }
  if (!found) return null;
  const buckets = [...bucketCounts].sort(([a], [b]) => a - b).map(([le, n]) => ({ le, count: n }));
  return { buckets, sum, count };
}

/** `after - before` for two scrapes of the same histogram (a null `before` counts as zero). */
export function deltaHistogram(before, after) {
  if (after === null) return null;
  const previous = new Map((before?.buckets ?? []).map(({ le, count }) => [le, count]));
  return {
    buckets: after.buckets.map(({ le, count }) => ({ le, count: count - (previous.get(le) ?? 0) })),
    sum: after.sum - (before?.sum ?? 0),
    count: after.count - (before?.count ?? 0),
  };
}

/**
 * histogram_quantile(q, ...): null for an empty histogram; a rank in the +Inf bucket returns the
 * highest finite bound (PromQL does the same), so a sample above the last bucket reads as a
 * lower bound there.
 */
export function quantile(histogram, q) {
  if (histogram === null || histogram.count <= 0) return null;
  const { buckets } = histogram;
  const rank = q * histogram.count;
  let lowerBound = 0;
  let lowerCount = 0;
  for (const { le, count } of buckets) {
    if (count >= rank) {
      if (le === Number.POSITIVE_INFINITY) return lowerBound;
      const inBucket = count - lowerCount;
      if (inBucket <= 0) return le;
      return lowerBound + (le - lowerBound) * ((rank - lowerCount) / inBucket);
    }
    lowerBound = le;
    lowerCount = count;
  }
  return lowerBound;
}

/** count, mean and p50/p95/p99 in milliseconds (null when there were no observations). */
export function summarizeMilliseconds(histogram) {
  if (histogram === null || histogram.count <= 0) return { count: 0 };
  const ms = (seconds) => Number((seconds * 1_000).toFixed(1));
  return {
    count: histogram.count,
    meanMs: ms(histogram.sum / histogram.count),
    p50Ms: ms(quantile(histogram, 0.5)),
    p95Ms: ms(quantile(histogram, 0.95)),
    p99Ms: ms(quantile(histogram, 0.99)),
  };
}

/** Largest finite bucket bound with observations at or below it, i.e. the bucket holding the max. */
export function maxBucketSeconds(histogram) {
  if (histogram === null || histogram.count <= 0) return null;
  let previous = 0;
  for (const { le, count } of histogram.buckets) {
    if (count >= histogram.count) return le === Number.POSITIVE_INFINITY ? previous : le;
    previous = le;
  }
  return previous;
}
