import { useCallback, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type {
  AdminAffiliateCode,
  AdminAffiliateDirectoryEntry,
} from "@propfirm/contracts/admin-operations";
import { Input } from "@propfirm/ui/components/input";
import { AffiliateWithdrawalsPanel } from "../components/affiliate-withdrawals-panel";
import { DiscountPanel } from "../components/affiliate-discount-panel";
import { CategoryPolicyPanel } from "../components/affiliate-policy-panel";
import { LoadingBlock, TabStrip, type TabDefinition } from "../components/affiliate-ui";
import { FailureNotice } from "../components/phase-history-ui";
import { Notice } from "../components/ui";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { affiliateCodes, affiliateDirectory } from "../lib/affiliate-api";
import { formatPercent, formatUsd } from "../lib/affiliate-format";

export const AFFILIATE_TABS = [
  { id: "overview", label: "Overview" },
  { id: "directory", label: "Directory" },
  { id: "codes", label: "Codes" },
  { id: "discounts", label: "Discounts (D10)" },
  { id: "policy", label: "Category policy (D18)" },
  { id: "withdrawals", label: "Withdrawals" },
] as const satisfies readonly TabDefinition<string>[];
export type AffiliateTab = (typeof AFFILIATE_TABS)[number]["id"];

const PAGE_LIMIT = 200;

function isTab(value: string | null): value is AffiliateTab {
  return AFFILIATE_TABS.some((tab) => tab.id === value);
}

function matches(text: string[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle === "" || text.some((part) => part.toLowerCase().includes(needle));
}

function Overview() {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => affiliateDirectory(PAGE_LIMIT, signal), []),
  );
  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || resource.data === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  const entries = resource.data;
  const active = entries.filter((entry) => entry.status === "ACTIVE").length;
  const codes = entries.reduce((total, entry) => total + entry.codeCount, 0);
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">Affiliates</dt>
          <dd className="text-lg font-semibold">{entries.length}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Active affiliates</dt>
          <dd className="text-lg font-semibold">{active}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Inactive affiliates</dt>
          <dd className="text-lg font-semibold">{entries.length - active}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Codes</dt>
          <dd className="text-lg font-semibold">{codes}</dd>
        </div>
      </dl>
      {entries.length >= PAGE_LIMIT && (
        <Notice title="Partial directory">
          The first {PAGE_LIMIT} affiliates are shown. Counts cover only this page.
        </Notice>
      )}
      <div className="space-y-2 text-sm">
        <h3 className="text-base font-semibold">Commission rules</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Ordinary renewal rates follow the permanent lifetime tier and never reset monthly.
          </li>
          <li>
            First purchase (40%) and Funded reactivation (10%) are protected and cannot be changed
            here.
          </li>
          <li>
            An ordinary override (0 to 100) applies to newly issued invoices only; issued invoices
            keep the rates snapshotted at issuance.
          </li>
          <li>The ledger is immutable and measured on the net amount collected after discounts.</li>
          <li>Withdrawals need at least $100.00 available and are not sent from this console.</li>
        </ul>
      </div>
    </div>
  );
}

function Directory({ query }: { query: string }) {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => affiliateDirectory(PAGE_LIMIT, signal), []),
  );
  const rows = useMemo<AdminAffiliateDirectoryEntry[]>(
    () =>
      (resource.data ?? []).filter((entry) => matches([entry.affiliateId, entry.userId], query)),
    [resource.data, query],
  );
  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || resource.data === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">No affiliate matches this search.</p>;
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Affiliate</th>
            <th scope="col">Status</th>
            <th scope="col">Tier</th>
            <th scope="col">Lifetime renewals</th>
            <th scope="col">Recognized</th>
            <th scope="col">Available</th>
            <th scope="col">Reserved</th>
            <th scope="col">Paid</th>
            <th scope="col">Codes</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((entry) => (
            <tr key={entry.affiliateId}>
              <th scope="row" className="admin-break">
                <Link className="underline" to={`/affiliates/${entry.affiliateId}`}>
                  {entry.affiliateId}
                </Link>
              </th>
              <td>{entry.status}</td>
              <td>
                {entry.achievedTier} ({formatPercent(entry.tierRate)})
                {entry.nextThreshold === null ? ", top tier" : `, next at ${entry.nextThreshold}`}
              </td>
              <td>{entry.lifetimeRenewals}</td>
              <td>{formatUsd(entry.commissionRecognized)}</td>
              <td>{formatUsd(entry.available)}</td>
              <td>{formatUsd(entry.withdrawalReserved)}</td>
              <td>{formatUsd(entry.withdrawalPaid)}</td>
              <td>{entry.codeCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Codes({ query }: { query: string }) {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => affiliateCodes(PAGE_LIMIT, signal), []),
  );
  const rows = useMemo<AdminAffiliateCode[]>(
    () =>
      (resource.data ?? []).filter((code) =>
        matches([code.code, code.affiliateId, code.id], query),
      ),
    [resource.data, query],
  );
  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || resource.data === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">No code matches this search.</p>;
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Code</th>
            <th scope="col">Status</th>
            <th scope="col">Affiliate</th>
            <th scope="col">Settings</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((code) => (
            <tr key={code.id}>
              <th scope="row" className="admin-break">
                {code.code}
              </th>
              <td>{code.status}</td>
              <td className="admin-break">
                <Link className="underline" to={`/affiliates/${code.affiliateId}`}>
                  {code.affiliateId}
                </Link>
              </td>
              <td>
                <Link className="underline" to={`/affiliates/codes/${code.id}`}>
                  Settings for {code.code}
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AffiliateManagementRoute() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab: AffiliateTab = isTab(requested) ? requested : "overview";
  const query = params.get("q") ?? "";
  const update = (next: URLSearchParams) => setParams(next);
  return (
    <section className="space-y-4" aria-labelledby="affiliate-heading">
      <div>
        <h1 id="affiliate-heading" className="text-2xl font-semibold">
          Affiliate management
        </h1>
        <p className="text-sm text-muted-foreground">
          Tiers, codes, commission settings, discounts, the immutable ledger and the withdrawal
          queue. The server enforces every permission.
        </p>
      </div>
      <TabStrip
        label="Affiliate sections"
        tabs={AFFILIATE_TABS}
        active={tab}
        panelId="affiliate-panel"
        onSelect={(id) => {
          const next = new URLSearchParams(params);
          next.set("tab", id);
          update(next);
        }}
      />
      {(tab === "directory" || tab === "codes") && (
        <div className="max-w-md space-y-1">
          <label htmlFor="affiliate-search" className="block text-sm font-medium">
            Search {tab === "codes" ? "codes or affiliates" : "affiliate or user ID"}
          </label>
          <Input
            id="affiliate-search"
            value={query}
            onChange={(event) => {
              const next = new URLSearchParams(params);
              if (event.target.value === "") next.delete("q");
              else next.set("q", event.target.value);
              update(next);
            }}
          />
        </div>
      )}
      <div role="tabpanel" id="affiliate-panel" aria-labelledby={`affiliate-panel-tab-${tab}`}>
        {tab === "overview" && <Overview />}
        {tab === "directory" && <Directory query={query} />}
        {tab === "codes" && <Codes query={query} />}
        {tab === "discounts" && <DiscountPanel codeId={null} title="Global affiliate discount" />}
        {tab === "policy" && <CategoryPolicyPanel />}
        {tab === "withdrawals" && <AffiliateWithdrawalsPanel />}
      </div>
    </section>
  );
}
