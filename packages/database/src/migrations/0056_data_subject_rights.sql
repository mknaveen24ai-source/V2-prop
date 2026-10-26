-- L-02 / G-02 (D-11, D-33, D-46): data-subject rights. Forward-only. Adds the export and erasure
-- request tables, the ERASED user status, and ONE controlled anonymisation path for the
-- immutable, personally identifiable evidence tables.
--
-- Erasure never touches financial records. It pseudonymises the person (the users row keeps its
-- id and display number, so ledger entries, balance mutations, trades, payouts, orders and
-- payments still point at a valid but anonymous user) and blanks the free text and network
-- identifiers that sit in append-only evidence tables. Payout destinations, KYC documents and
-- the ledger stay for their retention periods (7 years financial, 5 years KYC after closure).
--
-- Controlled anonymise (D-33): the immutable tables stay immutable. Their guards accept exactly
-- one kind of UPDATE: while public.erase_data_subject() runs for an APPROVED erasure request, a
-- row that belongs to THAT request's user may have named columns set to a blank value. The
-- function marks the transaction with the setting pipzora.subject_erasure_id; every guard binds
-- that setting to an approved request of the row's own user through public.subject_erasure_allows
-- (a well-formed uuid that names no approved request unlocks nothing). DELETE, any other column,
-- and any non-blank value stay refused with the same AUDIT_EVIDENCE_IMMUTABLE message as before.

-- 1. A closed (erased) account has its own status; nothing resurrects it.
ALTER TABLE "users" DROP CONSTRAINT "users_status_check";
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_status_check" CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'ERASED'));
--> statement-breakpoint

-- 2. DSAR export requests (D-46): asynchronous, one in flight per trader, encrypted at rest,
-- downloadable by the owner only until expires_at (at most 7 days after it is ready). The file
-- name is random and holds nothing about the person.
CREATE TABLE "data_export_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"processing_started_at" timestamp with time zone,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"storage_file_name" text,
	"encrypted_size_bytes" bigint,
	"encrypted_sha256" text,
	"encryption_key_id" text,
	"failure_code" text,
	"file_deleted_at" timestamp with time zone,
	"download_count" integer DEFAULT 0 NOT NULL,
	"last_downloaded_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "data_export_requests_status_check" CHECK ("status" IN ('REQUESTED', 'PROCESSING', 'READY', 'EXPIRED', 'FAILED')),
	CONSTRAINT "data_export_requests_attempts_check" CHECK ("attempt_count" >= 0 AND "download_count" >= 0),
	CONSTRAINT "data_export_requests_file_name_check" CHECK ("storage_file_name" IS NULL OR "storage_file_name" ~ '^[0-9a-f]{32}\.zip\.enc$'),
	CONSTRAINT "data_export_requests_sha_check" CHECK ("encrypted_sha256" IS NULL OR "encrypted_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "data_export_requests_size_check" CHECK ("encrypted_size_bytes" IS NULL OR "encrypted_size_bytes" > 0),
	CONSTRAINT "data_export_requests_ready_check" CHECK (
		("status" IN ('READY', 'EXPIRED') AND "ready_at" IS NOT NULL AND "expires_at" IS NOT NULL
			AND "storage_file_name" IS NOT NULL AND "encrypted_size_bytes" IS NOT NULL
			AND "encrypted_sha256" IS NOT NULL AND "encryption_key_id" IS NOT NULL)
		OR ("status" NOT IN ('READY', 'EXPIRED') AND "ready_at" IS NULL AND "expires_at" IS NULL)),
	CONSTRAINT "data_export_requests_lifetime_check" CHECK (
		"expires_at" IS NULL OR ("expires_at" > "ready_at" AND "expires_at" <= "ready_at" + interval '7 days')),
	CONSTRAINT "data_export_requests_failed_check" CHECK (("status" = 'FAILED') = ("failure_code" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "data_export_requests" ADD CONSTRAINT "data_export_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "data_export_requests_one_in_flight_unique" ON "data_export_requests" USING btree ("user_id") WHERE "status" IN ('REQUESTED', 'PROCESSING');
--> statement-breakpoint
CREATE INDEX "data_export_requests_user_idx" ON "data_export_requests" USING btree ("user_id", "requested_at" DESC);
--> statement-breakpoint
CREATE INDEX "data_export_requests_due_idx" ON "data_export_requests" USING btree ("status", "requested_at", "expires_at");
--> statement-breakpoint

-- 3. Erasure requests (D-11, D-33): a trader or an admin asks, a DIFFERENT admin with
-- PRIVACY_MANAGE approves or rejects with a reason, and the approved request is executed by
-- public.erase_data_subject(). Retention dates are fixed at completion; the KYC retention job
-- stamps kyc_files_deleted_at after it deleted the documents.
CREATE TABLE "data_erasure_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"requested_by_admin_id" uuid,
	"request_note" text,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"reviewed_by_admin_id" uuid,
	"review_reason" text,
	"reviewed_at" timestamp with time zone,
	"executed_by_admin_id" uuid,
	"completed_at" timestamp with time zone,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"financial_retention_until" date,
	"kyc_retention_until" date,
	"kyc_files_deleted_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "data_erasure_requests_requested_by_check" CHECK (
		("requested_by" = 'TRADER' AND "requested_by_admin_id" IS NULL)
		OR ("requested_by" = 'ADMIN' AND "requested_by_admin_id" IS NOT NULL)),
	CONSTRAINT "data_erasure_requests_status_check" CHECK ("status" IN ('REQUESTED', 'APPROVED', 'REJECTED', 'COMPLETED')),
	CONSTRAINT "data_erasure_requests_note_check" CHECK ("request_note" IS NULL OR length("request_note") <= 2000),
	CONSTRAINT "data_erasure_requests_summary_check" CHECK (jsonb_typeof("summary") = 'object'),
	CONSTRAINT "data_erasure_requests_review_check" CHECK (
		("status" = 'REQUESTED' AND "reviewed_by_admin_id" IS NULL AND "review_reason" IS NULL AND "reviewed_at" IS NULL)
		OR ("status" IN ('APPROVED', 'REJECTED', 'COMPLETED') AND "reviewed_by_admin_id" IS NOT NULL
			AND length("review_reason") BETWEEN 20 AND 4000 AND "reviewed_at" IS NOT NULL)),
	CONSTRAINT "data_erasure_requests_separation_check" CHECK (
		"requested_by_admin_id" IS NULL OR "reviewed_by_admin_id" IS NULL OR "requested_by_admin_id" <> "reviewed_by_admin_id"),
	CONSTRAINT "data_erasure_requests_completion_check" CHECK (
		("status" = 'COMPLETED' AND "executed_by_admin_id" IS NOT NULL AND "completed_at" IS NOT NULL
			AND "financial_retention_until" IS NOT NULL AND "kyc_retention_until" IS NOT NULL)
		OR ("status" <> 'COMPLETED' AND "executed_by_admin_id" IS NULL AND "completed_at" IS NULL
			AND "financial_retention_until" IS NULL AND "kyc_retention_until" IS NULL
			AND "kyc_files_deleted_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "data_erasure_requests" ADD CONSTRAINT "data_erasure_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "data_erasure_requests" ADD CONSTRAINT "data_erasure_requests_requested_by_admin_id_fk" FOREIGN KEY ("requested_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "data_erasure_requests" ADD CONSTRAINT "data_erasure_requests_reviewed_by_admin_id_fk" FOREIGN KEY ("reviewed_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "data_erasure_requests" ADD CONSTRAINT "data_erasure_requests_executed_by_admin_id_fk" FOREIGN KEY ("executed_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "data_erasure_requests_one_open_unique" ON "data_erasure_requests" USING btree ("user_id") WHERE "status" IN ('REQUESTED', 'APPROVED');
--> statement-breakpoint
CREATE INDEX "data_erasure_requests_status_idx" ON "data_erasure_requests" USING btree ("status", "requested_at" DESC);
--> statement-breakpoint
CREATE INDEX "data_erasure_requests_retention_idx" ON "data_erasure_requests" USING btree ("kyc_retention_until") WHERE "status" = 'COMPLETED' AND "kyc_files_deleted_at" IS NULL;
--> statement-breakpoint

-- 4. Which user, if any, the running erasure is for. The setting alone unlocks nothing: it must
-- name an APPROVED request, and only that request's user is the data subject.
CREATE FUNCTION public.current_erasure_subject() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT request.user_id
    FROM public.data_erasure_requests request
   WHERE request.status = 'APPROVED'
     AND request.id::text = nullif(current_setting('pipzora.subject_erasure_id', true), '')
$$;
--> statement-breakpoint
-- Guards run as the writing role and call this, so it keeps the default EXECUTE for PUBLIC: it
-- only answers a boolean about the caller's own transaction setting.
CREATE FUNCTION public.subject_erasure_allows(target_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT target_user IS NOT NULL AND public.current_erasure_subject() IS NOT DISTINCT FROM target_user
$$;
--> statement-breakpoint

-- 5. B's policy_acceptances guard (0054), re-created with its exact body except that the erasure
-- setting must now name an approved erasure request of the acceptance's own user. Only
-- ip -> NULL and user_agent -> NULL remain allowed.
CREATE OR REPLACE FUNCTION public.guard_policy_acceptance() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  erasure text := nullif(current_setting('pipzora.subject_erasure_id', true), '');
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'POLICY_ACCEPTANCE_IMMUTABLE: acceptance evidence is never deleted' USING ERRCODE = '23514';
  END IF;
  -- Only the data-subject erasure workflow may change a row, and only to clear ip / user_agent.
  IF NOT public.subject_erasure_allows(OLD.user_id) THEN
    RAISE EXCEPTION 'POLICY_ACCEPTANCE_IMMUTABLE: acceptance evidence is append-only' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.document_type IS DISTINCT FROM OLD.document_type
     OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
     OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
     OR NEW.context IS DISTINCT FROM OLD.context
     OR NEW.ip IS NOT NULL OR NEW.user_agent IS NOT NULL THEN
    RAISE EXCEPTION 'POLICY_ACCEPTANCE_IMMUTABLE: erasure may only clear ip and user_agent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- 6. Pure helpers of the column-whitelisting guard.
-- Free-text keys whose string values are replaced in jsonb evidence of an erased person. The
-- structure (keys, actions, ids, amounts) stays.
CREATE FUNCTION public.erasure_scrub_json(value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE
  free_text_keys constant text[] := ARRAY[
    'reason', 'internalreason', 'internal_reason', 'customersafereason', 'customer_safe_reason',
    'decisionreason', 'decision_reason', 'requiredcorrections', 'required_corrections', 'summary',
    'note', 'notes', 'message', 'body', 'description', 'comment', 'subject', 'title', 'email',
    'emailoriginal', 'emailnormalized', 'email_original', 'email_normalized', 'firstname',
    'lastname', 'first_name', 'last_name', 'name', 'fullname', 'phone', 'address',
    'dateofbirth', 'date_of_birth', 'wallet', 'walletaddress', 'wallet_address', 'ip',
    'useragent', 'user_agent'];
  result jsonb;
BEGIN
  IF value IS NULL THEN RETURN NULL; END IF;
  IF jsonb_typeof(value) = 'object' THEN
    SELECT COALESCE(jsonb_object_agg(entry.key,
             CASE WHEN lower(entry.key) = ANY (free_text_keys) AND jsonb_typeof(entry.value) <> 'null'
                  THEN '"[erased]"'::jsonb
                  ELSE public.erasure_scrub_json(entry.value) END), '{}'::jsonb)
      INTO result FROM jsonb_each(value) AS entry;
    RETURN result;
  END IF;
  IF jsonb_typeof(value) = 'array' THEN
    SELECT COALESCE(jsonb_agg(public.erasure_scrub_json(element.item) ORDER BY element.ordinal), '[]'::jsonb)
      INTO result FROM jsonb_array_elements(value) WITH ORDINALITY AS element(item, ordinal);
    RETURN result;
  END IF;
  RETURN value;
END $$;
--> statement-breakpoint
-- What "blank" means for a whitelisted column: nothing but these constants.
CREATE FUNCTION public.erasure_blank_value(new_value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT new_value = 'null'::jsonb OR new_value = '"[erased]"'::jsonb
      OR new_value = '[]'::jsonb OR new_value = '{"erased": true}'::jsonb
$$;
--> statement-breakpoint
-- Does this evidence row belong to the data subject? One definition for the guard and the
-- erasure function. Unknown tables belong to nobody.
CREATE FUNCTION public.erasure_row_belongs_to(source_table text, row_data jsonb, data_subject uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  target text;
  target_id uuid;
BEGIN
  IF source_table = 'security_events' THEN
    RETURN row_data ->> 'principal_type' = 'TRADER' AND row_data ->> 'principal_id' = data_subject::text;
  ELSIF source_table = 'kyc_reviews' THEN
    RETURN EXISTS (SELECT 1 FROM public.kyc_cases
                    WHERE id = (row_data ->> 'kyc_case_id')::uuid AND user_id = data_subject);
  ELSIF source_table IN ('ticket_status_events', 'ticket_assignments') THEN
    RETURN EXISTS (SELECT 1 FROM public.support_tickets
                    WHERE id = (row_data ->> 'ticket_id')::uuid AND user_id = data_subject);
  ELSIF source_table = 'admin_audit_events' THEN
    target := row_data ->> 'target_id';
    IF target = data_subject::text THEN RETURN true; END IF;
    IF target IS NOT NULL AND target ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      target_id := target::uuid;
      IF EXISTS (SELECT 1 FROM public.kyc_cases WHERE id = target_id AND user_id = data_subject)
         OR EXISTS (SELECT 1 FROM public.support_tickets WHERE id = target_id AND user_id = data_subject)
         OR EXISTS (SELECT 1 FROM public.payout_requests WHERE id = target_id AND user_id = data_subject)
         OR EXISTS (SELECT 1 FROM public.trading_accounts WHERE id = target_id AND user_id = data_subject)
         OR EXISTS (SELECT 1 FROM public.funded_accounts WHERE id = target_id AND user_id = data_subject)
         OR EXISTS (SELECT 1 FROM public.challenges WHERE id = target_id AND user_id = data_subject)
         OR EXISTS (SELECT 1 FROM public.payments WHERE id = target_id AND user_id = data_subject)
         OR EXISTS (SELECT 1 FROM public.risk_flags WHERE id = target_id AND subject_user_id = data_subject)
      THEN RETURN true; END IF;
    END IF;
    -- Review L-3: ownership is structured, never a text search. A row that merely LISTS the subject
    -- (a flag about another trader with this one as a related user) belongs to that other trader
    -- and keeps its reasons. Only rows that name the subject in a dedicated field are theirs.
    RETURN coalesce(row_data #>> '{before,userId}' = data_subject::text, false)
        OR coalesce(row_data #>> '{after,userId}' = data_subject::text, false)
        OR coalesce(row_data #>> '{before,subjectUserId}' = data_subject::text, false)
        OR coalesce(row_data #>> '{after,subjectUserId}' = data_subject::text, false);
  END IF;
  RETURN false;
END $$;
--> statement-breakpoint

-- 7. The column-whitelisting guard that replaces the blanket guard_append_only_audit on the
-- evidence tables that hold personal data. Trigger arguments are 'column:mode' pairs:
--   blank  the column may only be set to a blank constant (NULL, '[erased]', [], {"erased": true})
--   scrub  the jsonb column may only become erasure_scrub_json(old value)
-- Everything else, DELETE, and any UPDATE outside an approved erasure of the row's own user keep
-- failing with the original AUDIT_EVIDENCE_IMMUTABLE message.
CREATE FUNCTION public.guard_erasable_audit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  data_subject uuid := public.current_erasure_subject();
  old_row jsonb;
  new_row jsonb;
  changed text;
  spec text;
  mode text;
BEGIN
  IF TG_OP <> 'UPDATE' OR data_subject IS NULL
     OR public.erasure_row_belongs_to(TG_TABLE_NAME, to_jsonb(OLD), data_subject) IS NOT TRUE THEN
    RAISE EXCEPTION 'AUDIT_EVIDENCE_IMMUTABLE: % is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  old_row := to_jsonb(OLD);
  new_row := to_jsonb(NEW);
  FOR changed IN
    SELECT entry.key FROM jsonb_each(new_row) AS entry WHERE old_row -> entry.key IS DISTINCT FROM entry.value
  LOOP
    mode := NULL;
    FOREACH spec IN ARRAY TG_ARGV LOOP
      IF split_part(spec, ':', 1) = changed THEN mode := split_part(spec, ':', 2); END IF;
    END LOOP;
    IF mode IS NULL
       OR (mode = 'blank' AND NOT public.erasure_blank_value(new_row -> changed))
       OR (mode = 'scrub' AND new_row -> changed IS DISTINCT FROM public.erasure_scrub_json(old_row -> changed)) THEN
      RAISE EXCEPTION 'AUDIT_EVIDENCE_IMMUTABLE: % erasure may only blank its free-text columns', TG_TABLE_NAME USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_erasable_audit() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER "security_events_immutable" ON public.security_events;
--> statement-breakpoint
CREATE TRIGGER security_events_immutable BEFORE UPDATE OR DELETE ON public.security_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_erasable_audit('ip:blank', 'device_id:blank', 'user_agent:blank', 'metadata:blank');
--> statement-breakpoint
DROP TRIGGER "kyc_reviews_immutable" ON public.kyc_reviews;
--> statement-breakpoint
CREATE TRIGGER kyc_reviews_immutable BEFORE UPDATE OR DELETE ON public.kyc_reviews
  FOR EACH ROW EXECUTE FUNCTION public.guard_erasable_audit('reason:blank', 'customer_safe_reason:blank', 'required_corrections:blank');
--> statement-breakpoint
DROP TRIGGER "ticket_status_events_immutable" ON public.ticket_status_events;
--> statement-breakpoint
CREATE TRIGGER ticket_status_events_immutable BEFORE UPDATE OR DELETE ON public.ticket_status_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_erasable_audit('reason:blank');
--> statement-breakpoint
DROP TRIGGER "ticket_assignments_immutable" ON public.ticket_assignments;
--> statement-breakpoint
CREATE TRIGGER ticket_assignments_immutable BEFORE UPDATE OR DELETE ON public.ticket_assignments
  FOR EACH ROW EXECUTE FUNCTION public.guard_erasable_audit('reason:blank');
--> statement-breakpoint
DROP TRIGGER "admin_audit_events_immutable" ON public.admin_audit_events;
--> statement-breakpoint
CREATE TRIGGER admin_audit_events_immutable BEFORE UPDATE OR DELETE ON public.admin_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_erasable_audit('before:scrub', 'after:scrub');
--> statement-breakpoint

-- 8. An erased account is never restored, and only the erasure function may erase one.
CREATE FUNCTION public.guard_user_erasure() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = 'ERASED' AND NEW.status <> 'ERASED' THEN
    RAISE EXCEPTION 'PRIVACY_USER_ERASED: an erased account is never restored' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'ERASED' AND OLD.status <> 'ERASED' AND NOT public.subject_erasure_allows(OLD.id) THEN
    RAISE EXCEPTION 'PRIVACY_USER_ERASED: only an approved data-subject erasure may erase an account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER users_erasure_guard BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_erasure();
--> statement-breakpoint

-- 9. Request tables: nothing is deleted; a request moves forward only; COMPLETED is reached only
-- by the erasure function (it runs under the matching setting); a completed request changes only
-- when the KYC retention job stamps kyc_files_deleted_at once.
CREATE FUNCTION public.guard_data_erasure_request() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_IMMUTABLE: erasure requests are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_by_admin_id IS DISTINCT FROM OLD.requested_by_admin_id
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_IMMUTABLE: who asked, for whom and when never change' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'COMPLETED' THEN
    IF OLD.kyc_files_deleted_at IS NOT NULL
       OR (to_jsonb(NEW) - 'kyc_files_deleted_at' - 'updated_at' - 'version')
          IS DISTINCT FROM (to_jsonb(OLD) - 'kyc_files_deleted_at' - 'updated_at' - 'version') THEN
      RAISE EXCEPTION 'PRIVACY_ERASURE_IMMUTABLE: a completed erasure never changes' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'REJECTED' THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_IMMUTABLE: a rejected erasure request never changes' USING ERRCODE = '23514';
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND NOT (
      (OLD.status = 'REQUESTED' AND NEW.status IN ('APPROVED', 'REJECTED'))
      OR (OLD.status = 'APPROVED' AND NEW.status = 'COMPLETED'
          AND public.subject_erasure_allows(OLD.user_id))) THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_IMMUTABLE: invalid erasure status change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER data_erasure_requests_guard BEFORE UPDATE OR DELETE ON public.data_erasure_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_data_erasure_request();
--> statement-breakpoint

-- 10. The erasure. SECURITY DEFINER, pinned search_path, EXECUTE not granted to PUBLIC: only the
-- role that owns the schema (the API's migration/runtime role) may call it. Refuses unless the
-- request is APPROVED for exactly this user, and leaves open payouts and open trading alone by
-- refusing. Returns counts per table, never values.
CREATE FUNCTION public.erase_data_subject(target_user uuid, erasure_request uuid, executing_admin uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  request public.data_erasure_requests%ROWTYPE;
  admin_role text;
  stamp timestamptz := clock_timestamp();
  erased_email text := 'erased-' || replace(target_user::text, '-', '') || '@erased.invalid';
  counts jsonb := '{}'::jsonb;
  affected bigint;
BEGIN
  SELECT * INTO request FROM public.data_erasure_requests WHERE id = erasure_request FOR UPDATE;
  IF NOT FOUND OR request.user_id <> target_user THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_NOT_FOUND: no such erasure request for this user' USING ERRCODE = '23514';
  END IF;
  IF request.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_NOT_APPROVED: the erasure request is not approved' USING ERRCODE = '23514';
  END IF;
  SELECT role INTO admin_role FROM public.admin_identities WHERE id = executing_admin;
  IF admin_role IS NULL THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_ADMIN_UNKNOWN: the executing admin does not exist' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.users WHERE id = target_user AND status <> 'ERASED' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_NOT_FOUND: the account does not exist or is already erased' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payout_requests
              WHERE user_id = target_user AND status IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING')) THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_PAYOUT_OPEN: finish or cancel the open payout first' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.positions open_position
               JOIN public.trading_accounts account ON account.id = open_position.trading_account_id
              WHERE account.user_id = target_user AND open_position.status IN ('OPEN', 'CLOSING'))
     OR EXISTS (SELECT 1 FROM public.orders working_order
                  JOIN public.trading_accounts account ON account.id = working_order.trading_account_id
                 WHERE account.user_id = target_user AND working_order.status IN ('PENDING', 'ACCEPTED', 'TRIGGERED')) THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_OPEN_TRADING: close open positions and working orders first' USING ERRCODE = '23514';
  END IF;
  -- D-54: an OPEN risk flag naming the person (as subject or related user) blocks erasure until an
  -- admin clears or confirms it; erasing would delete the linkage signals the investigation needs.
  IF EXISTS (SELECT 1 FROM public.risk_flags
              WHERE status = 'OPEN' AND (subject_user_id = target_user OR target_user = ANY (related_user_ids))) THEN
    RAISE EXCEPTION 'PRIVACY_ERASURE_RISK_FLAG_OPEN: clear or confirm the open risk flags first' USING ERRCODE = '23514';
  END IF;

  -- From here on the guards recognise the data subject.
  PERFORM set_config('pipzora.subject_erasure_id', erasure_request::text, true);

  UPDATE public.trader_sessions
     SET revoked_at = coalesce(revoked_at, stamp), revoke_reason = coalesce(revoke_reason, 'ACCOUNT_ERASED'),
         device_id = NULL, created_ip = NULL, last_ip = NULL, user_agent = NULL,
         approx_country = NULL, approx_region = NULL, version = version + 1
   WHERE user_id = target_user;
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('trader_sessions', affected);

  DELETE FROM public.trader_credentials WHERE user_id = target_user;
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('trader_credentials', affected);
  DELETE FROM public.email_verification_tokens WHERE user_id = target_user;
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('email_verification_tokens', affected);
  DELETE FROM public.password_reset_tokens WHERE user_id = target_user;
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('password_reset_tokens', affected);

  UPDATE public.trader_profiles
     SET first_name = '[erased]', last_name = '[erased]', country_code = 'ZZ', phone_encrypted = NULL,
         marketing_consent = false, updated_at = stamp
   WHERE user_id = target_user;
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('trader_profiles', affected);

  -- The queued auth e-mails carry the address (encrypted) and a one-time secret.
  UPDATE public.outbox_messages SET payload = payload - 'encryptedMessage'
   WHERE aggregate_type = 'User' AND aggregate_id = target_user AND payload ? 'encryptedMessage';
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('outbox_messages', affected);

  DELETE FROM public.identity_signals WHERE user_id = target_user;
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('identity_signals', affected);

  UPDATE public.support_messages SET body = '[erased]'
   WHERE ticket_id IN (SELECT id FROM public.support_tickets WHERE user_id = target_user)
     AND body <> '[erased]';
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('support_messages', affected);
  UPDATE public.support_escalations
     SET reason = '[erased]', summary = '[erased]',
         resolution = CASE WHEN resolution IS NULL THEN NULL ELSE '[erased]' END
   WHERE ticket_id IN (SELECT id FROM public.support_tickets WHERE user_id = target_user)
     AND (reason <> '[erased]' OR summary <> '[erased]'
          OR (resolution IS NOT NULL AND resolution <> '[erased]'));
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('support_escalations', affected);
  UPDATE public.support_tickets SET subject = '[erased]'
   WHERE user_id = target_user AND subject <> '[erased]';
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('support_tickets', affected);

  -- Immutable evidence: only the whitelisted columns, only to blank values (see the guards).
  UPDATE public.ticket_status_events SET reason = '[erased]'
   WHERE ticket_id IN (SELECT id FROM public.support_tickets WHERE user_id = target_user)
     AND reason IS NOT NULL AND reason <> '[erased]';
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('ticket_status_events', affected);
  UPDATE public.ticket_assignments SET reason = '[erased]'
   WHERE ticket_id IN (SELECT id FROM public.support_tickets WHERE user_id = target_user)
     AND reason IS NOT NULL AND reason <> '[erased]';
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('ticket_assignments', affected);
  UPDATE public.kyc_reviews
     SET reason = '[erased]',
         customer_safe_reason = CASE WHEN customer_safe_reason IS NULL THEN NULL ELSE '[erased]' END,
         required_corrections = '[]'::jsonb
   WHERE kyc_case_id IN (SELECT id FROM public.kyc_cases WHERE user_id = target_user)
     AND (reason <> '[erased]' OR required_corrections <> '[]'::jsonb
          OR (customer_safe_reason IS NOT NULL AND customer_safe_reason <> '[erased]'));
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('kyc_reviews', affected);
  UPDATE public.security_events
     SET ip = NULL, device_id = NULL, user_agent = NULL, metadata = '{"erased": true}'::jsonb
   WHERE principal_type = 'TRADER' AND principal_id = target_user
     AND (ip IS NOT NULL OR device_id IS NOT NULL OR user_agent IS NOT NULL
          OR metadata <> '{"erased": true}'::jsonb);
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('security_events', affected);
  UPDATE public.policy_acceptances SET ip = NULL, user_agent = NULL
   WHERE user_id = target_user AND (ip IS NOT NULL OR user_agent IS NOT NULL);
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('policy_acceptances', affected);
  UPDATE public.admin_audit_events audit
     SET "before" = public.erasure_scrub_json(audit."before"), "after" = public.erasure_scrub_json(audit."after")
   WHERE public.erasure_row_belongs_to('admin_audit_events', to_jsonb(audit), target_user)
     AND (audit."before" IS DISTINCT FROM public.erasure_scrub_json(audit."before")
          OR audit."after" IS DISTINCT FROM public.erasure_scrub_json(audit."after"));
  GET DIAGNOSTICS affected = ROW_COUNT;
  counts := counts || jsonb_build_object('admin_audit_events', affected);

  -- The person itself, last among the data: the pseudonymous id and display number stay.
  UPDATE public.users
     SET email_normalized = erased_email, email_original = erased_email, email_verified_at = NULL,
         status = 'ERASED', token_version = token_version + 1, updated_at = stamp, version = version + 1
   WHERE id = target_user;
  counts := counts || jsonb_build_object('users', 1);

  UPDATE public.data_erasure_requests
     SET status = 'COMPLETED', executed_by_admin_id = executing_admin, completed_at = stamp,
         request_note = NULL, summary = counts,
         financial_retention_until = (stamp::date + interval '7 years')::date,
         kyc_retention_until = (stamp::date + interval '5 years')::date,
         updated_at = stamp, version = version + 1
   WHERE id = erasure_request;
  PERFORM set_config('pipzora.subject_erasure_id', '', true);

  INSERT INTO public.admin_audit_events
    (id, surface, actor_id, actor_role, action, target_type, target_id, "before", "after", request_id, recorded_in_transaction)
  VALUES
    (gen_random_uuid(), 'ADMIN', executing_admin, admin_role, 'DATA_SUBJECT_ERASURE', 'USER', target_user::text, NULL,
     jsonb_build_object('erasureRequestId', erasure_request, 'recordsAnonymised', counts,
                        'financialRetentionUntil', (stamp::date + interval '7 years')::date,
                        'kycRetentionUntil', (stamp::date + interval '5 years')::date),
     'erasure:' || erasure_request::text, true);
  RETURN counts;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.erase_data_subject(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.erase_data_subject(uuid, uuid, uuid) TO CURRENT_USER;
