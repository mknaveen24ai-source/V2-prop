import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GeoIpResolver } from "../domain/index.js";
import { createComplianceGates } from "./payout-compliance-check.js";
import { seedKycEvidence } from "./kyc-evidence-fixture.js";

const USER_ID = "58000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-10-01T10:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

/** F-03 gates at signup and checkout (D-08): every available country source is checked on its own. */
describe("signup and checkout compliance gates", () => {
  let database: IsolatedTestDatabase;
  const config = loadApiConfig();
  const geoIp: GeoIpResolver = {
    countryOf: (ip) =>
      Promise.resolve(ip === "203.0.113.9" ? "KP" : ip === "198.51.100.7" ? "GB" : null),
  };
  const gates = createComplianceGates(config, { geoIp });

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  beforeEach(async () => {
    await resetDatabaseTables(database);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,580001,'gates@example.test','gates@example.test','ACTIVE',$2,$2)`,
      [USER_ID, NOW],
    );
  });

  const setProfile = (countryCode: string) =>
    database.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Gate','Trader',$2,false,$3,$3,$3,$3,$3)
       ON CONFLICT (user_id) DO UPDATE SET country_code=EXCLUDED.country_code`,
      [USER_ID, countryCode, NOW],
    );

  async function kycSubmission(countryCode: string, submittedAt: Date, caseStatus = "SUBMITTED") {
    const kycCaseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases (id,user_id,trigger_type,status,created_at,version)
       VALUES ($1,$2,'COMPETITION',$3,$4,0)`,
      [kycCaseId, USER_ID, caseStatus, NOW],
    );
    await seedKycEvidence(database.client, { kycCaseId, countryCode, submittedAt });
  }

  const checkout = (ip?: string) =>
    gates.assertCheckoutAllowed(database.client, { userId: USER_ID, ip });
  const signup = (declaredCountry: string, ip?: string) =>
    gates.assertRegistrationAllowed({ declaredCountry, ip });

  describe("signup", () => {
    it.each(["US", "CU", "IR", "KP", "SY", "MM", "RU", "BY", "ru", " us "])(
      "refuses the declared country %j",
      async (country) => {
        await expect(signup(country)).rejects.toMatchObject({ code: "JURISDICTION_RESTRICTED" });
      },
    );

    it.each(["GB", "IN", "CH", "UA", "gb"])("allows the declared country %s", async (country) => {
      await expect(signup(country)).resolves.toBeUndefined();
    });

    it("refuses a restricted IP country even when the declared country is clean, and ignores an unknown IP", async () => {
      await expect(signup("GB", "203.0.113.9")).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
      });
      await expect(signup("GB", "198.51.100.7")).resolves.toBeUndefined();
      await expect(signup("GB", "192.0.2.1")).resolves.toBeUndefined();
      await expect(signup("GB", undefined)).resolves.toBeUndefined();
    });

    it("never names the country or the source in the message", async () => {
      const error = await signup("KP", "203.0.113.9").catch((caught: unknown) => caught);
      expect(error).toMatchObject({ message: "This service is not available for your location." });
      expect(JSON.stringify({ message: (error as Error).message })).not.toMatch(/KP|IP|DECLARED/);
    });
  });

  describe("checkout and payment", () => {
    it("allows a trader with an allowed profile, no KYC yet and no IP answer", async () => {
      await setProfile("GB");
      await expect(checkout()).resolves.toBeUndefined();
      await expect(checkout("198.51.100.7")).resolves.toBeUndefined();
    });

    it.each(["US", "IR", "RU"])("refuses a restricted profile country (%s)", async (country) => {
      await setProfile(country);
      await expect(checkout()).rejects.toMatchObject({ code: "JURISDICTION_RESTRICTED" });
    });

    it("refuses when the latest KYC submission is restricted although the profile is clean", async () => {
      await setProfile("GB");
      await kycSubmission("RU", NOW);
      await expect(checkout()).rejects.toMatchObject({ code: "JURISDICTION_RESTRICTED" });
    });

    it("judges the user's latest KYC submission, so a corrected country unblocks", async () => {
      await setProfile("GB");
      await kycSubmission("RU", new Date(NOW.getTime() - 86_400_000), "RESUBMISSION_REQUIRED");
      await kycSubmission("CH", NOW);
      await expect(checkout()).resolves.toBeUndefined();
    });

    it("refuses a restricted IP country with a clean profile and KYC", async () => {
      await setProfile("GB");
      await kycSubmission("CH", NOW);
      await expect(checkout("203.0.113.9")).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
      });
    });

    it("does not require KYC (KYC stays before funding and payout, D-08)", async () => {
      await setProfile("IN");
      await expect(checkout()).resolves.toBeUndefined();
    });
  });
});
