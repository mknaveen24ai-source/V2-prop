import { useCallback, useState } from "react";
import { Button } from "@propfirm/ui/components/button";
import { adminWeeklyTiers } from "../lib/insights-api";
import { DateValue, ResourcePanel } from "../components/ui";
import { useResource } from "../hooks/use-resource";

export function WeeklyTierAnalyticsRoute() {
  const resource = useResource(useCallback((signal: AbortSignal) => adminWeeklyTiers(signal), []));
  const [size, setSize] = useState("");
  const rows =
    resource.data?.items.filter((row) => !size || row.accountSize.split(".")[0] === size) ?? [];
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-foreground-secondary">Business analytics</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Weekly account tiers
          </h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            Purchases and outcomes for every current weekly account tier of both plans. Rates use
            completed pass or fail outcomes only.
          </p>
        </div>
        <Button variant="outline" onClick={resource.reload} disabled={resource.loading}>
          Refresh
        </Button>
      </div>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data && (
          <>
            <label className="block max-w-xs space-y-1 text-xs font-medium">
              Account size
              <select
                aria-label="Account size"
                value={size}
                onChange={(event) => setSize(event.target.value)}
                className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
              >
                <option value="">All account sizes</option>
                {["10000", "25000", "50000", "100000", "200000"].map((value) => (
                  <option key={value} value={value}>
                    {value} USD
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-muted-foreground sm:hidden">
              Scroll the table horizontally to see every metric.
            </p>
            <div
              className="overflow-x-auto rounded-lg border border-border bg-card"
              role="region"
              aria-label="Weekly tier analytics table"
              tabIndex={0}
            >
              <table className="w-full min-w-[960px] border-collapse text-left text-sm">
                <thead className="bg-background-secondary text-xs text-muted-foreground">
                  <tr>
                    {[
                      "Plan",
                      "Account size USD",
                      "Weekly price USD",
                      "Purchases",
                      "Revenue USD",
                      "Active",
                      "Pending",
                      "Passed",
                      "Failed",
                      "Expired",
                      "Pass rate",
                      "Funded",
                    ].map((heading) => (
                      <th key={heading} scope="col" className="px-3 py-3 font-medium">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <th scope="row" className="px-3 py-3 font-medium">
                        {row.stepType === "TWO_STEP" ? "Two-Step" : "One-Step"}
                      </th>
                      <td className="px-3 py-3 font-mono tabular-nums">{row.accountSize}</td>
                      <td className="px-3 py-3 font-mono tabular-nums">{row.weeklyPrice} / week</td>
                      {[
                        row.purchases,
                        row.revenue,
                        row.active,
                        row.pending,
                        row.passed,
                        row.failed,
                        row.expired,
                      ].map((value, index) => (
                        <td key={index} className="px-3 py-3 font-mono tabular-nums">
                          {value}
                        </td>
                      ))}
                      <td className="px-3 py-3 font-mono tabular-nums">
                        {row.passRate === null ? "—" : `${row.passRate}%`}
                      </td>
                      <td className="px-3 py-3 font-mono tabular-nums">{row.funded}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length === 0 && (
                <p className="p-6 text-sm text-muted-foreground">
                  No current weekly tiers match this filter.
                </p>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {resource.data.definitions["purchases"]}. {resource.data.definitions["passRate"]}. As
              of <DateValue value={resource.data.generatedAt} />.
            </p>
          </>
        )}
      </ResourcePanel>
    </>
  );
}
