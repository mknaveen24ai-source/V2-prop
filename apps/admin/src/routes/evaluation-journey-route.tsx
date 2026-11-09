import { useCallback } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { FailureNotice } from "../components/phase-history-ui";
import { DateValue, FactGrid, Status } from "../components/ui";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { getEvaluationJourney } from "../lib/phase-history-api";
import { Skeleton } from "@propfirm/ui/components/skeleton";

/**
 * Evaluation journey (design 4.2/7): one validated trader -> challenge tuple. Every attempt of every
 * started phase is listed, historical ones included; a phase that has not started is named as not
 * started and never given an account, balance or P&L.
 */
export function EvaluationJourneyRoute() {
  const { traderId = "", challengeId = "" } = useParams();
  const resource = useDetailedResource(
    useCallback(
      (signal: AbortSignal) => getEvaluationJourney(traderId, challengeId, signal),
      [traderId, challengeId],
    ),
  );
  const journey = resource.data;
  return (
    <>
      <div className="space-y-3">
        <Link
          to={`/traders/${traderId}`}
          className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
        >
          ← Trader record
        </Link>
        <p className="text-sm font-medium text-foreground-secondary">Evaluation journey</p>
        <h1 className="admin-break text-2xl font-semibold tracking-tight sm:text-3xl">
          {journey
            ? `${journey.plan.replace("_", "-")} · ${journey.accountSize} USD`
            : "Evaluation"}
        </h1>
        <p className="admin-break font-mono text-xs text-muted-foreground">
          Trader {traderId} · Challenge {challengeId}
        </p>
      </div>
      {resource.loading ? (
        <div role="status" aria-label="Loading data" className="space-y-3">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : resource.error !== null || journey === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : (
        <div className="space-y-6">
          <FactGrid
            facts={[
              { label: "Status", value: <Status value={journey.status} /> },
              {
                label: "Current phase",
                value: `${journey.currentPhaseNumber} of ${journey.totalPhases}`,
              },
              { label: "Account model", value: journey.adoption.model },
              { label: "Rule snapshot", value: journey.adoption.ruleSnapshotVersion },
              { label: "Created", value: <DateValue value={journey.createdAt} /> },
              { label: "Completed", value: <DateValue value={journey.completedAt} /> },
              { label: "As of", value: <DateValue value={journey.asOf} /> },
            ]}
          />
          <p className="text-sm">
            <Link
              className="underline-offset-4 hover:underline"
              to={`/traders/${traderId}/trades?plan=${journey.plan}`}
            >
              Trade history of this trader for {journey.plan.replace("_", "-")}
            </Link>
          </p>
          {journey.phases.map((phase) => (
            <Card key={phase.phaseId}>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <CardTitle>Phase {phase.phaseNumber}</CardTitle>
                  <Status value={phase.status} />
                </div>
                <CardDescription>
                  Rule snapshot {phase.ruleSnapshotVersion ?? "not captured"} ·{" "}
                  {phase.attempts.length} attempt{phase.attempts.length === 1 ? "" : "s"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {phase.attempts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No attempts recorded.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-lg border border-border">
                    {phase.attempts.map((attempt) => (
                      <li key={attempt.attemptId} className="space-y-1 p-4 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <Link
                            className="font-medium underline-offset-4 hover:underline"
                            to={`/traders/${traderId}/evaluations/${challengeId}/phases/${phase.phaseNumber}/attempts/${attempt.attemptId}`}
                          >
                            Attempt {attempt.attemptNumber}
                            {attempt.publicAccountId
                              ? ` · ${attempt.publicAccountId}`
                              : " · no account"}
                          </Link>
                          <span className="flex items-center gap-2">
                            {attempt.historical && <Status value="HISTORICAL" />}
                            <Status value={attempt.status} />
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Version {attempt.version} · started{" "}
                          <DateValue value={attempt.startedAt} /> · ended{" "}
                          <DateValue value={attempt.endedAt} />
                          {attempt.qualification
                            ? ` · qualification ${attempt.qualification.status.replaceAll("_", " ")}`
                            : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
          {journey.notStartedPhaseNumbers.map((phaseNumber) => (
            <Card key={`not-started-${phaseNumber}`}>
              <CardHeader>
                <CardTitle>Phase {phaseNumber}</CardTitle>
                <CardDescription>
                  Not started. No account, balance or P&amp;L exists.
                </CardDescription>
              </CardHeader>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
