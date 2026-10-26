/**
 * F-03 restricted jurisdictions (DECISIONS.md D-08, D-41).
 *
 * D-08: comprehensive sanctions and the FATF black list, plus the USA. D-41 fixed the starting list.
 * COUNSEL CONFIRMS THIS LIST (see LEGAL_REVIEW.md); it is the single place to change it.
 *
 * Occupied Ukrainian regions (Crimea, Donetsk, Luhansk and others) cannot be blocked by country code
 * because they share UA with the rest of Ukraine, so UA is only flagged: the Admin KYC review shows a
 * warning and the reviewer checks the region from the KYC documents (D-41).
 */
export const RESTRICTED_COUNTRY_CODES: readonly string[] = Object.freeze([
  "US",
  "CU",
  "IR",
  "KP",
  "SY",
  "MM",
  "RU",
  "BY",
]);

/** Countries that are not blocked but need the reviewer to check the region (D-41). */
export const REGION_REVIEW_COUNTRY_CODES: readonly string[] = Object.freeze(["UA"]);

/** The places a country can come from. Each is checked independently (D-08). */
export type CountrySource = "DECLARED" | "PROFILE" | "KYC" | "IP";

export type CountryEvidence = Readonly<Partial<Record<CountrySource, string | null | undefined>>>;

export function normalizeCountryCode(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

export function isRestrictedCountry(value: string | null | undefined): boolean {
  const code = normalizeCountryCode(value);
  return code !== null && RESTRICTED_COUNTRY_CODES.includes(code);
}

export function requiresRegionReview(value: string | null | undefined): boolean {
  const code = normalizeCountryCode(value);
  return code !== null && REGION_REVIEW_COUNTRY_CODES.includes(code);
}

/** The sources whose country is restricted (empty = allowed). Codes are never returned. */
export function restrictedCountrySources(evidence: CountryEvidence): readonly CountrySource[] {
  return (Object.keys(evidence) as CountrySource[]).filter((source) =>
    isRestrictedCountry(evidence[source]),
  );
}
