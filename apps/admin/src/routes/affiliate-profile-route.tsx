import { useCallback } from "react";
import { Link, useParams } from "react-router-dom";
import { AffiliateLedgerPanel } from "../components/affiliate-ledger-panel";
import { LoadingBlock } from "../components/affiliate-ui";
import { FailureNotice } from "../components/phase-history-ui";
import { FactGrid } from "../components/ui";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { affiliateProfile } from "../lib/affiliate-api";
import { formatPercent, formatUsd } from "../lib/affiliate-format";

export function AffiliateProfileRoute() {
  const { affiliateId = "" } = useParams();
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => affiliateProfile(affiliateId, signal), [affiliateId]),
  );
  const profile = resource.data;
  return (
    <section className="space-y-4" aria-labelledby="affiliate-profile-heading">
      <p className="text-sm">
        <Link className="underline" to="/affiliates?tab=directory">
          Back to the affiliate directory
        </Link>
      </p>
      <h1 id="affiliate-profile-heading" className="text-2xl font-semibold">
        Affiliate profile
      </h1>
      {resource.loading ? (
        <LoadingBlock />
      ) : resource.error !== null || profile === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : (
        <>
          <FactGrid
            facts={[
              { label: "Affiliate", value: profile.affiliate.affiliateId },
              { label: "User", value: profile.affiliate.userId },
              { label: "Status", value: profile.affiliate.status },
              {
                label: "Lifetime tier",
                value: `${profile.affiliate.achievedTier} (${formatPercent(profile.affiliate.tierRate)})`,
              },
              { label: "Lifetime renewals", value: profile.affiliate.lifetimeRenewals },
              {
                label: "Next tier at",
                value: profile.affiliate.nextThreshold ?? "Top tier reached",
              },
              { label: "Recognized", value: formatUsd(profile.affiliate.commissionRecognized) },
              { label: "Available", value: formatUsd(profile.affiliate.available) },
              { label: "Reserved", value: formatUsd(profile.affiliate.withdrawalReserved) },
              { label: "Paid", value: formatUsd(profile.affiliate.withdrawalPaid) },
            ]}
          />
          <div className="space-y-2">
            <h2 className="text-base font-semibold">Codes</h2>
            {profile.codes.length === 0 ? (
              <p className="text-sm text-muted-foreground">This affiliate has no codes.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {profile.codes.map((code) => (
                  <li key={code.id}>
                    <Link className="underline" to={`/affiliates/codes/${code.id}`}>
                      Settings for {code.code}
                    </Link>{" "}
                    ({code.status})
                  </li>
                ))}
              </ul>
            )}
          </div>
          <AffiliateLedgerPanel affiliateId={profile.affiliate.affiliateId} />
        </>
      )}
    </section>
  );
}
