import { jurisdictionRestricted } from "./compliance-errors.js";
import { isRestrictedCountry, type CountrySource } from "./restricted-jurisdictions.js";

export type CountryClaim = readonly [source: CountrySource, code: string | null | undefined];

/**
 * F-03 (D-08): every available country source is checked on its own, so a clean declared country
 * never hides a restricted KYC or IP country. Throws `JURISDICTION_RESTRICTED` with a generic message.
 */
export function assertCountriesAllowed(claims: readonly CountryClaim[]): void {
  const restricted = claims
    .filter(([, code]) => isRestrictedCountry(code))
    .map(([source]) => source);
  if (restricted.length > 0) throw jurisdictionRestricted(restricted);
}
