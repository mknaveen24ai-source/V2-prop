-- P-01 / D-23: the admin accounts that review, approve and pay out a payout must be
-- different. All admins keep the same permissions; the database refuses one account
-- performing two duties on the same payout, whichever writer or SQL path is used.
--   reviewer  = ADMIN actor of the UNDER_REVIEW event
--   approver  = ADMIN actor of the APPROVED event (must differ from the reviewer)
--   processor = ADMIN actor of the PROCESSING event (must differ from reviewer and approver)
--   payer     = ADMIN actor of the PAID event (must differ from reviewer and approver)
-- The processor may also be the payer: both are the person executing the transfer.
CREATE FUNCTION public.assert_payout_separation_of_duties(target_payout uuid, target_status text)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  reviewers uuid[];
  approvers uuid[];
  executors uuid[];
BEGIN
  IF target_status NOT IN ('APPROVED', 'PROCESSING', 'PAID') THEN
    RETURN;
  END IF;
  -- Every duty event must name an existing admin account; system or trader actors cannot
  -- stand in for a reviewing, approving or paying admin.
  IF EXISTS (
    SELECT 1 FROM payout_status_events e
     WHERE e.payout_id = target_payout
       AND e.to_status IN ('UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID')
       AND (e.actor_type <> 'ADMIN' OR e.actor_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM admin_identities a WHERE a.id = e.actor_id))
  ) THEN
    RAISE EXCEPTION 'PAYOUT_SEPARATION_OF_DUTIES: duty events require an admin account'
      USING ERRCODE = '23514';
  END IF;
  SELECT
    coalesce(array_agg(DISTINCT actor_id) FILTER (WHERE to_status = 'UNDER_REVIEW'), '{}'),
    coalesce(array_agg(DISTINCT actor_id) FILTER (WHERE to_status = 'APPROVED'), '{}'),
    coalesce(array_agg(DISTINCT actor_id) FILTER (WHERE to_status IN ('PROCESSING', 'PAID')), '{}')
    INTO reviewers, approvers, executors
    FROM payout_status_events
   WHERE payout_id = target_payout;
  IF cardinality(reviewers) = 0 OR cardinality(approvers) = 0 OR reviewers && approvers THEN
    RAISE EXCEPTION 'PAYOUT_SEPARATION_OF_DUTIES: approver must differ from reviewer'
      USING ERRCODE = '23514';
  END IF;
  IF target_status <> 'APPROVED'
     AND (cardinality(executors) = 0 OR executors && reviewers OR executors && approvers) THEN
    RAISE EXCEPTION 'PAYOUT_SEPARATION_OF_DUTIES: payer must differ from reviewer and approver'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
--> statement-breakpoint
-- Any status write reaching a duty state is checked at commit, after the writer has appended
-- its event; a direct UPDATE/INSERT without a valid event chain is rejected.
CREATE FUNCTION public.payout_requests_separation_of_duties()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.assert_payout_separation_of_duties(NEW.id, NEW.status);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payout_requests_separation_of_duties
  AFTER INSERT OR UPDATE OF status ON payout_requests
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.status IN ('APPROVED', 'PROCESSING', 'PAID'))
  EXECUTE FUNCTION public.payout_requests_separation_of_duties();
--> statement-breakpoint
-- The event log is the duty evidence: it is append-only, and a new duty event is checked
-- against the payout's whole history immediately.
CREATE FUNCTION public.payout_status_events_separation_of_duties()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'PAYOUT_STATUS_EVENTS_IMMUTABLE: payout status events are append-only'
      USING ERRCODE = '23514';
  END IF;
  PERFORM public.assert_payout_separation_of_duties(NEW.payout_id, NEW.to_status);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER payout_status_events_separation_of_duties
  AFTER INSERT OR UPDATE OR DELETE ON payout_status_events
  FOR EACH ROW EXECUTE FUNCTION public.payout_status_events_separation_of_duties();
