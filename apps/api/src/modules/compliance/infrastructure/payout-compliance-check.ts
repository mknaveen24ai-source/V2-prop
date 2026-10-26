import type { ApiConfig } from "@propfirm/config/server";
import {
  ComplianceGates,
  type PayoutComplianceCheck,
  type PayoutComplianceInput,
  type PayoutRequestComplianceCheck,
  type PayoutRequestComplianceInput,
} from "./compliance-gates.js";
import type { GeoIpResolver } from "../domain/geo-ip-resolver.js";
import { createSanctionsScreener, type SanctionsScreener } from "./sanctions-screener.js";

export type {
  PayoutComplianceCheck,
  PayoutComplianceInput,
  PayoutRequestComplianceCheck,
  PayoutRequestComplianceInput,
};

export interface PayoutComplianceOptions {
  readonly screener?: SanctionsScreener;
  readonly geoIp?: GeoIpResolver;
  readonly now?: () => Date;
}

type ComplianceConfig = Pick<ApiConfig, "appEnv" | "compliance" | "dataProtection">;

/** The F-03 gates for a deployment: KYC keyring, screening adapter and (optional) IP-country source. */
export function createComplianceGates(
  config: ComplianceConfig,
  options: PayoutComplianceOptions = {},
): ComplianceGates {
  return new ComplianceGates({
    kycKeyring: config.dataProtection.kyc.keyring,
    screener: options.screener ?? createSanctionsScreener(config),
    ...(options.geoIp === undefined ? {} : { geoIp: options.geoIp }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

/** Payout-time compliance used by the release gate and the payout request paths. */
export function createPayoutComplianceCheck(
  config: ComplianceConfig,
  options: PayoutComplianceOptions = {},
): PayoutComplianceCheck & PayoutRequestComplianceCheck {
  return createComplianceGates(config, options);
}
