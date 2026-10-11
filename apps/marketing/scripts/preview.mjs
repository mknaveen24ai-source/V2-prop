// Local static QA server: mirrors Pages' extension-less HTML and real 404 behavior.
// This development utility is never copied into dist or deployed as a backend.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, extname, sep } from "node:path";

const output = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
const args = process.argv.slice(2);
const portIndex = args.indexOf("--port");
const port = portIndex < 0 ? 4174 : Number(args[portIndex + 1]);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid preview port");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/vnd.microsoft.icon",
  ".png": "image/png",
  ".webp": "image/webp",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};
const headerFile = await readFile(resolve(output, "_headers"), "utf8");
const headers = Object.fromEntries(
  headerFile
    .split("\n")
    .filter((line) => line.startsWith("  "))
    .map((line) => {
      const index = line.indexOf(":");
      return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
    }),
);

const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    const base = resolve(output, `.${pathname}`);
    if (base !== output && !base.startsWith(`${output}${sep}`)) {
      response.writeHead(400);
      response.end();
      return;
    }
    const normalized =
      pathname === "/" ? "index.html" : pathname.replace(/^\//, "").replace(/\/+$/, "");
    let target;
    for (const candidate of [resolve(output, normalized), resolve(output, `${normalized}.html`)]) {
      try {
        if ((await stat(candidate)).isFile() && !["_headers", "_redirects"].includes(normalized)) {
          target = candidate;
          break;
        }
      } catch {
        /* Missing assets must receive 404 rather than homepage HTML. */
      }
    }
    const status = target ? 200 : 404;
    const file = target ?? resolve(output, "404.html");
    const content = await readFile(file);
    response.writeHead(status, {
      ...headers,
      "Content-Type": mime[extname(file)] ?? "application/octet-stream",
    });
    response.end(request.method === "HEAD" ? undefined : content);
  } catch {
    response.writeHead(400);
    response.end("Invalid request");
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`Marketing static preview: http://127.0.0.1:${port}`),
);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close());
