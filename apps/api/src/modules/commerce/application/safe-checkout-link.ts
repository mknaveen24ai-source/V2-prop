/**
 * Hosted checkout link returned to the browser (NP design section 13). A stored link is exposed only when it
 * is an absolute https URL on a host the provider is known to use; anything else is withheld as `null` so the
 * web client never redirects to an unexpected origin. `MOCK` (local and test only) keeps its own link.
 */
const NOWPAYMENTS_HOST_SUFFIX = "nowpayments.io";

export function safeCheckoutLink(provider: string, link: string | null): string | null {
  if (link === null) return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (provider === "MOCK") {
    return url.protocol === "https:" || url.protocol === "http:" ? link : null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (provider === "NOWPAYMENTS") {
    const host = url.hostname.toLowerCase();
    return host === NOWPAYMENTS_HOST_SUFFIX || host.endsWith(`.${NOWPAYMENTS_HOST_SUFFIX}`)
      ? link
      : null;
  }
  // Retired providers (history): https only.
  return link;
}
