import { useCallback, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { DiscountPanel } from "../components/affiliate-discount-panel";
import { LabeledInput, LoadingBlock } from "../components/affiliate-ui";
import { GuardedActionDialog } from "../components/guarded-action-dialog";
import { FailureNotice } from "../components/phase-history-ui";
import { FactGrid, Notice } from "../components/ui";
import { useCommandKey } from "../hooks/use-command-key";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import {
  commissionSettings,
  reauthenticateAffiliate,
  setCommissionOverride,
} from "../lib/affiliate-api";
import { formatInstant, formatPercent, isRatePercentText } from "../lib/affiliate-format";
import { FAILURE_LABEL, failureKind, isRetryableFailure } from "../lib/phase-history-api";

/**
 * One affiliate code: effective rate, ordinary override (0 to 100, newly issued invoices only),
 * read-only protected rates and the per-code D10 discount versions.
 */
export function AffiliateCodeRoute() {
  const { codeId = "" } = useParams();
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => commissionSettings(codeId, signal), [codeId]),
  );
  const [rate, setRate] = useState("");
  const [pending, setPending] = useState<{ ratePct: string | null } | null>(null);
  const [notice, setNotice] = useState<{
    tone: "success" | "destructive";
    title: string;
    text: string;
  } | null>(null);
  const keys = useCommandKey();
  const returnFocus = useRef<HTMLElement | null>(null);
  const settings = resource.data;

  async function confirm(input: { reason: string; password: string; totpCode: string }) {
    if (pending === null || settings === null) return false;
    const fingerprint = `${codeId}|${settings.currentVersion}|${pending.ratePct ?? "disable"}|${input.reason}`;
    const proof = await reauthenticateAffiliate(
      "AFFILIATE_COMMISSION_CHANGE",
      input.password,
      input.totpCode,
    );
    try {
      await setCommissionOverride(
        codeId,
        {
          ratePct: pending.ratePct,
          reason: input.reason,
          expectedVersion: settings.currentVersion,
        },
        proof,
        keys.keyFor(fingerprint),
      );
      keys.reset();
      setNotice({
        tone: "success",
        title: pending.ratePct === null ? "Override disabled" : "Override saved",
        text: "The change applies to newly issued invoices only. Issued invoices keep their snapshotted rates.",
      });
      setRate("");
      resource.refresh();
      return true;
    } catch (error) {
      if (!isRetryableFailure(error)) {
        keys.reset();
        const kind = failureKind(error);
        setNotice({
          tone: "destructive",
          title: FAILURE_LABEL[kind],
          text:
            kind === "STALE" || kind === "CONFLICT"
              ? "The override changed since you loaded it, so nothing was applied. The settings were refreshed."
              : "The override was not applied.",
        });
        resource.refresh();
      }
      throw error;
    }
  }

  const valid = isRatePercentText(rate);
  return (
    <section className="space-y-4" aria-labelledby="affiliate-code-heading">
      <p className="text-sm">
        <Link className="underline" to="/affiliates?tab=codes">
          Back to affiliate codes
        </Link>
      </p>
      <h1 id="affiliate-code-heading" className="text-2xl font-semibold">
        {settings === null ? "Code settings" : `Code ${settings.code.code}`}
      </h1>
      {resource.loading ? (
        <LoadingBlock />
      ) : resource.error !== null || settings === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : (
        <>
          {notice && (
            <Notice title={notice.title} variant={notice.tone}>
              {notice.text}
            </Notice>
          )}
          <FactGrid
            facts={[
              { label: "Status", value: settings.code.status },
              {
                label: "Affiliate",
                value: (
                  <Link className="underline" to={`/affiliates/${settings.code.affiliateId}`}>
                    {settings.code.affiliateId}
                  </Link>
                ),
              },
              {
                label: "Lifetime tier rate",
                value: `Tier ${settings.achievedTier}: ${formatPercent(settings.tierRate)}`,
              },
              {
                label: "Effective ordinary rate",
                value: `${formatPercent(settings.effectiveRate)} (${settings.source === "OVERRIDE" ? "override" : "tier"})`,
              },
              {
                label: "First purchase (protected)",
                value: formatPercent(settings.protectedRates.firstPurchase),
              },
              {
                label: "Funded reactivation (protected)",
                value: formatPercent(settings.protectedRates.reactivation),
              },
            ]}
          />
          <p className="text-xs text-muted-foreground">
            The first-purchase and reactivation rates are read-only and cannot be overridden.
          </p>

          <div className="space-y-3 rounded-md border border-border p-3">
            <h2 className="text-base font-semibold">Ordinary renewal override</h2>
            <p className="text-sm text-muted-foreground">
              Any rate from 0 to 100 inclusive. It applies to newly issued invoices only. Current
              override version: {settings.currentVersion}.
            </p>
            <div className="max-w-xs">
              <LabeledInput
                label="Override rate (percent, 0 to 100)"
                value={rate}
                onChange={setRate}
                inputMode="decimal"
              />
              {rate !== "" && !valid && (
                <p role="alert" className="mt-1 text-xs text-danger">
                  Enter a percentage from 0 to 100 with at most eight decimals.
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={!valid}
                onClick={(event) => {
                  returnFocus.current = event.currentTarget;
                  setPending({ ratePct: rate.trim() });
                }}
              >
                Set override
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={settings.override === null || !settings.override.active}
                onClick={(event) => {
                  returnFocus.current = event.currentTarget;
                  setPending({ ratePct: null });
                }}
              >
                Disable override (restore tier rate)
              </Button>
            </div>
            <h3 className="text-sm font-semibold">Override history</h3>
            {settings.history.length === 0 ? (
              <p className="text-sm text-muted-foreground">This code has never had an override.</p>
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th scope="col">Version</th>
                      <th scope="col">Rate</th>
                      <th scope="col">State</th>
                      <th scope="col">Effective from</th>
                      <th scope="col">Source</th>
                      <th scope="col">Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {settings.history.map((version) => (
                      <tr key={version.id}>
                        <td>{version.versionNumber}</td>
                        <td>
                          {version.ratePct === null ? "Disabled" : formatPercent(version.ratePct)}
                        </td>
                        <td>
                          {version.active
                            ? "Active"
                            : `Superseded ${formatInstant(version.supersededAt)}`}
                        </td>
                        <td>{formatInstant(version.effectiveFrom)}</td>
                        <td>{version.source}</td>
                        <td className="admin-break">{version.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <DiscountPanel codeId={codeId} title={`Discount for code ${settings.code.code}`} />
        </>
      )}
      <GuardedActionDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        returnFocusRef={returnFocus}
        title={
          pending?.ratePct === null ? "Disable the ordinary override" : "Set the ordinary override"
        }
        description={
          pending?.ratePct === null
            ? "The tier rate applies again to newly issued invoices. Requires a reason and fresh reauthentication."
            : `Newly issued invoices will use ${pending?.ratePct ?? ""}%. Issued invoices keep their rates. Requires a reason and fresh reauthentication.`
        }
        actionLabel={pending?.ratePct === null ? "Disable override" : "Save override"}
        onConfirm={confirm}
      />
    </section>
  );
}
