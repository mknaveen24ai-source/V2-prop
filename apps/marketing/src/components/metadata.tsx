import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { pageForPath, SITE_ORIGIN } from "../data/site";

function routeMetadata(path: string) {
  const page = pageForPath(path);
  const title = page?.title ?? "Page not found — PIPZORA";
  const description =
    page?.description ?? "This page could not be found. Explore the PIPZORA pre-launch website.";
  const url = `${SITE_ORIGIN}${page?.path ?? path}`;
  const entries = [
    ["name", "description", description],
    ["name", "robots", page ? "index, follow" : "noindex, follow"],
    ["property", "og:type", "website"],
    ["property", "og:site_name", "PIPZORA"],
    ["property", "og:title", title],
    ["property", "og:description", description],
    ["property", "og:url", url],
    ["property", "og:image", `${SITE_ORIGIN}/images/hero-1280.webp`],
    ["property", "og:image:alt", "Concrete architecture overlooking an alpine mountain range"],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", title],
    ["name", "twitter:description", description],
    ["name", "twitter:image", `${SITE_ORIGIN}/images/hero-1280.webp`],
  ] as const;
  return { title, url, entries };
}

export function RouteHead({ path }: { readonly path: string }) {
  const { title, url, entries } = routeMetadata(path);
  return (
    <>
      <title>{title}</title>
      <link rel="canonical" href={url} />
      {entries.map(([attribute, key, content]) => (
        <meta key={key} {...{ [attribute]: key }} content={content} />
      ))}
    </>
  );
}

// Update the prerendered head in place; do not leave stale metadata after SPA navigation.
export function Metadata() {
  const { pathname } = useLocation();
  useEffect(() => {
    const { title, url, entries } = routeMetadata(pathname);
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
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.rel = "canonical";
      document.head.append(canonical);
    }
    canonical.href = url;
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
      document.getElementById(hash.slice(1))?.scrollIntoView();
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
      document.getElementById("main-content")?.focus({ preventScroll: true });
    }
  }, [pathname, hash]);
  return null;
}
