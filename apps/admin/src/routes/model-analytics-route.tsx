import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { adminModels } from "../lib/insights-api";
import { DateValue, ResourcePanel } from "../components/ui";
import { useResource } from "../hooks/use-resource";

export function ModelAnalyticsRoute() {
  const resource = useResource(useCallback((signal: AbortSignal) => adminModels(signal), []));
  const [model, setModel] = useState("");
  const [step, setStep] = useState("");
  const [size, setSize] = useState("");
  const [status, setStatus] = useState("");
  const models = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of resource.data?.items ?? []) seen.set(row.id, row.modelName);
    return [...seen];
  }, [resource.data]);
  const rows =
    resource.data?.items.filter(
      (row) =>
        (!model || row.id === model) &&
        (!step || row.stepType === step) &&
        (!size || row.accountSize === size) &&
        (!status || row.status === status),
    ) ?? [];
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-foreground-secondary">Business analytics</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Challenge models
          </h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            Purchases and outcomes by the current Pipzora model and account size. Rates use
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
            <div className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 xl:grid-cols-4">
              <label className="space-y-1 text-xs font-medium">
                Model
                <select
                  aria-label="Model"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
                >
                  <option value="">All models</option>
                  {models.map(([id, name]) => (
                    <option value={id} key={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium">
                Step type
                <select
                  aria-label="Step type"
                  value={step}
                  onChange={(event) => setStep(event.target.value)}
                  className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
                >
                  <option value="">All steps</option>
                  <option value="ONE_STEP">One step</option>
                  <option value="TWO_STEP">Two step</option>
                  <option value="THREE_STEP">Three step</option>
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium">
                Account size
                <select
                  aria-label="Account size"
                  value={size}
                  onChange={(event) => setSize(event.target.value)}
                  className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
                >
                  <option value="">Both sizes</option>
                  <option value="5000">5K</option>
                  <option value="10000">10K</option>
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium">
                Model status
                <select
                  aria-label="Model status"
                  value={status}
                  onChange={(event) => setStatus(event.target.value)}
                  className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
                >
                  <option value="">All statuses</option>
                  <option value="ACTIVE">Active</option>
                  <option value="INACTIVE">Inactive</option>
                  <option value="RETIRED">Retired</option>
                </select>
              </label>
            </div>
            <p className="text-xs text-muted-foreground sm:hidden">
              Scroll the table horizontally to see every metric.
            </p>
            <div
              className="overflow-x-auto rounded-lg border border-border bg-card"
              role="region"
              aria-label="Model analytics table"
              tabIndex={0}
            >
              <table className="w-full min-w-[960px] border-collapse text-left text-sm">
                <thead className="bg-background-secondary text-xs text-muted-foreground">
                  <tr>
                    {[
                      "Model",
                      "Size",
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
                    <tr key={`${row.id}-${row.accountSize}`}>
                      <th scope="row" className="px-3 py-3 font-medium">
                        <Link to="/products" className="underline-offset-4 hover:underline">
                          {row.modelName}
                        </Link>
                        <span className="block text-xs font-normal text-muted-foreground">
                          {row.modelCode} · {row.stepType.replaceAll("_", " ")}
                        </span>
                      </th>
                      <td className="px-3 py-3 font-mono">
                        {row.accountSize === "5000" ? "5K" : "10K"}
                      </td>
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
                <p className="p-6 text-sm text-muted-foreground">No models match these filters.</p>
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
