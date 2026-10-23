// DV-01 container HEALTHCHECK probe for the API and Engine images.
//   node http-healthcheck.mjs <path> <port variable> <default port>
// Exits 0 only when the service's own readiness endpoint answers 2xx within 4 s. The port
// follows the service's config (PORT wins over the service-specific variable).
const [path, portVariable, defaultPort] = process.argv.slice(2);
const port = process.env.PORT || process.env[portVariable] || defaultPort;

try {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    signal: AbortSignal.timeout(4_000),
  });
  process.exitCode = response.ok ? 0 : 1;
} catch {
  process.exitCode = 1;
}
