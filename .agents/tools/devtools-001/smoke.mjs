import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { QueryClient } from "@tanstack/react-query";
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
  InMemorySpanExporter,
} from "@opentelemetry/sdk-trace-base";
const evidence = new URL("../../../output/devtools-001/", import.meta.url);
await mkdir(evidence, { recursive: true });
const results = [];
const q = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let reads = 0;
assert.equal(
  await q
    .fetchQuery({
      queryKey: ["synthetic-summary"],
      queryFn: async () => {
        reads++;
        return { label: "SYNTHETIC", count: 3 };
      },
      staleTime: 60000,
    })
    .then((x) => x.count),
  3,
);
await q.fetchQuery({
  queryKey: ["synthetic-summary"],
  queryFn: async () => {
    reads++;
    return {};
  },
  staleTime: 60000,
});
assert.equal(reads, 1);
await q.invalidateQueries({ queryKey: ["synthetic-summary"] });
await q.fetchQuery({
  queryKey: ["synthetic-summary"],
  queryFn: async () => {
    reads++;
    return { count: 4 };
  },
});
assert.equal(reads, 2);
await assert.rejects(
  q.fetchQuery({
    queryKey: ["synthetic-error"],
    queryFn: async () => {
      throw Error("synthetic-unavailable");
    },
  }),
  /synthetic-unavailable/,
);
results.push({
  tool: "TanStack Query",
  assertions: 4,
  result: "PASS",
  scope: "synthetic cache only; app integration pending",
});
const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
const tracer = provider.getTracer("prop-venturas-devtools-synthetic");
const parent = tracer.startSpan("synthetic.api.request");
parent.end();
await provider.forceFlush();
const spans = exporter.getFinishedSpans();
assert.equal(spans.length, 1);
assert.equal(spans[0].name, "synthetic.api.request");
assert.deepEqual(spans[0].attributes, {});
results.push({
  tool: "OpenTelemetry",
  assertions: 3,
  result: "PASS",
  scope: "in-memory synthetic span only; distributed app trace pending",
});
await provider.shutdown();
q.clear();
await writeFile(new URL("library-smoke.json", evidence), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
