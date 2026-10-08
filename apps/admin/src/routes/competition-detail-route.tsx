import { useCallback, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { CompetitionCreateForm } from "../components/competition-create-form";
import { DateValue, FactGrid, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import {
  cancelCompetition,
  competitionDetail,
  competitionOperationsHealth,
  competitionParticipants,
  competitionReconciliation,
  competitionRewards,
  correctCompetitionEntry,
  createTestCompetitionParticipant,
  disqualifyCompetitionEntry,
  openCompetitionRegistration,
  reauthenticateCompetition,
  runCompetitionAction,
  type AdminCompetitionEntry,
  type CompetitionAction,
  type CompetitionOperationsHealth,
} from "../lib/competition-api";

type View = "overview" | "participants" | "finalization" | "rewards" | "rules";
type AdminAction = CompetitionAction | "OPEN_REGISTRATION" | "CANCEL";
type ParticipantAction = "DQ" | "CORRECTION";

const ACTION_CONFIRMATION: Readonly<Record<AdminAction, string>> = {
  OPEN_REGISTRATION: "OPEN REGISTRATION",
  START: "START COMPETITION",
  END: "END COMPETITION",
  CANCEL: "CANCEL COMPETITION",
  FINALIZE: "FINALIZE COMPETITION",
  REBUILD_RANKING: "REBUILD RANKING",
  FULFILL_REWARDS: "FULFILL REWARDS",
  RECONCILE: "RECONCILE COMPETITION",
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function display(value: unknown): string {
  if (value === null || value === undefined) return "Not available";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return String(value);
  return JSON.stringify(value);
}

function configuredReward(row: Record<string, unknown>): string {
  return display(row["configuredValue"] ?? row["config"]);
}

export function CompetitionDetailRoute() {
  const competitionId = useParams()["competitionId"] ?? "";
  const resource = useResource(
    useCallback(
      async (signal: AbortSignal) => {
        const [detail, participants, reconciliation, rewards, health] = await Promise.all([
          competitionDetail(competitionId, signal),
          competitionParticipants(competitionId, signal),
          competitionReconciliation(competitionId, signal),
          competitionRewards(competitionId, signal),
          competitionOperationsHealth(competitionId, signal),
        ]);
        return { detail, participants, reconciliation, rewards, health };
      },
      [competitionId],
    ),
  );
  const [view, setView] = useState<View>("overview");
  const [cloneOpen, setCloneOpen] = useState(false);
  const [action, setAction] = useState<AdminAction | null>(null);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [participant, setParticipant] = useState<AdminCompetitionEntry | null>(null);
  const [participantAction, setParticipantAction] = useState<ParticipantAction | null>(null);
  const [dq, setDq] = useState({ ruleCode: "", reason: "", evidence: "{}" });
  const [correction, setCorrection] = useState({
    correctionType: "DATA_ERROR" as "EXECUTION_ERROR" | "FEE_ERROR" | "DATA_ERROR" | "DQ_REVERSAL",
    correctedBalance: "",
    correctedEquity: "",
    correctedMaximumDrawdownPercent: "",
    reason: "",
    impactAssessment: "",
  });

  const data = resource.data;
  const openCritical =
    data?.reconciliation.filter((issue) => issue.status === "OPEN" && issue.severity === "CRITICAL")
      .length ?? 0;
  const openWarnings =
    data?.reconciliation.filter((issue) => issue.status === "OPEN" && issue.severity === "WARNING")
      .length ?? 0;
  const participantCounts = useMemo(() => {
    const rows = data?.participants ?? [];
    return {
      total: rows.length,
      real: rows.filter((entry) => entry.participantType === "REAL").length,
      nonReal: rows.filter((entry) => entry.participantType !== "REAL").length,
      active: rows.filter((entry) => entry.status === "ACTIVE").length,
      ended: rows.filter((entry) => entry.status === "ENDED").length,
      disqualified: rows.filter((entry) => entry.status === "DISQUALIFIED").length,
    };
  }, [data?.participants]);

  async function proof(): Promise<string> {
    if (!password || !/^\d{6}$/.test(totp)) {
      throw new Error("Enter your current password and six-digit authenticator code.");
    }
    return reauthenticateCompetition(password, totp);
  }

  function clearAuthorization() {
    setPassword("");
    setTotp("");
  }

  function selectAction(next: AdminAction) {
    setAction(next);
    setReason("");
    setConfirmation("");
    setFailure(null);
    setNotice(null);
  }

  async function submitAction(event: FormEvent) {
    event.preventDefault();
    if (pending || action === null) return;
    const expected = ACTION_CONFIRMATION[action];
    if (reason.trim().length < 3) {
      setFailure("Enter an operational reason of at least three characters.");
      return;
    }
    if (confirmation !== expected) {
      setFailure(`Type “${expected}” exactly to continue.`);
      return;
    }
    if (action === "FINALIZE" && openCritical > 0) {
      setFailure("Finalization is blocked by open critical reconciliation issues.");
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      const reauthProof = await proof();
      const key = crypto.randomUUID();
      if (action === "OPEN_REGISTRATION") {
        await openCompetitionRegistration(competitionId, reason.trim(), reauthProof, key);
      } else if (action === "CANCEL") {
        await cancelCompetition(competitionId, reason.trim(), reauthProof, key);
      } else {
        await runCompetitionAction(
          competitionId,
          action,
          reason.trim(),
          expected,
          reauthProof,
          key,
        );
      }
      setNotice(`${action.replaceAll("_", " ")} was accepted. Refreshing authority state.`);
      setAction(null);
      setReason("");
      setConfirmation("");
      clearAuthorization();
      resource.reload();
    } catch (error) {
      setFailure(errorMessage(error));
      clearAuthorization();
    } finally {
      setPending(false);
    }
  }

  function selectParticipantAction(entry: AdminCompetitionEntry, next: ParticipantAction) {
    setParticipant(entry);
    setParticipantAction(next);
    setFailure(null);
    setNotice(null);
    if (next === "DQ") setDq({ ruleCode: "", reason: "", evidence: "{}" });
    else
      setCorrection({
        correctionType: entry.status === "DISQUALIFIED" ? "DQ_REVERSAL" : "DATA_ERROR",
        correctedBalance: entry.finalBalance ?? "",
        correctedEquity: entry.finalEquity ?? "",
        correctedMaximumDrawdownPercent: entry.maximumDrawdownPercent,
        reason: "",
        impactAssessment: "",
      });
  }

  async function submitParticipantAction(event: FormEvent) {
    event.preventDefault();
    if (pending || participant === null || participantAction === null) return;
    setPending(true);
    setFailure(null);
    try {
      const reauthProof = await proof();
      if (participantAction === "DQ") {
        const parsed = JSON.parse(dq.evidence) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("DQ evidence must be a JSON object.");
        }
        await disqualifyCompetitionEntry(competitionId, participant.id, {
          reason: dq.reason.trim(),
          ruleCode: dq.ruleCode.trim().toUpperCase(),
          evidence: parsed as Record<string, unknown>,
          proof: reauthProof,
          idempotencyKey: crypto.randomUUID(),
        });
      } else {
        await correctCompetitionEntry(competitionId, participant.id, {
          ...correction,
          reason: correction.reason.trim(),
          impactAssessment: correction.impactAssessment.trim(),
          proof: reauthProof,
          idempotencyKey: crypto.randomUUID(),
        });
      }
      setNotice(
        `${participantAction === "DQ" ? "Disqualification" : "Correction"} recorded for ${participant.publicEntryId}.`,
      );
      setParticipant(null);
      setParticipantAction(null);
      clearAuthorization();
      resource.reload();
    } catch (error) {
      setFailure(errorMessage(error));
      clearAuthorization();
    } finally {
      setPending(false);
    }
  }

  if (cloneOpen && data) {
    return <CompetitionCreateForm source={data.detail} onCancel={() => setCloneOpen(false)} />;
  }

  return (
    <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
      {data && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <header>
              <Link
                to="/competitions"
                className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
              >
                ← Competitions
              </Link>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
                  {data.detail.title}
                </h1>
                <Status value={data.detail.status} />
              </div>
              <p className="mt-2 font-mono text-xs text-muted-foreground">
                {data.detail.publicCompetitionId} · {data.detail.id}
              </p>
            </header>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setCloneOpen(true)}>
                Clone as draft
              </Button>
              <Button variant="outline" onClick={resource.reload}>
                Refresh
              </Button>
            </div>
          </div>

          {notice && (
            <Notice title="Competition operation updated" variant="success">
              {notice}
            </Notice>
          )}
          {failure && (
            <Notice title="Operation could not be completed" variant="destructive">
              {failure}
            </Notice>
          )}
          {openCritical > 0 && (
            <Notice
              title={`${openCritical} critical reconciliation issue${openCritical === 1 ? "" : "s"}`}
              variant="destructive"
            >
              Finalization remains disabled until fresh reconciliation resolves every critical
              issue.
            </Notice>
          )}
          {data.health.failedOperations +
            data.health.staleOperations +
            data.health.rewardsStaleFulfilling >
            0 && (
            <Notice title="Competition operations need attention" variant="destructive">
              Failed or stale work is visible below. Investigate before relying on finalization or
              reward state.
            </Notice>
          )}

          <nav
            aria-label="Competition detail views"
            className="flex gap-2 overflow-x-auto border-b border-border pb-2"
          >
            {(["overview", "participants", "finalization", "rewards", "rules"] as const).map(
              (item) => (
                <Button
                  key={item}
                  type="button"
                  size="sm"
                  variant={view === item ? "default" : "ghost"}
                  onClick={() => setView(item)}
                >
                  {item[0]?.toUpperCase()}
                  {item.slice(1)}
                </Button>
              ),
            )}
          </nav>

          {view === "overview" && (
            <Overview
              detail={data.detail}
              counts={participantCounts}
              openCritical={openCritical}
              openWarnings={openWarnings}
              health={data.health}
              selectAction={selectAction}
            />
          )}

          {view === "participants" && (
            <div className="space-y-5">
              <Participants
                entries={data.participants}
                competitionStatus={data.detail.status}
                selectAction={selectParticipantAction}
              />
              {["DRAFT", "REGISTRATION_OPEN", "WAITING_FOR_START"].includes(data.detail.status) && (
                <TestParticipantForm competitionId={competitionId} onCreated={resource.reload} />
              )}
            </div>
          )}

          {view === "finalization" && (
            <Finalization
              detail={data.detail}
              participants={data.participants}
              issues={data.reconciliation}
              rewards={data.rewards}
              counts={participantCounts}
              openCritical={openCritical}
              selectAction={selectAction}
            />
          )}

          {view === "rewards" && <Rewards rewards={data.rewards} />}
          {view === "rules" && <Rules detail={data.detail} />}

          {action && (
            <Card className="border-border-strong">
              <CardHeader>
                <CardTitle asChild>
                  <h2>{action.replaceAll("_", " ")}</h2>
                </CardTitle>
                <p className="text-sm text-muted-foreground">
                  This privileged operation is reasoned, typed-confirmed, idempotent, audited, and
                  requires a fresh authentication proof.
                </p>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={(event) => void submitAction(event)}
                  className="grid gap-3 sm:grid-cols-2"
                >
                  <label className="space-y-1 text-sm font-medium sm:col-span-2">
                    Operational reason
                    <Textarea
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                      minLength={3}
                      maxLength={2000}
                      required
                    />
                  </label>
                  <label className="space-y-1 text-sm font-medium sm:col-span-2">
                    Type <span className="font-mono">{ACTION_CONFIRMATION[action]}</span>
                    <Input
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                      autoComplete="off"
                      required
                    />
                  </label>
                  <label className="space-y-1 text-sm font-medium">
                    Current password
                    <Input
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete="current-password"
                      required
                    />
                  </label>
                  <label className="space-y-1 text-sm font-medium">
                    Authenticator code
                    <Input
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      value={totp}
                      onChange={(event) => setTotp(event.target.value)}
                      required
                    />
                  </label>
                  <div className="flex flex-wrap gap-2 sm:col-span-2">
                    <Button
                      type="submit"
                      variant={action === "CANCEL" ? "destructive" : "default"}
                      disabled={pending || (action === "FINALIZE" && openCritical > 0)}
                    >
                      {pending ? "Authorizing…" : `Confirm ${action.replaceAll("_", " ")}`}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={() => setAction(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {participant && participantAction && (
            <ParticipantOperation
              entry={participant}
              action={participantAction}
              dq={dq}
              setDq={setDq}
              correction={correction}
              setCorrection={setCorrection}
              password={password}
              setPassword={setPassword}
              totp={totp}
              setTotp={setTotp}
              pending={pending}
              cancel={() => {
                setParticipant(null);
                setParticipantAction(null);
              }}
              submit={submitParticipantAction}
            />
          )}
        </>
      )}
    </ResourcePanel>
  );
}

function Overview({
  detail,
  counts,
  openCritical,
  openWarnings,
  health,
  selectAction,
}: {
  detail: Awaited<ReturnType<typeof competitionDetail>>;
  counts: {
    total: number;
    real: number;
    nonReal: number;
    active: number;
    ended: number;
    disqualified: number;
  };
  openCritical: number;
  openWarnings: number;
  health: CompetitionOperationsHealth;
  selectAction: (action: AdminAction) => void;
}) {
  const lifecycle = [
    "DRAFT",
    "REGISTRATION_OPEN",
    "WAITING_FOR_START",
    "ACTIVE",
    "ENDED",
    "FINALIZING",
    "COMPLETED",
  ];
  const current = lifecycle.indexOf(detail.status);
  return (
    <div className="space-y-5">
      <FactGrid
        facts={[
          {
            label: "Real participants",
            value: `${counts.real} / ${detail.capacity.maximum ?? "Unlimited"}`,
          },
          { label: "Active entries", value: counts.active },
          { label: "Disqualified", value: counts.disqualified },
          { label: "Non-real excluded", value: counts.nonReal },
          { label: "Rank version", value: detail.rankVersion },
          { label: "Rule version", value: detail.currentRuleVersion },
          { label: "Critical reconciliation", value: openCritical },
          { label: "Warnings", value: openWarnings },
          { label: "Final rank validated", value: detail.finalRankValidated ? "Yes" : "No" },
        ]}
      />
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Operational health</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Database-derived counters as of <DateValue value={health.generatedAt} />. A zero backlog
            does not prove external delivery.
          </p>
        </CardHeader>
        <CardContent>
          <FactGrid
            facts={[
              {
                label: "Rank projection age",
                value:
                  health.rankLagSeconds === null ? "No projection" : `${health.rankLagSeconds}s`,
              },
              { label: "Pending operations", value: health.pendingOperations },
              { label: "Running operations", value: health.runningOperations },
              { label: "Stale operations", value: health.staleOperations },
              { label: "Failed operations", value: health.failedOperations },
              { label: "Unsettled real entries", value: health.unsettledRealEntries },
              { label: "Ready rewards", value: health.rewardsReady },
              { label: "Failed rewards", value: health.rewardsFailed },
              { label: "Stale reward claims", value: health.rewardsStaleFulfilling },
              { label: "Unpublished events", value: health.unpublishedEvents },
            ]}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Lifecycle authority</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <ol className="grid gap-2 sm:grid-cols-4 xl:grid-cols-7">
            {lifecycle.map((state, index) => (
              <li
                key={state}
                className={`rounded-md border p-3 text-xs font-medium ${index === current ? "border-primary bg-primary/10 text-foreground" : index < current ? "border-border bg-background-secondary text-foreground-secondary" : "border-border text-muted-foreground"}`}
              >
                <span className="block text-[10px] tabular-nums">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="mt-1 block">{state.replaceAll("_", " ")}</span>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            {detail.status === "DRAFT" && (
              <Button onClick={() => selectAction("OPEN_REGISTRATION")}>Open registration</Button>
            )}
            {["REGISTRATION_OPEN", "WAITING_FOR_START"].includes(detail.status) && (
              <Button onClick={() => selectAction("START")}>Start</Button>
            )}
            {detail.status === "ACTIVE" && <Button onClick={() => selectAction("END")}>End</Button>}
            {["ENDED", "FINALIZING"].includes(detail.status) && (
              <Button onClick={() => selectAction("FINALIZE")} disabled={openCritical > 0}>
                Finalize
              </Button>
            )}
            {detail.status === "COMPLETED" && (
              <Button onClick={() => selectAction("FULFILL_REWARDS")}>
                Retry reward fulfillment
              </Button>
            )}
            {["ACTIVE", "ENDED", "FINALIZING"].includes(detail.status) && (
              <Button variant="outline" onClick={() => selectAction("REBUILD_RANKING")}>
                Rebuild ranking
              </Button>
            )}
            {detail.status !== "DRAFT" && detail.status !== "CANCELLED" && (
              <Button variant="outline" onClick={() => selectAction("RECONCILE")}>
                Reconcile
              </Button>
            )}
            {!["COMPLETED", "CANCELLED"].includes(detail.status) && (
              <Button variant="destructive" onClick={() => selectAction("CANCEL")}>
                Cancel competition
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      <FactGrid
        facts={[
          { label: "Registration opens", value: <DateValue value={detail.registrationOpensAt} /> },
          {
            label: "Registration closes",
            value: <DateValue value={detail.registrationClosesAt} />,
          },
          {
            label: "Scheduled / threshold start",
            value: detail.scheduledStartAt ? (
              <DateValue value={detail.scheduledStartAt} />
            ) : (
              `${detail.participantThreshold ?? "—"} real participants`
            ),
          },
          { label: "Actual start", value: <DateValue value={detail.startsAt} /> },
          { label: "Scheduled end", value: <DateValue value={detail.endsAt} /> },
          { label: "Completed", value: <DateValue value={detail.completedAt} /> },
        ]}
      />
    </div>
  );
}

export function Participants({
  entries,
  competitionStatus,
  selectAction,
}: {
  entries: readonly AdminCompetitionEntry[];
  competitionStatus: string;
  selectAction: (entry: AdminCompetitionEntry, action: ParticipantAction) => void;
}) {
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const rows = entries.filter(
    (entry) => (!type || entry.participantType === type) && (!status || entry.status === status),
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <label className="space-y-1 text-sm font-medium">
          Participant type
          <select
            className="admin-select min-w-44"
            value={type}
            onChange={(event) => setType(event.target.value)}
          >
            <option value="">All types</option>
            <option>REAL</option>
            <option>TEST</option>
            <option>DEMO</option>
            <option>SIMULATION</option>
          </select>
        </label>
        <label className="space-y-1 text-sm font-medium">
          Entry status
          <select
            className="admin-select min-w-44"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">All states</option>
            <option>REGISTERED</option>
            <option>ACTIVE</option>
            <option>ENDED</option>
            <option>DISQUALIFIED</option>
            <option>WITHDRAWN</option>
          </select>
        </label>
      </div>
      {rows.length ? (
        <div className="admin-table-wrap rounded-lg border border-border bg-card">
          <table className="admin-table min-w-[80rem]">
            <thead>
              <tr>
                <th>Entry</th>
                <th>Type</th>
                <th>Status</th>
                <th>Account</th>
                <th>Registered</th>
                <th>Final balance</th>
                <th>Final equity</th>
                <th>Max drawdown</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((entry) => (
                <tr key={entry.id}>
                  <td>
                    <div className="font-medium">{entry.publicAlias}</div>
                    <div className="font-mono text-xs text-muted-foreground">
                      {entry.publicEntryId}
                    </div>
                  </td>
                  <td>
                    <Status value={entry.participantType} />
                  </td>
                  <td>
                    <Status value={entry.status} />
                  </td>
                  <td className="font-mono text-xs">
                    {entry.publicAccountId ?? entry.tradingAccountId}
                  </td>
                  <td className="whitespace-nowrap text-xs">
                    <DateValue value={entry.registeredAt} />
                  </td>
                  <td className="font-mono text-xs">{entry.finalBalance ?? "—"}</td>
                  <td className="font-mono text-xs">{entry.finalEquity ?? "—"}</td>
                  <td className="font-mono text-xs">{entry.maximumDrawdownPercent}%</td>
                  <td>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          entry.status === "DISQUALIFIED" ||
                          !["ACTIVE", "ENDED", "FINALIZING"].includes(competitionStatus)
                        }
                        onClick={() => selectAction(entry, "DQ")}
                      >
                        Disqualify
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!["ENDED", "FINALIZING"].includes(competitionStatus)}
                        onClick={() => selectAction(entry, "CORRECTION")}
                      >
                        Correct
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">
          No participants match this view.
        </p>
      )}
    </div>
  );
}

function Finalization({
  detail,
  participants,
  issues,
  rewards,
  counts,
  openCritical,
  selectAction,
}: {
  detail: Awaited<ReturnType<typeof competitionDetail>>;
  participants: readonly AdminCompetitionEntry[];
  issues: Awaited<ReturnType<typeof competitionReconciliation>>;
  rewards: Awaited<ReturnType<typeof competitionRewards>>;
  counts: {
    total: number;
    real: number;
    nonReal: number;
    active: number;
    ended: number;
    disqualified: number;
  };
  openCritical: number;
  selectAction: (action: AdminAction) => void;
}) {
  return (
    <div className="space-y-5">
      <Notice
        title="Explicit finalization gate"
        variant={openCritical > 0 ? "destructive" : "default"}
      >
        Completion and award creation occur only through the privileged finalization operation.
        Non-real entries are excluded by authority rules, not UI filtering.
      </Notice>
      <FactGrid
        facts={[
          { label: "Participant count", value: counts.total },
          { label: "Real prize population", value: counts.real },
          { label: "Non-real excluded", value: counts.nonReal },
          { label: "Entries still active", value: counts.active },
          { label: "Ended / settled entries", value: counts.ended },
          { label: "Disqualified", value: counts.disqualified },
          { label: "Open critical issues", value: openCritical },
          { label: "Final rank validated", value: detail.finalRankValidated ? "Yes" : "No" },
          { label: "Configured rewards", value: rewards.definitions.length },
        ]}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => selectAction("RECONCILE")}>
          Run fresh reconciliation
        </Button>
        <Button variant="outline" onClick={() => selectAction("REBUILD_RANKING")}>
          Rebuild final ranking
        </Button>
        <Button
          onClick={() => selectAction("FINALIZE")}
          disabled={openCritical > 0 || !["ENDED", "FINALIZING"].includes(detail.status)}
        >
          Finalize and allocate rewards
        </Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Reconciliation findings</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {issues.length ? (
            <div className="admin-table-wrap">
              <table className="admin-table min-w-[60rem]">
                <thead>
                  <tr>
                    <th>Severity</th>
                    <th>State</th>
                    <th>Code</th>
                    <th>Entry</th>
                    <th>Evidence</th>
                    <th>Detected</th>
                  </tr>
                </thead>
                <tbody>
                  {issues.map((issue) => (
                    <tr key={issue.id}>
                      <td>
                        <Status value={issue.severity} />
                      </td>
                      <td>
                        <Status value={issue.status} />
                      </td>
                      <td className="font-mono text-xs">{issue.issueCode}</td>
                      <td className="font-mono text-xs">{issue.entryId ?? "Competition"}</td>
                      <td>
                        <pre className="max-w-xl whitespace-pre-wrap text-xs">
                          {JSON.stringify(issue.evidence, null, 2)}
                        </pre>
                      </td>
                      <td className="whitespace-nowrap text-xs">
                        <DateValue value={issue.detectedAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No reconciliation issues are recorded. Run a fresh reconciliation before relying on
              this state.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Reward preview</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rewards.definitions.length ? (
            rewards.definitions.map((item, index) => {
              const row = record(item);
              return (
                <div
                  key={display(row["id"] ?? index)}
                  className="flex flex-wrap justify-between gap-3 rounded-md border border-border p-3 text-sm"
                >
                  <span>
                    Places {display(row["placementFrom"])}–{display(row["placementTo"])}
                  </span>
                  <strong>{display(row["rewardType"]).replaceAll("_", " ")}</strong>
                  <span className="font-mono text-xs">{configuredReward(row)}</span>
                </div>
              );
            })
          ) : (
            <p className="text-sm text-muted-foreground">No rewards configured.</p>
          )}
        </CardContent>
      </Card>
      <span className="sr-only">{participants.length} participant rows loaded</span>
    </div>
  );
}

function Rewards({ rewards }: { rewards: Awaited<ReturnType<typeof competitionRewards>> }) {
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Configured placement rewards</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rewards.definitions.map((item, index) => {
            const row = record(item);
            return (
              <div
                key={display(row["id"] ?? index)}
                className="grid gap-2 rounded-md border border-border p-3 text-sm sm:grid-cols-4"
              >
                <span>
                  #{display(row["placementFrom"])}–#{display(row["placementTo"])}
                </span>
                <Status value={display(row["rewardType"])} />
                <span>Config v{display(row["configVersion"])}</span>
                <code className="break-all text-xs">{configuredReward(row)}</code>
              </div>
            );
          })}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Issued awards and fulfillment</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {rewards.awards.length ? (
            <div className="admin-table-wrap">
              <table className="admin-table min-w-[72rem]">
                <thead>
                  <tr>
                    <th>Placement</th>
                    <th>Winner</th>
                    <th>Reward</th>
                    <th>Award</th>
                    <th>KYC</th>
                    <th>Payout</th>
                    <th>Fulfillment evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {rewards.awards.map((item, index) => {
                    const row = record(item);
                    return (
                      <tr key={display(row["id"] ?? index)}>
                        <td>#{display(row["placement"])}</td>
                        <td>
                          <div>{display(row["publicAlias"])}</div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {display(row["publicEntryId"])}
                          </div>
                        </td>
                        <td>
                          <Status value={display(row["rewardType"])} />
                          <div className="mt-1 font-mono text-xs">{configuredReward(row)}</div>
                        </td>
                        <td>
                          <Status value={display(row["status"])} />
                        </td>
                        <td>{display(row["kycStatus"])}</td>
                        <td>{display(row["payoutStatus"])}</td>
                        <td className="font-mono text-xs">
                          {display(
                            row["challengeId"] ??
                              row["publicCertificateId"] ??
                              row["badgeKey"] ??
                              row["failureCode"],
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No awards have been issued. Awards are created only after successful explicit
              finalization.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Rules({ detail }: { detail: Awaited<ReturnType<typeof competitionDetail>> }) {
  const rules = record(detail.rules.snapshot);
  const risk = record(rules["risk"]);
  const ranking = record(rules["ranking"]);
  return (
    <div className="space-y-5">
      <Notice title={`Immutable rule snapshot v${detail.rules.version}`}>
        This is the active server-authoritative snapshot attached to competition accounts.
        Unsupported theoretical controls are not implied.
      </Notice>
      <FactGrid
        facts={[
          {
            label: "Starting balance",
            value: `${display(rules["startingBalance"])} ${display(rules["currency"])}`,
          },
          {
            label: "Allowed symbols",
            value: Array.isArray(rules["allowedSymbols"])
              ? rules["allowedSymbols"].join(", ")
              : "Not available",
          },
          { label: "Max open positions", value: display(rules["maxOpenPositions"]) },
          { label: "Max lot size", value: display(rules["maxLotSize"]) },
          { label: "Hedging", value: rules["hedgingAllowed"] === true ? "Allowed" : "Not allowed" },
          { label: "Ranking", value: display(ranking["method"]).replaceAll("_", " ") },
          { label: "Live basis", value: display(ranking["liveBasis"]).replaceAll("_", " ") },
          {
            label: "Daily loss",
            value:
              risk["maxDailyLossPercent"] === null
                ? "Disabled"
                : `${display(risk["maxDailyLossPercent"])}%`,
          },
          {
            label: "Maximum drawdown",
            value:
              risk["maxDrawdownPercent"] === null
                ? "Disabled"
                : `${display(risk["maxDrawdownPercent"])}%`,
          },
        ]}
      />
      <details className="rounded-lg border border-border bg-card p-4">
        <summary className="cursor-pointer font-medium">Full immutable JSON evidence</summary>
        <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-md bg-background-secondary p-4 text-xs">
          {JSON.stringify(detail.rules.snapshot, null, 2)}
        </pre>
      </details>
    </div>
  );
}

function TestParticipantForm({
  competitionId,
  onCreated,
}: {
  competitionId: string;
  onCreated: () => void;
}) {
  const [userId, setUserId] = useState("");
  const [participantType, setParticipantType] = useState<"TEST" | "DEMO" | "SIMULATION">("TEST");
  const [publicAlias, setPublicAlias] = useState("");
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const idempotencyKey = useRef<string | null>(null);

  function changed() {
    idempotencyKey.current = null;
    setFailure(null);
    setCreated(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (confirmation !== "CREATE TEST PARTICIPANT") {
      setFailure("Type CREATE TEST PARTICIPANT exactly to continue.");
      return;
    }
    if (!/^\d{6}$/.test(totp)) {
      setFailure("Enter a six-digit authenticator code.");
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      idempotencyKey.current ??= crypto.randomUUID();
      const proof = await reauthenticateCompetition(password, totp);
      const entry = await createTestCompetitionParticipant(competitionId, {
        userId: userId.trim(),
        participantType,
        publicAlias: publicAlias.trim(),
        reason: reason.trim(),
        proof,
        idempotencyKey: idempotencyKey.current,
      });
      setCreated(entry.publicEntryId);
      setUserId("");
      setPublicAlias("");
      setReason("");
      setConfirmation("");
      idempotencyKey.current = null;
      onCreated();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPassword("");
      setTotp("");
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Create non-real test participant</h2>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          SUPER_ADMIN only. Test, demo, and simulation entries use isolated competition accounts and
          never consume real capacity or receive ranking prizes.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {failure && (
          <Notice title="Test participant was not created" variant="destructive">
            {failure}
          </Notice>
        )}
        {created && (
          <Notice title="Test participant created" variant="success">
            Entry {created} is excluded from real ranking and rewards.
          </Notice>
        )}
        <form onSubmit={(event) => void submit(event)} className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm font-medium">
            Active test user ID
            <Input
              value={userId}
              onChange={(event) => {
                changed();
                setUserId(event.target.value);
              }}
              required
            />
          </label>
          <label className="space-y-1 text-sm font-medium">
            Participant type
            <select
              className="admin-select w-full"
              value={participantType}
              onChange={(event) => {
                changed();
                setParticipantType(event.target.value as typeof participantType);
              }}
            >
              <option value="TEST">TEST</option>
              <option value="DEMO">DEMO</option>
              <option value="SIMULATION">SIMULATION</option>
            </select>
          </label>
          <label className="space-y-1 text-sm font-medium sm:col-span-2">
            Public alias
            <Input
              value={publicAlias}
              onChange={(event) => {
                changed();
                setPublicAlias(event.target.value);
              }}
              minLength={3}
              maxLength={80}
              required
            />
          </label>
          <label className="space-y-1 text-sm font-medium sm:col-span-2">
            Operational reason
            <Textarea
              value={reason}
              onChange={(event) => {
                changed();
                setReason(event.target.value);
              }}
              minLength={3}
              maxLength={2000}
              required
            />
          </label>
          <label className="space-y-1 text-sm font-medium sm:col-span-2">
            Type CREATE TEST PARTICIPANT
            <Input
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="off"
              required
            />
          </label>
          <label className="space-y-1 text-sm font-medium">
            Current password
            <Input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          <label className="space-y-1 text-sm font-medium">
            Authenticator code
            <Input
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              value={totp}
              onChange={(event) => setTotp(event.target.value)}
              required
            />
          </label>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={pending}>
              {pending ? "Authorizing…" : "Create test participant"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function ParticipantOperation({
  entry,
  action,
  dq,
  setDq,
  correction,
  setCorrection,
  password,
  setPassword,
  totp,
  setTotp,
  pending,
  cancel,
  submit,
}: {
  entry: AdminCompetitionEntry;
  action: ParticipantAction;
  dq: { ruleCode: string; reason: string; evidence: string };
  setDq: (next: { ruleCode: string; reason: string; evidence: string }) => void;
  correction: {
    correctionType: "EXECUTION_ERROR" | "FEE_ERROR" | "DATA_ERROR" | "DQ_REVERSAL";
    correctedBalance: string;
    correctedEquity: string;
    correctedMaximumDrawdownPercent: string;
    reason: string;
    impactAssessment: string;
  };
  setCorrection: (next: typeof correction) => void;
  password: string;
  setPassword: (value: string) => void;
  totp: string;
  setTotp: (value: string) => void;
  pending: boolean;
  cancel: () => void;
  submit: (event: FormEvent) => Promise<void>;
}) {
  return (
    <Card className="border-border-strong">
      <CardHeader>
        <CardTitle asChild>
          <h2>
            {action === "DQ" ? "Disqualify" : "Correct result"}: {entry.publicEntryId}
          </h2>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Current evidence: balance {entry.finalBalance ?? "—"}, equity {entry.finalEquity ?? "—"},
          max drawdown {entry.maximumDrawdownPercent}%.
        </p>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void submit(event)} className="grid gap-3 sm:grid-cols-2">
          {action === "DQ" ? (
            <>
              <label className="space-y-1 text-sm font-medium">
                Authorized rule code
                <Input
                  value={dq.ruleCode}
                  onChange={(event) => setDq({ ...dq, ruleCode: event.target.value })}
                  pattern="[A-Z][A-Z0-9_]{2,79}"
                  required
                />
              </label>
              <label className="space-y-1 text-sm font-medium">
                Reason
                <Input
                  value={dq.reason}
                  onChange={(event) => setDq({ ...dq, reason: event.target.value })}
                  minLength={3}
                  required
                />
              </label>
              <label className="space-y-1 text-sm font-medium sm:col-span-2">
                Evidence JSON
                <Textarea
                  value={dq.evidence}
                  onChange={(event) => setDq({ ...dq, evidence: event.target.value })}
                  required
                />
              </label>
            </>
          ) : (
            <>
              <label className="space-y-1 text-sm font-medium">
                Correction type
                <select
                  className="admin-select"
                  value={correction.correctionType}
                  onChange={(event) =>
                    setCorrection({
                      ...correction,
                      correctionType: event.target.value as typeof correction.correctionType,
                    })
                  }
                >
                  <option>EXECUTION_ERROR</option>
                  <option>FEE_ERROR</option>
                  <option>DATA_ERROR</option>
                  <option>DQ_REVERSAL</option>
                </select>
              </label>
              <label className="space-y-1 text-sm font-medium">
                Corrected balance
                <Input
                  inputMode="decimal"
                  value={correction.correctedBalance}
                  onChange={(event) =>
                    setCorrection({ ...correction, correctedBalance: event.target.value })
                  }
                  required
                />
              </label>
              <label className="space-y-1 text-sm font-medium">
                Corrected equity
                <Input
                  inputMode="decimal"
                  value={correction.correctedEquity}
                  onChange={(event) =>
                    setCorrection({ ...correction, correctedEquity: event.target.value })
                  }
                  required
                />
              </label>
              <label className="space-y-1 text-sm font-medium">
                Corrected max drawdown (%)
                <Input
                  inputMode="decimal"
                  value={correction.correctedMaximumDrawdownPercent}
                  onChange={(event) =>
                    setCorrection({
                      ...correction,
                      correctedMaximumDrawdownPercent: event.target.value,
                    })
                  }
                  required
                />
              </label>
              <label className="space-y-1 text-sm font-medium sm:col-span-2">
                Reason
                <Input
                  value={correction.reason}
                  onChange={(event) => setCorrection({ ...correction, reason: event.target.value })}
                  minLength={3}
                  required
                />
              </label>
              <label className="space-y-1 text-sm font-medium sm:col-span-2">
                Rank and prize impact assessment
                <Textarea
                  value={correction.impactAssessment}
                  onChange={(event) =>
                    setCorrection({ ...correction, impactAssessment: event.target.value })
                  }
                  minLength={3}
                  required
                />
              </label>
            </>
          )}
          <label className="space-y-1 text-sm font-medium">
            Current password
            <Input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <label className="space-y-1 text-sm font-medium">
            Authenticator code
            <Input
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              value={totp}
              onChange={(event) => setTotp(event.target.value)}
              required
            />
          </label>
          <div className="flex gap-2 sm:col-span-2">
            <Button
              type="submit"
              variant={action === "DQ" ? "destructive" : "default"}
              disabled={pending}
            >
              {pending
                ? "Authorizing…"
                : action === "DQ"
                  ? "Confirm disqualification"
                  : "Apply correction"}
            </Button>
            <Button type="button" variant="outline" onClick={cancel} disabled={pending}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
