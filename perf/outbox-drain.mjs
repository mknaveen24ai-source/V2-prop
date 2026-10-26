// Outbox drain: queue JOBS ChallengeSettlementEvaluated triggers for seeded attempts (the event the
// Engine writes after a settlement) and time the Worker → API internal evaluate-completion path.
// node perf/outbox-drain.mjs [--jobs 10000] [--stack security-tests/.state/stack.json]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    jobs: { type: "string", default: "10000" },
    stack: { type: "string", default: "security-tests/.state/stack.json" },
    "timeout-seconds": { type: "string", default: "1800" },
  },
});
const jobs = Number(values.jobs);
const { databaseUrl } = JSON.parse(readFileSync(values.stack, "utf8"));
const psql = (sql) =>
  execFileSync("psql", [databaseUrl, "-AtqX", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
  }).trim();

const tag = `perf-outbox-${Date.now()}`;
const queued = Number(
  psql(`WITH attempts AS (
          SELECT id FROM challenge_phase_attempts ORDER BY id LIMIT ${jobs}
        ), inserted AS (
          INSERT INTO outbox_messages
            (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
          SELECT gen_random_uuid(),'ChallengeSettlementEvaluated','ChallengePhaseAttempt',id,
                 jsonb_build_object('attemptId',id::text,'perfTag','${tag}'),
                 prop_venturas_risk_now(),prop_venturas_risk_now(),0
            FROM attempts RETURNING 1
        ) SELECT count(*) FROM inserted`),
);
const started = Date.now();
console.log(`queued ${queued} jobs (${tag})`);

const status = () => {
  const [published, failed, retrying, pending] = psql(
    `SELECT count(*) FILTER (WHERE published_at IS NOT NULL),
            count(*) FILTER (WHERE published_at IS NOT NULL AND last_error_code IS NOT NULL),
            count(*) FILTER (WHERE published_at IS NULL AND attempt_count > 0),
            count(*) FILTER (WHERE published_at IS NULL)
       FROM outbox_messages WHERE payload->>'perfTag' = '${tag}'`,
  )
    .split("|")
    .map(Number);
  return { published, failed, retrying, pending };
};

let last = status();
let lastProgressAt = Date.now();
const samples = [];
while (last.pending > 0) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  const now = status();
  const seconds = Math.round((Date.now() - started) / 1000);
  samples.push({ seconds, ...now });
  console.log(JSON.stringify({ seconds, ...now }));
  if (now.published > last.published) lastProgressAt = Date.now();
  last = now;
  // A queue with pending work and no progress for 2 minutes is stalled.
  if (Date.now() - lastProgressAt > 120_000 || seconds > Number(values["timeout-seconds"])) break;
}
const seconds = (Date.now() - started) / 1000;
console.log(
  JSON.stringify(
    {
      jobs: queued,
      drained: last.pending === 0,
      drainSeconds: Number(seconds.toFixed(1)),
      jobsPerSecond: Number((last.published / seconds).toFixed(1)),
      ...last,
      stalled: last.pending > 0,
    },
    null,
    2,
  ),
);
process.exitCode = last.pending === 0 && last.retrying === 0 ? 0 : 1;
