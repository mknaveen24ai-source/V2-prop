import { readFile, readdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { gzipSync } from "node:zlib";

export async function verifyOutput(directory, paths, origin) {
  const files = await readdir(directory, { recursive: true, withFileTypes: true });
  const assets = files
    .filter((file) => file.isFile())
    .map((file) => resolve(file.parentPath, file.name));
  const forbidden =
    /(?:@propfirm\/(?:api|engine|worker|database|providers|config)|\/api\/v1|\/realtime|(?:wss?|postgres(?:ql)?|redis):\/\/|DATABASE_URL|REDIS_URL|INTERNAL_SERVICE_AUTH_SECRET|BIQUOTE_BASE_URL|PLISIO_API_KEY|RESEND_API_KEY|(?:sk-ant-api|sk-proj)-[A-Za-z0-9_-]+|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/;
  let jsBytes = 0;
  let jsGzipBytes = 0;
  let cssBytes = 0;
  let cssGzipBytes = 0;
  for (const file of assets) {
    const extension = extname(file);
    if (![".html", ".js", ".css", ".xml", ".txt"].includes(extension)) continue;
    const content = await readFile(file);
    if (forbidden.test(content.toString()))
      throw new Error(
        `Private reference detected in ${file.slice(directory.length)}; matched values are suppressed`,
      );
    if (extension === ".js") {
      jsBytes += content.length;
      jsGzipBytes += gzipSync(content).length;
    }
    if (extension === ".css") {
      cssBytes += content.length;
      cssGzipBytes += gzipSync(content).length;
    }
  }
  const sitemap = await readFile(resolve(directory, "sitemap.xml"), "utf8");
  for (const path of paths) {
    const file = resolve(directory, path === "/" ? "index.html" : `${path.slice(1)}.html`);
    const html = await readFile(file, "utf8");
    if ((html.match(/<h1[\s>]/g) ?? []).length !== 1 || !html.includes('data-prerendered="true"'))
      throw new Error(`Missing prerendered content for ${path}`);
    if (!html.includes(`rel="canonical" href="${origin}${path}"`))
      throw new Error(`Wrong canonical URL for ${path}`);
    if (
      (html.match(/<title>/g) ?? []).length !== 1 ||
      !html.includes('property="og:title"') ||
      !html.includes('name="twitter:card"')
    )
      throw new Error(`Missing static metadata for ${path}`);
    if (!sitemap.includes(`<loc>${origin}${path}</loc>`))
      throw new Error(`Missing sitemap route ${path}`);
    for (const match of html.matchAll(/(?:src|href)="(\/(?:assets|images)\/[^"?]+)"/g)) {
      await readFile(resolve(directory, `.${match[1]}`));
    }
  }
  if ((sitemap.match(/<loc>/g) ?? []).length !== paths.length)
    throw new Error("Sitemap contains unexpected pages");
  const notFound = await readFile(resolve(directory, "404.html"), "utf8");
  if (!notFound.includes("noindex, follow") || !notFound.includes("Page not found"))
    throw new Error("Missing proper 404 document");
  if (
    assets.some((file) =>
      /(?:\.prerender|entry-server|\.map$|_worker\.js|(?:^|\/)functions\/)/.test(file),
    )
  )
    throw new Error("Non-public build artifacts found");
  return { files: assets.length, jsBytes, jsGzipBytes, cssBytes, cssGzipBytes };
}
