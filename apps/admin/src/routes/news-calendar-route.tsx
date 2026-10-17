import { useCallback, useRef, useState } from "react";
import {
  newsBlackouts,
  newsEventSchema,
  type NewsEvent,
  type NewsReview,
} from "@propfirm/contracts";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@propfirm/ui/components/card";
import { Field, FieldLabel } from "@propfirm/ui/components/field";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@propfirm/ui/components/select";
import { Notice, ResourcePanel, Status } from "../components/ui";
import { useResource, errorMessage } from "../hooks/use-resource";
import { reauthenticateAdmin } from "../lib/governance-api";
import {
  upcomingNews,
  listNewsWeeks,
  saveNewsDraft,
  reviewNewsWeek,
  publishNewsWeek,
  newsHistory,
} from "../lib/news-calendar-api";
function monday() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
function utc(value: string) {
  return value.replace("T", " ").replace("Z", " UTC");
}
function EventList({ events }: { events: ReturnType<typeof newsBlackouts> }) {
  return events.length ? (
    <ol className="space-y-3">
      {events.map((e) => (
        <li key={e.id} className="rounded-md border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>{e.title}</strong>
            <Status value={e.status} />
          </div>
          <p>
            {e.currency} · {e.impact} · <time dateTime={e.scheduledAt}>{utc(e.scheduledAt)}</time>
          </p>
          {e.impact === "HIGH" && e.status === "SCHEDULED" ? (
            <p className="mt-1 font-mono text-xs">
              Blackout [{utc(e.windowStart)}, {utc(e.windowEnd)})
            </p>
          ) : (
            <p className="text-muted-foreground">No blackout</p>
          )}
        </li>
      ))}
    </ol>
  ) : (
    <p className="text-sm text-muted-foreground">No events in this schedule.</p>
  );
}
export function NewsCalendarRoute() {
  const [offset, setOffset] = useState(0);
  const load = useCallback((signal: AbortSignal) => listNewsWeeks(offset, signal), [offset]);
  const weeks = useResource(load);
  const upcoming = useResource(useCallback((signal: AbortSignal) => upcomingNews(signal), []));
  const [date, setDate] = useState(monday),
    [selected, setSelected] = useState<NewsReview | null>(null),
    [events, setEvents] = useState<NewsEvent[]>([]);
  const [review, setReview] = useState<NewsReview | null>(null),
    [reason, setReason] = useState(""),
    [password, setPassword] = useState(""),
    [totp, setTotp] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [message, setMessage] = useState<string | null>(null);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof newsHistory>> | null>(null),
    [historyOffset, setHistoryOffset] = useState(0);
  const [title, setTitle] = useState(""),
    [currency, setCurrency] = useState(""),
    [timestamp, setTimestamp] = useState(""),
    [impact, setImpact] = useState<NewsEvent["impact"]>("HIGH");
  const [editing, setEditing] = useState<string | null>(null);
  const gate = useRef(false);
  function resetReview() {
    setReview(null);
    setConfirmed(false);
    setPassword("");
    setTotp("");
    setMessage(null);
  }
  function choose(w: NewsReview | null) {
    setSelected(w);
    setDate(w?.weekStart.slice(0, 10) ?? date);
    setEvents(w?.events.map((e) => newsEventSchema.strip().parse(e)) ?? []);
    setHistory(null);
    setHistoryOffset(0);
    setEditing(null);
    resetReview();
  }
  async function action(work: () => Promise<void>) {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  function editEvent(e: NewsEvent) {
    setEditing(e.id);
    setTitle(e.title);
    setCurrency(e.currency);
    setImpact(e.impact);
    setTimestamp(e.scheduledAt.slice(0, 23));
    resetReview();
  }
  function add() {
    const at = new Date(timestamp + "Z");
    if (!title.trim() || !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(at.getTime())) {
      setError("Enter a title, three-letter currency and exact UTC timestamp.");
      return;
    }
    const e: NewsEvent = {
      id: editing ?? crypto.randomUUID(),
      title: title.trim(),
      currency,
      impact,
      scheduledAt: at.toISOString(),
      status: "SCHEDULED",
    };
    setEvents((old) => (editing ? old.map((x) => (x.id === editing ? e : x)) : [...old, e]));
    setEditing(null);
    setTitle("");
    setCurrency("");
    setTimestamp("");
    setError(null);
    resetReview();
  }
  const weekStart = date + "T00:00:00.000Z";
  const dirty =
    JSON.stringify(events) !==
    JSON.stringify(selected?.events.map((e) => newsEventSchema.strip().parse(e)) ?? []);
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">News calendar</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Admin weekly schedule · All timestamps and week boundaries are UTC.
        </p>
      </header>
      <Notice title="Funded news policy">
        Every published HIGH event restricts every funded account and instrument for [T−3m, T+3m).
        Evaluation trading is unrestricted. A missing publication allows otherwise eligible trading.
        Corrections preserve already-due recovery.
      </Notice>
      {error ? (
        <Notice title="Calendar action failed" variant="destructive">
          {error} Refresh the week before retrying a version conflict.
        </Notice>
      ) : null}
      {message ? (
        <Notice title="Schedule updated" variant="success">
          {message}
        </Notice>
      ) : null}
      <div className="grid items-start gap-6 xl:grid-cols-[18rem_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Weekly schedules</CardTitle>
            <CardDescription>Monday 00:00 → Monday 00:00 UTC</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ResourcePanel loading={weeks.loading} error={weeks.error} onRetry={weeks.reload}>
              <div className="space-y-2">
                {weeks.data?.length ? (
                  weeks.data.map((w) => (
                    <Button
                      key={w.weekStart}
                      disabled={busy}
                      variant={selected?.weekStart === w.weekStart ? "secondary" : "outline"}
                      className="h-auto w-full justify-start whitespace-normal py-3"
                      onClick={() => choose(w)}
                    >
                      {w.weekStart.slice(0, 10)} ·{" "}
                      {w.publishedVersion === w.version
                        ? "Published"
                        : w.publishedVersion
                          ? "Correction draft"
                          : "Draft"}
                    </Button>
                  ))
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No weekly schedules published or drafted.
                  </p>
                )}
              </div>
            </ResourcePanel>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={busy || offset === 0}
                onClick={() => setOffset((v) => Math.max(0, v - 52))}
              >
                Newer
              </Button>
              <Button
                variant="outline"
                disabled={busy || weeks.data?.length !== 52}
                onClick={() => setOffset((v) => v + 52)}
              >
                Older
              </Button>
            </div>
            <Field>
              <FieldLabel htmlFor="news-week">Monday date (UTC)</FieldLabel>
              <Input
                id="news-week"
                type="date"
                value={date}
                disabled={busy}
                onChange={(e) => {
                  choose(null);
                  setDate(e.target.value);
                }}
              />
            </Field>
            <Button
              variant="outline"
              disabled={busy || !date}
              onClick={() => {
                choose(null);
              }}
            >
              New draft for selected week
            </Button>
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{selected ? `Week of ${date}` : "Create weekly draft"}</CardTitle>
              <CardDescription>
                {selected
                  ? `Draft version ${selected.version} · Published version ${selected.publishedVersion ?? "none"}`
                  : "Choose a Monday and enter events from your verified schedule."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <fieldset disabled={busy} className="space-y-4">
                <legend className="text-sm font-medium">
                  {editing ? "Correct event" : "Add event"}
                </legend>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="news-title">Event title</FieldLabel>
                    <Input
                      id="news-title"
                      value={title}
                      maxLength={200}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="news-currency">Currency</FieldLabel>
                    <Input
                      id="news-currency"
                      value={currency}
                      maxLength={3}
                      placeholder="Three-letter code"
                      onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="news-at">Exact event time (UTC)</FieldLabel>
                    <Input
                      id="news-at"
                      type="datetime-local"
                      step="0.001"
                      value={timestamp}
                      onChange={(e) => setTimestamp(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="news-impact">Impact</FieldLabel>
                    <Select
                      value={impact}
                      onValueChange={(v) => setImpact(v as NewsEvent["impact"])}
                    >
                      <SelectTrigger id="news-impact">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(["HIGH", "MEDIUM", "LOW"] as const).map((v) => (
                          <SelectItem key={v} value={v}>
                            {v}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
                <Button variant="outline" onClick={add}>
                  {editing ? "Apply event correction" : "Add to draft"}
                </Button>
              </fieldset>
              <div
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
                aria-label="UTC weekly calendar"
              >
                {Array.from({ length: 7 }, (_, i) => {
                  const day = new Date(Date.parse(weekStart) + i * 86400000);
                  if (!Number.isFinite(day.getTime())) return null;
                  const key = day.toISOString().slice(0, 10);
                  return (
                    <section key={key} className="min-w-0 rounded-md border border-border p-3">
                      <h3 className="text-xs font-semibold">
                        {day.toLocaleDateString("en-GB", {
                          weekday: "short",
                          month: "short",
                          day: "numeric",
                          timeZone: "UTC",
                        })}{" "}
                        UTC
                      </h3>
                      {events
                        .filter((e) => e.scheduledAt.startsWith(key))
                        .map((e) => (
                          <div
                            key={e.id}
                            className="mt-3 space-y-1 border-t border-border pt-2 text-sm"
                          >
                            <p className="break-words font-medium">{e.title}</p>
                            <p className="font-mono text-xs">
                              {e.scheduledAt.slice(11, 23)} UTC · {e.impact}
                            </p>
                            <Status value={e.status} />
                            <div className="flex flex-wrap gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => editEvent(e)}
                              >
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy || e.status === "CANCELLED"}
                                onClick={() => {
                                  setEvents((v) =>
                                    v.map((x) =>
                                      x.id === e.id ? { ...x, status: "CANCELLED" } : x,
                                    ),
                                  );
                                  resetReview();
                                }}
                              >
                                Cancel event
                              </Button>
                            </div>
                          </div>
                        ))}
                    </section>
                  );
                })}
              </div>
              <Field>
                <FieldLabel htmlFor="news-reason">Audit reason</FieldLabel>
                <Input
                  id="news-reason"
                  value={reason}
                  minLength={3}
                  maxLength={1000}
                  disabled={busy}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
              <div className="flex flex-wrap gap-3">
                <Button
                  disabled={busy || reason.trim().length < 3 || !date}
                  onClick={() =>
                    void action(async () => {
                      const w = await saveNewsDraft({
                        weekStart,
                        version: selected?.version ?? null,
                        events,
                        reason,
                      });
                      choose(w);
                      weeks.reload();
                      setMessage("Draft saved. Review the exact UTC schedule before publishing.");
                    })
                  }
                >
                  Save draft
                </Button>
                <Button
                  variant="outline"
                  disabled={
                    busy || !selected || dirty || selected.publishedVersion === selected.version
                  }
                  onClick={() =>
                    void action(async () => {
                      const w = await reviewNewsWeek(weekStart);
                      setSelected(w);
                      setEvents(w.events.map((e) => newsEventSchema.strip().parse(e)));
                      setReview(w);
                      setConfirmed(false);
                    })
                  }
                >
                  Review for publication
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !selected}
                  onClick={() =>
                    void action(async () => {
                      setHistoryOffset(0);
                      setHistory(await newsHistory(weekStart, 0));
                    })
                  }
                >
                  Publication & draft history
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy || !selected}
                  onClick={() =>
                    void action(async () => {
                      choose(await reviewNewsWeek(weekStart));
                      weeks.reload();
                    })
                  }
                >
                  Refresh week
                </Button>
              </div>
            </CardContent>
          </Card>
          {review ? (
            <Card>
              <CardHeader>
                <CardTitle>Review and confirm publication</CardTitle>
                <CardDescription>
                  Version {review.version}. One authorized Admin can review and publish. Empty
                  schedules are valid.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <EventList events={review.events} />
                <Field orientation="horizontal">
                  <Checkbox
                    id="news-confirm"
                    checked={confirmed}
                    disabled={busy}
                    onCheckedChange={(v) => setConfirmed(v === true)}
                  />
                  <FieldLabel htmlFor="news-confirm">
                    I reviewed these exact UTC event times and blackout intervals.
                  </FieldLabel>
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="news-password">Admin password</FieldLabel>
                    <Input
                      id="news-password"
                      type="password"
                      autoComplete="current-password"
                      disabled={busy}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="news-totp">Authenticator code</FieldLabel>
                    <Input
                      id="news-totp"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      disabled={busy}
                      maxLength={6}
                      value={totp}
                      onChange={(e) => setTotp(e.target.value)}
                    />
                  </Field>
                </div>
                <Button
                  disabled={
                    busy ||
                    !confirmed ||
                    !password ||
                    !/^\d{6}$/.test(totp) ||
                    reason.trim().length < 3
                  }
                  onClick={() =>
                    void action(async () => {
                      const proof = await reauthenticateAdmin(
                        "NEWS_CALENDAR_PUBLISH",
                        password,
                        totp,
                      );
                      setPassword("");
                      setTotp("");
                      const w = await publishNewsWeek(
                        review.weekStart,
                        {
                          version: review.version,
                          contentHash: review.contentHash,
                          confirm: true,
                          reason,
                        },
                        proof,
                      );
                      choose(w);
                      weeks.reload();
                      upcoming.reload();
                      setMessage(
                        "Published UTC schedule. Existing due recovery obligations remain binding.",
                      );
                    })
                  }
                >
                  Confirm and publish version {review.version}
                </Button>
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>Schedule preview · UTC</CardTitle>
              <CardDescription>
                {!selected || dirty || selected.publishedVersion !== selected.version
                  ? "Draft preview. Save, review and publish to change active authority."
                  : "Published schedule. All HIGH blackouts are global."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <EventList events={newsBlackouts(events)} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Upcoming published events · UTC</CardTitle>
              <CardDescription>
                Next 100 scheduled events, including active blackout windows.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ResourcePanel
                loading={upcoming.loading}
                error={upcoming.error}
                onRetry={upcoming.reload}
              >
                <EventList events={upcoming.data ?? []} />
              </ResourcePanel>
            </CardContent>
          </Card>
          {history ? (
            <Card>
              <CardHeader>
                <CardTitle>Immutable history</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {history.length ? (
                  history.map((h) => (
                    <details key={h.id} className="rounded-md border border-border p-3 text-sm">
                      <summary className="cursor-pointer">
                        {h.action} · v{h.version} · {utc(h.created_at)}
                      </summary>
                      <p className="mt-2">
                        Actor {h.actor_id} · {h.reason}
                      </p>
                      <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all text-xs">
                        {JSON.stringify(h.evidence, null, 2)}
                      </pre>
                    </details>
                  ))
                ) : (
                  <p>No history entries.</p>
                )}
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={busy || historyOffset === 0}
                    onClick={() =>
                      void action(async () => {
                        const n = Math.max(0, historyOffset - 100);
                        setHistory(await newsHistory(weekStart, n));
                        setHistoryOffset(n);
                      })
                    }
                  >
                    Newer history
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy || history.length !== 100}
                    onClick={() =>
                      void action(async () => {
                        const n = historyOffset + 100;
                        setHistory(await newsHistory(weekStart, n));
                        setHistoryOffset(n);
                      })
                    }
                  >
                    Older history
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
