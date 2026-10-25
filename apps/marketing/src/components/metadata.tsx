import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import {
  pageForPath,
  SITE_ORIGIN,
  SOCIAL_IMAGE,
  SOCIAL_IMAGE_ALT,
  WEBSITE_JSON_LD,
} from "../data/site";

function routeMetadata(path: string) {
  const page = pageForPath(path);
  const title = page?.title ?? "Page not found — Prop Venturas";
  const description =
    page?.description ??
    "This page could not be found. Explore the Prop Venturas pre-launch website.";
  const url = `${SITE_ORIGIN}${page?.path ?? path}`;
  const entries = [
    ["name", "description", description],
    ["name", "robots", page ? "index, follow" : "noindex, follow"],
    ["property", "og:type", "website"],
    ["property", "og:site_name", "Prop Venturas"],
    ["property", "og:title", title],
    ["property", "og:description", description],
    ["property", "og:url", url],
    ["property", "og:image", SOCIAL_IMAGE],
    ["property", "og:image:alt", SOCIAL_IMAGE_ALT],
    ["property", "og:image:type", "image/png"],
    ["property", "og:image:width", "1200"],
    ["property", "og:image:height", "630"],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", title],
    ["name", "twitter:description", description],
    ["name", "twitter:image", SOCIAL_IMAGE],
    ["name", "twitter:image:alt", SOCIAL_IMAGE_ALT],
  ] as const;
  return { title, canonicalUrl: page ? url : null, entries };
}

export function RouteHead({ path }: { readonly path: string }) {
  const { title, canonicalUrl, entries } = routeMetadata(path);
  return (
    <>
      <title>{title}</title>
      {canonicalUrl ? <link rel="canonical" href={canonicalUrl} /> : null}
      {entries.map(([attribute, key, content]) => (
        <meta key={key} {...{ [attribute]: key }} content={content} />
      ))}
      {canonicalUrl ? (
        <script
          id="website-structured-data"
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: WEBSITE_JSON_LD }}
        />
      ) : null}
    </>
  );
}

// Update the prerendered head in place; do not leave stale metadata after SPA navigation.
export function Metadata() {
  const { pathname } = useLocation();
  useEffect(() => {
    const { title, canonicalUrl, entries } = routeMetadata(pathname);
    document.title = title;
    for (const [attribute, key, content] of entries) {
      let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
      if (!element) {
        element = document.createElement("meta");
        element.setAttribute(attribute, key);
        document.head.append(element);
      }
      element.content = content;
    }
    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    let structuredData = document.head.querySelector<HTMLScriptElement>("#website-structured-data");
    if (canonicalUrl) {
      if (!canonical) {
        canonical = document.createElement("link");
        canonical.rel = "canonical";
        document.head.append(canonical);
      }
      canonical.href = canonicalUrl;
      if (!structuredData) {
        structuredData = document.createElement("script");
        structuredData.id = "website-structured-data";
        structuredData.type = "application/ld+json";
        structuredData.textContent = WEBSITE_JSON_LD;
        document.head.append(structuredData);
      }
    } else {
      canonical?.remove();
      structuredData?.remove();
    }
  }, [pathname]);
  return null;
}

export function RouteFocus() {
  const { pathname, hash } = useLocation();
  const firstLoad = useRef(true);
  useEffect(() => {
    // Keep native tab order on initial load so the skip link is the first stop.
    // Move focus to content after an actual client-side route transition.
    if (firstLoad.current) {
      firstLoad.current = false;
      if (!hash) return;
    }
    if (hash) {
      const target = document.getElementById(hash.slice(1));
      target?.focus({ preventScroll: true });
      target?.scrollIntoView();
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
      document.getElementById("main-content")?.focus({ preventScroll: true });
    }
  }, [pathname, hash]);
  return null;
}
