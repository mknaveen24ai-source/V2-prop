# FinanceCalendar feasibility gate

**Status: FINANCE_CALENDAR_COVERAGE_CONTRACT_UNVERIFIED. Activation blocked.**

The founder selected FinanceCalendar.com prospectively for FINANCE-CALENDAR-001. Bounded public GET observations on 16 October 2026 UTC did not establish the coverage and revision evidence required by NEWS-RULES-001. No FinanceCalendar adapter, provider cutover, runtime configuration, schema migration or dataset display is activated by this task. Existing Forex Factory source attribution remains accurate for the unchanged implementation and historical records; it does not establish that an operational feed is approved or available.

## Observed contract and limitations

The [official documentation](https://www.financecalendar.com/api/) describes public commercial use with visible attribution and date-range, impact and limit filters. The actual `/calendar` response is an object with `from`, `to`, `count`, `events` and `attribution`; the documented `/next` example is a different schema.

Six bounded `/calendar` GETs returned HTTP 200 JSON. The requested 16–24 October HIGH window returned four events; a repeat was byte-identical. The 1 October–31 December sample contained 189 events across all three impact levels. Four HIGH central-bank decisions had `all_day: true` and `time_utc: null`. No speech titles were observed in that sample; speech coverage is unverified, not proven absent globally.

Events contain canonical-looking occurrence URLs but no explicit stable ID, series ID, revision, publication timestamp or cancellation status. URL stability through a real reschedule is unverified. No cancellation or reschedule was observed. Titles and scheduled time cannot safely substitute for event identity.

`limit=2` returned two of the four events and reported `count: 2`, without a total, next cursor or truncation assertion. Fewer than 500 results does not establish complete coverage. A same-day filter for 18 October returned China GDP scheduled at `2026-10-19T02:00:00+00:00`; the event's separate `date` is 18 October. An inverted range returned HTTP 200 with zero events. These filters do not establish the Engine's exact UTC half-open coverage interval.

The responses supply server HTTP dates, not a dataset publication or revision watermark. The documented hourly update language does not guarantee schedule revisions inside 30 minutes; a short observation cannot measure revision latency. Local 15-minute polling and a fresh HTTP response cannot supply missing upstream evidence. Rate-limit exhaustion and server failures were not induced.

## Authority and recovery

The existing ingestion requires provider identity, explicit complete coverage and exact zoned interval boundaries before publication. PostgreSQL still requires verified coverage no older than 30 minutes using database time. An unverified FinanceCalendar response must never be relabelled as complete, used to withdraw missing events or published through the Forex Factory persistence path.

Funded rules remain global across instruments: `[T−3 minutes,T+3 minutes)` UTC; cancel working entries, close positions only at genuine executable prices, reconcile durably and block entries until safe. Calendar failure alone does not initiate liquidation. Evaluations remain news-exempt. Original-principal funded 2% static loss, UTC fences, purchased snapshots, billing, Friday close, KYC, payment, affiliate and journal authorities are unchanged.

The RC1 due-obligation guarantee remains: a revision after an already-due window cannot erase cancellation/closure work. A future provider cutover must retain historical provider identity and outstanding revision/intent lineage, fence exposure atomically, and prove the same approved provider/schema across Worker, database and Engine. A forward-only migration after 0043 may be designed only after the provider contract is reconciled. This task adds none.

## Conditions before any activation

Obtain independently reviewable completeness for a specified UTC interval, stable occurrence identity across revisions, explicit cancellation semantics, HIGH speech coverage with reliable timestamps, and measured schedule-update latency consistent with the frozen policy. Quarantine all-day or ambiguous events without inventing midnight or speech durations. Re-run the full FinanceCalendar matrix and the missed-blackout/reschedule/EURGBP RC1 regression using truthful FinanceCalendar publication evidence.

When displaying provider data after an approved implementation, show [Economic calendar data: FinanceCalendar.com](https://www.financecalendar.com/) near the data and in visible Credits/About as applicable. No provider data is displayed by this blocked task. Commercial terms and attribution were inspected; they do not supply trading coverage proof or Forex Factory red-folder equivalence.

Local raw response fixtures, redacted headers, request timestamps and assessment are preserved outside Git at `/home/prime24/prop-venturas-finance-calendar-f09-001-evidence`. F09 test-selection restoration is independent of this provider block. No production or remote-CI success is implied.
