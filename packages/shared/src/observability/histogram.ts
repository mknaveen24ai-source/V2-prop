// FI-03: generic histogram registration.
//
// D-35: this file and `metrics.ts` are the only places that import `prom-client`, so the Phase 08
// swap to `@prometheus-io/client` stays a two-file change. Services never import `prom-client`.
import { Histogram, type Registry } from "prom-client";

export interface HistogramSpec<Label extends string = never> {
  readonly name: string;
  readonly help: string;
  readonly labelNames?: readonly Label[];
  /** Upper bounds in seconds, finite, positive and strictly ascending (`+Inf` is implicit). */
  readonly buckets: readonly number[];
  /**
   * Label sets created at 0 on registration. Prometheus `increase()` / `rate()` cannot see a
   * series that is first scraped at 1, so a rare event (a breach) needs its series to exist
   * before it happens. Use `[{}]` for an unlabelled histogram.
   */
  readonly zeroLabels?: readonly Readonly<Record<Label, string>>[];
}

export interface HistogramHandle<Label extends string = never> {
  /**
   * Records `seconds` for the label set. A negative duration (clock step) clamps to 0; a
   * non-finite one records nothing. Returns whether a value was recorded. A label that was not
   * declared throws: the series set must stay bounded.
   */
  observe(labels: Readonly<Record<Label, string>>, seconds: number): boolean;
}

function assertBuckets(name: string, buckets: readonly number[]): void {
  if (buckets.length === 0) throw new RangeError(`Histogram ${name} needs at least one bucket`);
  let previous = 0;
  for (const bucket of buckets) {
    if (!Number.isFinite(bucket))
      throw new RangeError(`Histogram ${name} buckets must be finite numbers`);
    if (bucket <= 0) throw new RangeError(`Histogram ${name} buckets must be positive`);
    if (bucket <= previous)
      throw new RangeError(`Histogram ${name} buckets must be strictly ascending`);
    previous = bucket;
  }
}

/** Registers a duration histogram (seconds) and returns its observe handle. */
export function registerHistogram<Label extends string = never>(
  registry: Registry,
  spec: HistogramSpec<Label>,
): HistogramHandle<Label> {
  assertBuckets(spec.name, spec.buckets);
  const histogram = new Histogram<Label>({
    name: spec.name,
    help: spec.help,
    labelNames: [...(spec.labelNames ?? [])],
    buckets: [...spec.buckets],
    registers: [registry],
  });
  for (const labels of spec.zeroLabels ?? []) histogram.zero({ ...labels });
  return {
    observe(labels, seconds) {
      if (!Number.isFinite(seconds)) return false;
      histogram.observe({ ...labels }, Math.max(0, seconds));
      return true;
    },
  };
}
