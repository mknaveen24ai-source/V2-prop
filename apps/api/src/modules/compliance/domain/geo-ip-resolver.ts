/**
 * F-03 IP country source (DECISIONS.md D-43): there is no IP-to-country source yet, so the gates call
 * this interface and the wired implementation answers "unknown". When a source is chosen (for example
 * the Cloudflare CF-IPCountry header or a GeoIP database) it is a new implementation of
 * `GeoIpResolver`; no gate changes. A gate uses the IP country only when the resolver returns one.
 */
export interface GeoIpResolver {
  /** Upper-case ISO 3166-1 alpha-2 country of the client address, or null when unknown. */
  countryOf(ip: string | undefined): Promise<string | null>;
}

export const GEO_IP_RESOLVER = Symbol("GEO_IP_RESOLVER");

export class NoneGeoIpResolver implements GeoIpResolver {
  countryOf(): Promise<string | null> {
    return Promise.resolve(null);
  }
}
