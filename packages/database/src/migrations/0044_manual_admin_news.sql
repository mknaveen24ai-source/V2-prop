CREATE TABLE "manual_news_audit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"week_start" timestamp with time zone NOT NULL,
	"version" bigint NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manual_news_control" (
	"authority" text PRIMARY KEY NOT NULL,
	"cutover_at" timestamp with time zone NOT NULL,
	CONSTRAINT "manual_news_only_authority" CHECK ("manual_news_control"."authority"='MANUAL_ADMIN')
);
--> statement-breakpoint
CREATE TABLE "manual_news_publications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"week_start" timestamp with time zone NOT NULL,
	"version" bigint NOT NULL,
	"events" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"publication_run_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manual_news_weeks" (
	"week_start" timestamp with time zone PRIMARY KEY NOT NULL,
	"version" bigint NOT NULL,
	"published_version" bigint,
	"events" jsonb NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "manual_news_monday_utc" CHECK (date_trunc('week',"manual_news_weeks"."week_start" AT TIME ZONE 'UTC')="manual_news_weeks"."week_start" AT TIME ZONE 'UTC'),
	CONSTRAINT "manual_news_versions" CHECK ("manual_news_weeks"."version">0 AND ("manual_news_weeks"."published_version" IS NULL OR "manual_news_weeks"."published_version"<="manual_news_weeks"."version"))
);
--> statement-breakpoint
ALTER TABLE "manual_news_audit" ADD CONSTRAINT "manual_news_audit_week_start_manual_news_weeks_week_start_fk" FOREIGN KEY ("week_start") REFERENCES "public"."manual_news_weeks"("week_start") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_news_audit" ADD CONSTRAINT "manual_news_audit_actor_id_admin_identities_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_news_publications" ADD CONSTRAINT "manual_news_publications_week_start_manual_news_weeks_week_start_fk" FOREIGN KEY ("week_start") REFERENCES "public"."manual_news_weeks"("week_start") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_news_publications" ADD CONSTRAINT "manual_news_publications_publication_run_id_calendar_sync_runs_id_fk" FOREIGN KEY ("publication_run_id") REFERENCES "public"."calendar_sync_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_news_publications" ADD CONSTRAINT "manual_news_publications_actor_id_admin_identities_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_news_weeks" ADD CONSTRAINT "manual_news_weeks_updated_by_admin_identities_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "manual_news_publication_version" ON "manual_news_publications" USING btree ("week_start","version");--> statement-breakpoint
CREATE UNIQUE INDEX "manual_news_publication_run" ON "manual_news_publications" USING btree ("publication_run_id");--> statement-breakpoint
-- Atomic provider cutover: both admission and discovery use these functions.
-- Publication takes only the exclusive calendar lock; financial writers retain
-- account-first -> shared-calendar ordering. No historical row is rewritten.
SELECT pg_advisory_xact_lock(hashtext('funded-news-calendar'));
--> statement-breakpoint
ALTER TABLE manual_news_control ADD COLUMN recovery_snapshot jsonb NOT NULL;
--> statement-breakpoint
INSERT INTO manual_news_control(authority,cutover_at,recovery_snapshot)
SELECT 'MANUAL_ADMIN',public.pipzora_risk_now(),jsonb_build_object(
 'positionIds',COALESCE((SELECT jsonb_agg(p.id::text) FROM positions p JOIN trading_accounts a ON a.id=p.trading_account_id WHERE a.purpose='FUNDED' AND p.status IN ('OPEN','CLOSING')),'[]'::jsonb),
 'orderIds',COALESCE((SELECT jsonb_agg(o.id::text) FROM orders o JOIN trading_accounts a ON a.id=o.trading_account_id WHERE a.purpose='FUNDED' AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')),'[]'::jsonb));
--> statement-breakpoint
ALTER TABLE manual_news_weeks ADD CONSTRAINT manual_news_published_pointer
 FOREIGN KEY(week_start,published_version) REFERENCES manual_news_publications(week_start,version) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION public.assert_manual_news_authority() RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.manual_news_control WHERE authority='MANUAL_ADMIN') THEN
   RAISE EXCEPTION 'NEWS_CALENDAR_UNAVAILABLE';
 END IF;
 IF EXISTS(SELECT 1 FROM public.manual_news_weeks w LEFT JOIN public.manual_news_publications p
   ON p.week_start=w.week_start AND p.version=w.published_version
   LEFT JOIN public.calendar_sync_runs s ON s.id=p.publication_run_id
   WHERE w.published_version IS NOT NULL AND (p.id IS NULL OR s.provider IS DISTINCT FROM 'MANUAL_ADMIN'
   OR s.verified IS DISTINCT FROM true OR s.finished_at IS DISTINCT FROM p.published_at)) THEN
   RAISE EXCEPTION 'NEWS_CALENDAR_UNAVAILABLE';
 END IF;
 IF EXISTS(SELECT 1 FROM public.economic_events e
   LEFT JOIN public.economic_event_revisions r ON r.event_id=e.id AND r.superseded_at IS NULL
   LEFT JOIN public.manual_news_publications p ON p.publication_run_id=r.publication_run_id
   WHERE e.provider='MANUAL_ADMIN' AND (r.id IS NULL OR p.id IS NULL
    OR e.source_payload_hash IS DISTINCT FROM r.source_payload_hash
    OR e.status IS DISTINCT FROM r.status OR e.scheduled_at IS DISTINCT FROM r.scheduled_at
    OR e.impact IS DISTINCT FROM r.evidence->>'impact'
    OR e.title IS DISTINCT FROM r.evidence->>'title' OR e.currency IS DISTINCT FROM r.evidence->>'currency')) THEN
   RAISE EXCEPTION 'NEWS_CALENDAR_UNAVAILABLE';
 END IF;
END $$;
--> statement-breakpoint
-- A supersession/cutover before window expiry freezes the actual exposure IDs
-- while the exclusive calendar fence excludes all exposure writers. No account
-- locks are acquired and no guessed/rounded boundary timestamps target trades.
CREATE FUNCTION public.funded_news_recovery_boundary(revision_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE provider_name text; ends timestamptz; superseded timestamptz; cutover timestamptz; boundary jsonb; matches bigint;
BEGIN
 SELECT e.provider,r.window_end,r.superseded_at INTO provider_name,ends,superseded
 FROM public.economic_event_revisions r JOIN public.economic_events e ON e.id=r.event_id WHERE r.id=revision_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_CALENDAR_UNAVAILABLE'; END IF;
 IF provider_name='FOREX_FACTORY' THEN
   SELECT cutover_at,recovery_snapshot INTO cutover,boundary FROM public.manual_news_control WHERE authority='MANUAL_ADMIN';
   IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_CALENDAR_UNAVAILABLE'; END IF;
   IF cutover>=ends THEN RETURN NULL; END IF;
 ELSIF superseded IS NOT NULL AND superseded<ends THEN
   SELECT count(*) INTO matches FROM public.manual_news_publications p JOIN public.calendar_sync_runs s ON s.id=p.publication_run_id
   WHERE s.evidence->'boundary'->'revisionIds' ? revision_id::text;
   IF matches<>1 THEN RAISE EXCEPTION 'NEWS_CALENDAR_UNAVAILABLE'; END IF;
   SELECT s.evidence->'boundary' INTO boundary FROM public.manual_news_publications p JOIN public.calendar_sync_runs s ON s.id=p.publication_run_id
   WHERE s.evidence->'boundary'->'revisionIds' ? revision_id::text;
 ELSE RETURN NULL;
 END IF;
 IF jsonb_typeof(boundary->'positionIds') IS DISTINCT FROM 'array' OR jsonb_typeof(boundary->'orderIds') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'NEWS_CALENDAR_UNAVAILABLE';
 END IF;
 RETURN boundary;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.funded_news_order_due(order_id uuid,revision_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH boundary AS MATERIALIZED(SELECT public.funded_news_recovery_boundary(revision_id) AS value)
 SELECT EXISTS(SELECT 1 FROM public.orders o JOIN public.economic_event_revisions r ON r.id=revision_id CROSS JOIN boundary b
 WHERE o.id=order_id AND o.status IN ('PENDING','ACCEPTED','TRIGGERED') AND
 CASE WHEN b.value IS NULL THEN o.created_at<r.window_end ELSE b.value->'orderIds' ? o.id::text END)
$$;
--> statement-breakpoint
CREATE FUNCTION public.funded_news_revision_position_due(position_id uuid,account_id uuid,revision_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH boundary AS MATERIALIZED(SELECT public.funded_news_recovery_boundary(revision_id) AS value)
 SELECT EXISTS(SELECT 1 FROM public.positions p JOIN public.economic_event_revisions r ON r.id=revision_id CROSS JOIN boundary b
 WHERE p.id=position_id AND p.trading_account_id=account_id AND p.status IN ('OPEN','CLOSING') AND
 CASE WHEN b.value IS NULL THEN public.funded_news_position_due(p.id,account_id,r.window_end)
 ELSE (b.value->'positionIds' ? p.id::text) OR EXISTS(SELECT 1 FROM public.trade_executions x
 WHERE x.position_id=p.id AND x.trading_account_id=account_id AND x.execution_type IN ('OPEN','PENDING_TRIGGER') AND b.value->'orderIds' ? x.order_id::text) END)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.funded_news_due_revisions(observed timestamptz)
RETURNS SETOF public.economic_event_revisions LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM public.assert_manual_news_authority();
 RETURN QUERY WITH due AS (
 SELECT r.* FROM public.economic_event_revisions r
 JOIN public.calendar_sync_runs s ON s.id=r.publication_run_id
 JOIN public.economic_events e ON e.id=r.event_id
 WHERE s.verified AND r.status='SCHEDULED' AND r.discovered_at=s.finished_at
 AND r.discovered_at<r.window_end AND r.discovered_at<=observed AND r.window_start<=observed
 AND (r.superseded_at IS NULL OR r.superseded_at>=GREATEST(r.window_start,r.discovered_at))
 AND (
   (e.provider='MANUAL_ADMIN' AND s.provider='MANUAL_ADMIN' AND r.evidence->>'impact'='HIGH'
    AND EXISTS(SELECT 1 FROM public.manual_news_publications p WHERE p.publication_run_id=s.id))
   OR (e.provider='FOREX_FACTORY' AND s.provider='FOREX_FACTORY' AND e.impact='HIGH'
    AND GREATEST(r.window_start,r.discovered_at)<=(SELECT cutover_at FROM public.manual_news_control WHERE authority='MANUAL_ADMIN'))
 )

 ) SELECT r.* FROM due r JOIN public.economic_events e ON e.id=r.event_id
 WHERE (
  -- Preserve the historical FF earliest-due identity.
  e.provider='FOREX_FACTORY' AND NOT EXISTS(SELECT 1 FROM due previous
   WHERE previous.event_id=r.event_id AND previous.scheduled_at=r.scheduled_at
   AND (previous.discovered_at,previous.publication_order)<(r.discovered_at,r.publication_order))
 ) OR (
  -- Continuous equivalent manual revisions share their earliest due identity.
  -- Withdrawal/rescheduling and return open a new operational interval, even
  -- with equal timestamps, so newly exposed targets cannot be hidden by an old
  -- interval's immutable boundary snapshot.
  e.provider='MANUAL_ADMIN' AND NOT EXISTS(SELECT 1 FROM due previous
   WHERE previous.event_id=r.event_id AND previous.scheduled_at=r.scheduled_at
   AND previous.superseded_at=r.discovered_at
   AND previous.publication_order=(SELECT max(prior.publication_order) FROM public.economic_event_revisions prior
    WHERE prior.event_id=r.event_id AND prior.publication_order<r.publication_order))
 ) ORDER BY r.event_id,r.scheduled_at,r.discovered_at,r.publication_order;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.funded_news_account_obligations(account_id uuid,observed timestamptz)
RETURNS SETOF public.economic_event_revisions LANGUAGE sql STABLE
SET search_path=pg_catalog,public AS $$
 SELECT r.* FROM public.funded_news_due_revisions(observed) r WHERE
 EXISTS(SELECT 1 FROM public.positions p WHERE p.trading_account_id=account_id
   AND public.funded_news_revision_position_due(p.id,account_id,r.id))
 OR EXISTS(SELECT 1 FROM public.orders o WHERE o.trading_account_id=account_id
   AND o.status IN ('PENDING','ACCEPTED','TRIGGERED') AND public.funded_news_order_due(o.id,r.id))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.funded_news_entry_code(account_id uuid) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE purpose_name text; observed timestamptz;
BEGIN
 SELECT purpose INTO purpose_name FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
 IF purpose_name IS DISTINCT FROM 'FUNDED' THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('funded-news-calendar'));
 PERFORM public.assert_manual_news_authority();
 observed:=public.pipzora_risk_now();
 IF EXISTS(SELECT 1 FROM public.economic_event_revisions r
   JOIN public.economic_events e ON e.id=r.event_id
   JOIN public.manual_news_publications p ON p.publication_run_id=r.publication_run_id
   WHERE e.provider='MANUAL_ADMIN' AND e.impact='HIGH' AND r.superseded_at IS NULL
   AND r.status='SCHEDULED' AND r.discovered_at<=observed AND r.window_start<=observed AND observed<r.window_end)
   THEN RETURN 'NEWS_RESTRICTED'; END IF;
 IF EXISTS(SELECT 1 FROM public.funded_news_restrictions WHERE trading_account_id=account_id AND state='LOCKED')
   OR EXISTS(SELECT 1 FROM public.funded_news_account_obligations(account_id,observed))
   THEN RETURN 'NEWS_LIQUIDATION_PENDING'; END IF;
 -- An absent week, including an explicitly published empty week, is nonblocking.
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.guard_manual_news_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 RAISE EXCEPTION 'NEWS_HISTORY_IMMUTABLE';
END $$;
--> statement-breakpoint
CREATE TRIGGER manual_news_publications_immutable BEFORE UPDATE OR DELETE ON manual_news_publications
 FOR EACH ROW EXECUTE FUNCTION public.guard_manual_news_immutable();
--> statement-breakpoint
CREATE TRIGGER manual_news_audit_immutable BEFORE UPDATE OR DELETE ON manual_news_audit
 FOR EACH ROW EXECUTE FUNCTION public.guard_manual_news_immutable();
--> statement-breakpoint
CREATE TRIGGER manual_news_control_immutable BEFORE UPDATE OR DELETE ON manual_news_control
 FOR EACH ROW EXECUTE FUNCTION public.guard_manual_news_immutable();
--> statement-breakpoint
CREATE TRIGGER forex_factory_events_historical BEFORE UPDATE OR DELETE ON economic_events
 FOR EACH ROW WHEN (OLD.provider='FOREX_FACTORY') EXECUTE FUNCTION public.guard_manual_news_immutable();
--> statement-breakpoint
CREATE FUNCTION public.guard_news_revision_history() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'NEWS_HISTORY_IMMUTABLE'; END IF;
 IF (to_jsonb(NEW)-'superseded_at') IS DISTINCT FROM (to_jsonb(OLD)-'superseded_at')
   OR OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
   OR EXISTS(SELECT 1 FROM public.economic_events WHERE id=OLD.event_id AND provider='FOREX_FACTORY')
 THEN RAISE EXCEPTION 'NEWS_HISTORY_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER news_revision_history BEFORE UPDATE OR DELETE ON economic_event_revisions
 FOR EACH ROW EXECUTE FUNCTION public.guard_news_revision_history();
--> statement-breakpoint
CREATE FUNCTION public.guard_external_news_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.provider='FOREX_FACTORY' THEN RAISE EXCEPTION 'NEWS_EXTERNAL_PROVIDER_RETIRED'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER external_news_insert_retired BEFORE INSERT ON economic_events
 FOR EACH ROW EXECUTE FUNCTION public.guard_external_news_insert();
--> statement-breakpoint
CREATE TRIGGER external_news_run_retired BEFORE INSERT ON calendar_sync_runs
 FOR EACH ROW EXECUTE FUNCTION public.guard_external_news_insert();
--> statement-breakpoint
CREATE TRIGGER calendar_runs_history BEFORE UPDATE OR DELETE ON calendar_sync_runs
 FOR EACH ROW EXECUTE FUNCTION public.guard_manual_news_immutable();
--> statement-breakpoint
CREATE TRIGGER calendar_authority_history BEFORE UPDATE OR DELETE ON calendar_authority
 FOR EACH ROW EXECUTE FUNCTION public.guard_manual_news_immutable();
--> statement-breakpoint
CREATE TRIGGER external_calendar_authority_retired BEFORE INSERT ON calendar_authority
 FOR EACH ROW EXECUTE FUNCTION public.guard_external_news_insert();

--> statement-breakpoint
CREATE FUNCTION public.guard_manual_news_event_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'NEWS_HISTORY_IMMUTABLE'; END IF;
 IF NEW.provider IS DISTINCT FROM OLD.provider OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id OR NEW.id IS DISTINCT FROM OLD.id THEN
   RAISE EXCEPTION 'NEWS_HISTORY_IMMUTABLE';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER manual_news_event_identity BEFORE UPDATE OR DELETE ON economic_events
 FOR EACH ROW WHEN (OLD.provider='MANUAL_ADMIN') EXECUTE FUNCTION public.guard_manual_news_event_identity();
