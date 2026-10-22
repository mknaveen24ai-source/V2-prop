import { build } from "vite";
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
import { verifyOutput } from "./verify-output.mjs";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(appRoot, "dist");
const renderer = resolve(output, ".prerender");

await build({ root: appRoot });
try {
  await build({
    root: appRoot,
    build: {
      ssr: "src/entry-server.tsx",
      outDir: renderer,
      emptyOutDir: true,
      copyPublicDir: false,
      rollupOptions: { output: { entryFileNames: "entry-server.mjs" } },
    },
  });
  const { render, paths, origin, v2Paths } = await import(
    pathToFileURL(resolve(renderer, "entry-server.mjs")).href
  );
  const template = await readFile(resolve(output, "index.html"), "utf8");
  if (!template.includes("<!--route-head-->") || !template.includes("<!--route-content-->"))
    throw new Error("Prerender template markers are missing");
  const inlineScripts = new Set();
  for (const route of [...paths, "/404"]) {
    const { head, content } = render(route);
    const file = resolve(output, route === "/" ? "index.html" : `${route.slice(1)}.html`);
    await mkdir(dirname(file), { recursive: true });
    const html = template
      .replace("<!--route-head-->", head)
      .replace("<!--route-content-->", content)
      .replace('id="root"', 'id="root" data-prerendered="true"');
    await writeFile(file, html);
    for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
      if (match[1]) inlineScripts.add(match[1]);
    }
  }
  // VENTURA X preview routes render on the client from an empty, noindex shell.
  const v2Head =
    '<title>VENTURA X preview · Prop Venturas</title><meta name="robots" content="noindex, nofollow" />';
  for (const route of v2Paths) {
    const file = resolve(output, `${route.slice(1)}.html`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      template.replace("<!--route-head-->", v2Head).replace("<!--route-content-->", ""),
    );
  }
  // Allow only exact emitted theme/structured-data content, never arbitrary inline JS.
  const hashes = [...inlineScripts]
    .map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`)
    .join(" ");
  const csp = `default-src 'self'; script-src 'self' ${hashes}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'`;
  await writeFile(
    resolve(output, "_headers"),
    `/*\n  Content-Security-Policy: ${csp}\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Content-Type-Options: nosniff\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n  X-Frame-Options: DENY\n`,
  );
  await rm(renderer, { recursive: true, force: true });
  const result = await verifyOutput(output, paths, origin);
  console.log(
    `Prerendered ${paths.length} public routes plus a genuine 404. Static output verified.`,
    result,
  );
} finally {
  await rm(renderer, { recursive: true, force: true });
}
