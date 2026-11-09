import { readFile, readdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { gzipSync } from "node:zlib";

export async function verifyOutput(directory, paths, origin) {
  const files = await readdir(directory, { recursive: true, withFileTypes: true });
  const assets = files
    .filter((file) => file.isFile())
    .map((file) => resolve(file.parentPath, file.name));
  const forbidden =
    /(?:@propfirm\/(?:api|engine|worker|database|providers|config)|\/api\/v1|\/realtime|(?:wss?|postgres(?:ql)?|redis):\/\/|DATABASE_URL|REDIS_URL|INTERNAL_SERVICE_AUTH_SECRET|BIQUOTE_BASE_URL|PLISIO_API_KEY|NOWPAYMENTS_[A-Z_]+|RESEND_API_KEY|(?:sk-ant-api|sk-proj)-[A-Za-z0-9_-]+|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/;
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
  const titles = new Set();
  const descriptions = new Set();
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
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    const description = html.match(/name="description" content="([^"]+)"/)?.[1];
    if (!title || !description || titles.has(title) || descriptions.has(description))
      throw new Error(`Missing or duplicate route text for ${path}`);
    titles.add(title);
    descriptions.add(description);
    for (const key of [
      "description",
      "robots",
      "twitter:card",
      "twitter:title",
      "twitter:description",
      "twitter:image",
      "twitter:image:alt",
    ])
      if ((html.match(new RegExp(`name="${key}"`, "g")) ?? []).length !== 1)
        throw new Error(`Duplicate or missing ${key} for ${path}`);
    for (const key of [
      "og:title",
      "og:description",
      "og:url",
      "og:image",
      "og:image:alt",
      "og:image:type",
      "og:image:width",
      "og:image:height",
    ])
      if ((html.match(new RegExp(`property="${key}"`, "g")) ?? []).length !== 1)
        throw new Error(`Duplicate or missing ${key} for ${path}`);
    if ((html.match(/rel="canonical"/g) ?? []).length !== 1)
      throw new Error(`Duplicate canonical for ${path}`);
    for (const key of ["og:image", "twitter:image"])
      if (
        !html.includes(`content="${origin}/images/og-prop-venturas.png"`) ||
        !html.includes(`${key}" content="${origin}/images/og-prop-venturas.png"`)
      )
        throw new Error(`Wrong sharing asset for ${path}`);
    const structuredData = [
      ...html.matchAll(
        /<script id="website-structured-data" type="application\/ld\+json">([^<]+)<\/script>/g,
      ),
    ];
    if (structuredData.length !== 1)
      throw new Error(`Duplicate or missing structured data for ${path}`);
    const website = JSON.parse(structuredData[0][1]);
    if (
      website["@context"] !== "https://schema.org" ||
      website["@type"] !== "WebSite" ||
      website.name !== "Prop Venturas" ||
      website.url !== origin ||
      Object.keys(website).length !== 4
    )
      throw new Error(`Unsupported structured data for ${path}`);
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
  if (/rel="canonical"|website-structured-data/.test(notFound))
    throw new Error("404 must not advertise a canonical page or WebSite structured data");
  for (const [file, width, height] of [
    ["images/og-prop-venturas.png", 1200, 630],
    ["apple-touch-icon.png", 180, 180],
  ]) {
    const png = await readFile(resolve(directory, file));
    if (
      png.length < 24 ||
      png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      png.readUInt32BE(16) !== width ||
      png.readUInt32BE(20) !== height
    )
      throw new Error(`Invalid image dimensions for ${file}`);
  }
  const icon = await readFile(resolve(directory, "favicon.ico"));
  if (
    icon.length < 54 ||
    icon.readUInt16LE(0) !== 0 ||
    icon.readUInt16LE(2) !== 1 ||
    icon.readUInt16LE(4) !== 3 ||
    [16, 32, 48].some(
      (size) =>
        ![0, 1, 2].some((index) => icon[6 + index * 16] === size && icon[7 + index * 16] === size),
    )
  )
    throw new Error("Favicon must contain 16, 32 and 48 pixel representations");
  if (
    assets.some((file) =>
      /(?:\.prerender|entry-server|\.map$|_worker\.js|(?:^|\/)functions\/)/.test(file),
    )
  )
    throw new Error("Non-public build artifacts found");
  return { files: assets.length, jsBytes, jsGzipBytes, cssBytes, cssGzipBytes };
}
