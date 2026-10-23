// Perf-run preload: appends event-loop delay, RSS and heap every 5 s to PERF_PROBE_FILE (NDJSON).
import { appendFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";

const file = process.env.PERF_PROBE_FILE;
if (file) {
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  setInterval(() => {
    const memory = process.memoryUsage();
    appendFileSync(
      file,
      `${JSON.stringify({
        at: new Date().toISOString(),
        pid: process.pid,
        lagP50Ms: histogram.percentile(50) / 1e6,
        lagP99Ms: histogram.percentile(99) / 1e6,
        lagMaxMs: histogram.max / 1e6,
        rssMb: Math.round(memory.rss / 1048576),
        heapUsedMb: Math.round(memory.heapUsed / 1048576),
      })}\n`,
    );
    histogram.reset();
  }, 5_000).unref();
}
