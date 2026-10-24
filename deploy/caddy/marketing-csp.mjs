// DV-01: the marketing build writes its Content-Security-Policy (with the sha256 hashes of its
// exact inline scripts) to dist/_headers, the Pages format. The edge image turns that policy into
// a Caddy directive so Caddy serves the same header.
//   node deploy/caddy/marketing-csp.mjs apps/marketing/dist/_headers > marketing-csp.caddy
import { readFileSync } from "node:fs";

const [headersFile] = process.argv.slice(2);
if (!headersFile) throw new Error("usage: marketing-csp.mjs <path to _headers>");

const policies = readFileSync(headersFile, "utf8")
  .split("\n")
  .map((line) => /^\s+Content-Security-Policy:\s*(.+?)\s*$/.exec(line)?.[1])
  .filter((value) => value !== undefined);
if (policies.length !== 1)
  throw new Error(`Expected one CSP in ${headersFile}, got ${policies.length}`);
const [policy] = policies;
if (!/^[\x20-\x7e]+$/.test(policy) || policy.includes('"') || policy.includes("{"))
  throw new Error("The marketing CSP contains characters that cannot be placed in a Caddyfile");

// O-01: the public site makes no network request, so its policy says `connect-src 'none'`. The edge
// resolves MARKETING_CSP_CONNECT (set by the entrypoint only for a validated Sentry ingest origin);
// unset, the default below reproduces `connect-src 'none'` exactly.
if (!policy.includes("connect-src 'none';"))
  throw new Error("The marketing CSP is expected to say connect-src 'none'");
const withConnect = policy.replace(
  "connect-src 'none';",
  "connect-src {$MARKETING_CSP_CONNECT:'none'};",
);
process.stdout.write(`header Content-Security-Policy "${withConnect}"\n`);
