CREATE TABLE competitions (
  id uuid PRIMARY KEY,
  public_competition_id text NOT NULL UNIQUE,
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  description text NOT NULL,
  status text NOT NULL CHECK (status IN ('DRAFT','REGISTRATION_OPEN','WAITING_FOR_START','ACTIVE','ENDED','FINALIZING','COMPLETED','CANCELLED')),
  visibility text NOT NULL CHECK (visibility = 'PUBLIC'),
  start_mode text NOT NULL CHECK (start_mode IN ('FIXED_SCHEDULE','PARTICIPANT_THRESHOLD')),
  registration_opens_at timestamptz NOT NULL,
  registration_closes_at timestamptz NOT NULL,
  scheduled_start_at timestamptz,
  participant_threshold integer,
  duration_seconds integer NOT NULL CHECK (duration_seconds > 0),
  starts_at timestamptz,
  ends_at timestamptz,
  ended_at timestamptz,
  finalized_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text,
  max_real_participants integer CHECK (max_real_participants > 0),
  real_participant_count integer NOT NULL DEFAULT 0,
  real_entries_per_user integer NOT NULL DEFAULT 1 CHECK (real_entries_per_user = 1),
  eligibility_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  current_rule_version integer NOT NULL CHECK (current_rule_version >= 1),
  rank_version bigint NOT NULL DEFAULT 0 CHECK (rank_version >= 0),
  final_rank_validated boolean NOT NULL DEFAULT false,
  created_by_admin_id uuid NOT NULL REFERENCES admin_identities(id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  CONSTRAINT competitions_registration_window_check CHECK (registration_closes_at > registration_opens_at),
  CONSTRAINT competitions_start_configuration_check CHECK (
    (start_mode = 'FIXED_SCHEDULE' AND scheduled_start_at IS NOT NULL AND participant_threshold IS NULL)
    OR
    (start_mode = 'PARTICIPANT_THRESHOLD' AND participant_threshold IS NOT NULL AND scheduled_start_at IS NULL)
  ),
  CONSTRAINT competitions_count_check CHECK (
    real_participant_count >= 0 AND
    (max_real_participants IS NULL OR real_participant_count <= max_real_participants)
  )
);
--> statement-breakpoint
CREATE INDEX competitions_status_schedule_idx ON competitions(status,scheduled_start_at);
--> statement-breakpoint
CREATE INDEX competitions_status_end_idx ON competitions(status,ends_at);
--> statement-breakpoint

CREATE TABLE competition_rule_versions (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  version integer NOT NULL CHECK (version >= 1),
  rule_snapshot jsonb NOT NULL,
  change_summary text NOT NULL CHECK (length(btrim(change_summary)) >= 3),
  created_by_admin_id uuid NOT NULL REFERENCES admin_identities(id),
  created_at timestamptz NOT NULL,
  UNIQUE (competition_id,version)
);
--> statement-breakpoint

CREATE TABLE competition_entries (
  id uuid PRIMARY KEY,
  public_entry_id text NOT NULL UNIQUE,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  user_id uuid NOT NULL REFERENCES users(id),
  trading_account_id uuid NOT NULL REFERENCES trading_accounts(id),
  participant_type text NOT NULL CHECK (participant_type IN ('REAL','TEST','DEMO','SIMULATION')),
  status text NOT NULL CHECK (status IN ('REGISTERED','ACTIVE','ENDED','DISQUALIFIED','WITHDRAWN')),
  registration_sequence bigint NOT NULL,
  public_alias text NOT NULL,
  rule_version integer NOT NULL CHECK (rule_version >= 1),
  registered_at timestamptz NOT NULL,
  activated_at timestamptz,
  ended_at timestamptz,
  withdrawn_at timestamptz,
  disqualified_at timestamptz,
  final_balance numeric(24,8),
  final_equity numeric(24,8),
  maximum_drawdown_percent numeric(12,8) NOT NULL DEFAULT 0 CHECK (maximum_drawdown_percent >= 0),
  score_reached_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  UNIQUE (competition_id,trading_account_id),
  UNIQUE (competition_id,registration_sequence)
);
--> statement-breakpoint
CREATE UNIQUE INDEX competition_entries_one_real_per_user_unique
  ON competition_entries(competition_id,user_id) WHERE participant_type='REAL';
--> statement-breakpoint
CREATE INDEX competition_entries_user_registered_idx ON competition_entries(user_id,registered_at DESC);
--> statement-breakpoint
CREATE INDEX competition_entries_competition_status_idx ON competition_entries(competition_id,status);
--> statement-breakpoint

CREATE TABLE competition_rank_projections (
  competition_id uuid NOT NULL REFERENCES competitions(id),
  entry_id uuid PRIMARY KEY REFERENCES competition_entries(id),
  participant_type text NOT NULL CHECK (participant_type IN ('REAL','TEST','DEMO','SIMULATION')),
  rank integer,
  prize_rank integer,
  score numeric(38,12) NOT NULL,
  profit_percent numeric(24,12) NOT NULL,
  net_pnl numeric(24,8) NOT NULL,
  maximum_drawdown_percent numeric(12,8) NOT NULL,
  prize_eligible boolean NOT NULL,
  is_final boolean NOT NULL,
  rank_version bigint NOT NULL CHECK (rank_version >= 1),
  calculated_at timestamptz NOT NULL,
  CONSTRAINT competition_rank_projection_prize_check CHECK (
    (participant_type='REAL' AND (prize_eligible=false OR prize_rank IS NOT NULL))
    OR
    (participant_type<>'REAL' AND prize_eligible=false AND prize_rank IS NULL)
  )
);
--> statement-breakpoint
CREATE INDEX competition_rank_projection_rank_idx ON competition_rank_projections(competition_id,rank);
--> statement-breakpoint
CREATE INDEX competition_rank_projection_prize_idx ON competition_rank_projections(competition_id,prize_rank);
--> statement-breakpoint

CREATE TABLE competition_disqualifications (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  entry_id uuid NOT NULL REFERENCES competition_entries(id),
  source text NOT NULL,
  rule_code text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type text NOT NULL,
  actor_id uuid,
  created_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX competition_disqualifications_entry_idx ON competition_disqualifications(entry_id,created_at);
--> statement-breakpoint

CREATE TABLE competition_corrections (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  entry_id uuid NOT NULL REFERENCES competition_entries(id),
  correction_type text NOT NULL,
  before_snapshot jsonb NOT NULL,
  after_snapshot jsonb NOT NULL,
  impact_assessment text NOT NULL CHECK (length(btrim(impact_assessment)) >= 3),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  created_by_admin_id uuid NOT NULL REFERENCES admin_identities(id),
  created_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX competition_corrections_entry_idx ON competition_corrections(entry_id,created_at);
--> statement-breakpoint

CREATE TABLE competition_reward_definitions (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  placement_from integer NOT NULL,
  placement_to integer NOT NULL,
  reward_type text NOT NULL CHECK (reward_type IN ('CASH','FREE_CHALLENGE','CERTIFICATE','BADGE')),
  reward_config jsonb NOT NULL,
  config_version integer NOT NULL CHECK (config_version >= 1),
  created_by_admin_id uuid NOT NULL REFERENCES admin_identities(id),
  created_at timestamptz NOT NULL,
  CHECK (placement_from >= 1 AND placement_to >= placement_from)
);
--> statement-breakpoint
CREATE INDEX competition_reward_definitions_competition_idx
  ON competition_reward_definitions(competition_id,placement_from);
--> statement-breakpoint

CREATE TABLE competition_prize_awards (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  entry_id uuid NOT NULL REFERENCES competition_entries(id),
  reward_definition_id uuid NOT NULL REFERENCES competition_reward_definitions(id),
  user_id uuid NOT NULL REFERENCES users(id),
  participant_type text NOT NULL CHECK (participant_type='REAL'),
  placement integer NOT NULL CHECK (placement >= 1),
  reward_type text NOT NULL CHECK (reward_type IN ('CASH','FREE_CHALLENGE','CERTIFICATE','BADGE')),
  configured_value jsonb NOT NULL,
  source_config_version integer NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING','KYC_REQUIRED','READY','FULFILLING','FULFILLED','FAILED','REVOKED')),
  failure_code text,
  fulfillment_claim_id uuid,
  fulfillment_started_at timestamptz,
  created_at timestamptz NOT NULL,
  fulfilled_at timestamptz,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  UNIQUE (competition_id,entry_id,reward_definition_id),
  CONSTRAINT competition_prize_awards_claim_check CHECK (
    status <> 'FULFILLING' OR (fulfillment_claim_id IS NOT NULL AND fulfillment_started_at IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX competition_prize_awards_user_idx ON competition_prize_awards(user_id,created_at DESC);
--> statement-breakpoint
CREATE INDEX competition_prize_awards_status_idx ON competition_prize_awards(status,created_at);
--> statement-breakpoint

CREATE TABLE competition_certificates (
  id uuid PRIMARY KEY,
  award_id uuid NOT NULL UNIQUE REFERENCES competition_prize_awards(id),
  public_certificate_id text NOT NULL UNIQUE CHECK (length(btrim(public_certificate_id)) >= 8),
  verification_hash text NOT NULL UNIQUE,
  issued_at timestamptz NOT NULL,
  revoked_at timestamptz
);
--> statement-breakpoint

CREATE TABLE competition_badges (
  id uuid PRIMARY KEY,
  award_id uuid NOT NULL UNIQUE REFERENCES competition_prize_awards(id),
  user_id uuid NOT NULL REFERENCES users(id),
  badge_key text NOT NULL,
  awarded_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (user_id,badge_key)
);
--> statement-breakpoint

CREATE TABLE competition_operations (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  operation_type text NOT NULL CHECK (operation_type IN ('START','END','FINALIZE','REBUILD_RANKING','FULFILL_REWARDS','RECONCILE')),
  deduplication_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('PENDING','RUNNING','SUCCEEDED','RETRYABLE_FAILURE','FINAL_FAILURE')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL,
  locked_by text,
  locked_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL,
  completed_at timestamptz
);
--> statement-breakpoint
CREATE INDEX competition_operations_claim_idx ON competition_operations(available_at,created_at)
  WHERE status IN ('PENDING','RETRYABLE_FAILURE');
--> statement-breakpoint

CREATE TABLE competition_reconciliation_issues (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  entry_id uuid REFERENCES competition_entries(id),
  deduplication_key text NOT NULL UNIQUE,
  issue_code text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('WARNING','CRITICAL')),
  evidence jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('OPEN','RESOLVED')),
  detected_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolved_by_admin_id uuid REFERENCES admin_identities(id),
  resolution text
);
--> statement-breakpoint
CREATE INDEX competition_reconciliation_open_idx
  ON competition_reconciliation_issues(competition_id,detected_at) WHERE status='OPEN';
--> statement-breakpoint

CREATE TABLE competition_audit_events (
  id uuid PRIMARY KEY,
  competition_id uuid NOT NULL REFERENCES competitions(id),
  entry_id uuid REFERENCES competition_entries(id),
  event_type text NOT NULL,
  actor_type text NOT NULL,
  actor_id uuid,
  reason text,
  before_snapshot jsonb,
  after_snapshot jsonb,
  request_id text,
  correlation_id text,
  created_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX competition_audit_events_competition_idx
  ON competition_audit_events(competition_id,created_at DESC);
--> statement-breakpoint

CREATE FUNCTION assert_competition_configuration_mutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('ACTIVE','ENDED','FINALIZING','COMPLETED','CANCELLED') AND (
    NEW.start_mode IS DISTINCT FROM OLD.start_mode OR
    NEW.scheduled_start_at IS DISTINCT FROM OLD.scheduled_start_at OR
    NEW.participant_threshold IS DISTINCT FROM OLD.participant_threshold OR
    NEW.duration_seconds IS DISTINCT FROM OLD.duration_seconds OR
    NEW.max_real_participants IS DISTINCT FROM OLD.max_real_participants OR
    NEW.real_entries_per_user IS DISTINCT FROM OLD.real_entries_per_user OR
    NEW.eligibility_config IS DISTINCT FROM OLD.eligibility_config OR
    NEW.current_rule_version IS DISTINCT FROM OLD.current_rule_version
  ) THEN
    RAISE EXCEPTION 'COMPETITION_CONFIGURATION_LOCKED';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER competitions_configuration_lock
  BEFORE UPDATE ON competitions FOR EACH ROW EXECUTE FUNCTION assert_competition_configuration_mutable();
--> statement-breakpoint

CREATE FUNCTION assert_competition_rule_version_mutable() RETURNS trigger AS $$
DECLARE target_competition_id uuid;
BEGIN
  target_competition_id := CASE WHEN TG_OP='DELETE' THEN OLD.competition_id ELSE NEW.competition_id END;
  IF EXISTS (
    SELECT 1 FROM competitions
     WHERE id=target_competition_id AND status IN ('ACTIVE','ENDED','FINALIZING','COMPLETED','CANCELLED')
  ) THEN
    RAISE EXCEPTION 'COMPETITION_RULES_LOCKED';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER competition_rule_versions_lock
  BEFORE INSERT OR UPDATE OR DELETE ON competition_rule_versions
  FOR EACH ROW EXECUTE FUNCTION assert_competition_rule_version_mutable();
--> statement-breakpoint

CREATE FUNCTION assert_competition_rewards_mutable() RETURNS trigger AS $$
DECLARE target_competition_id uuid;
BEGIN
  target_competition_id := CASE WHEN TG_OP='DELETE' THEN OLD.competition_id ELSE NEW.competition_id END;
  IF EXISTS (
    SELECT 1 FROM competitions
     WHERE id=target_competition_id AND status IN ('ACTIVE','ENDED','FINALIZING','COMPLETED','CANCELLED')
  ) THEN
    RAISE EXCEPTION 'COMPETITION_REWARDS_LOCKED';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER competition_reward_definitions_lock
  BEFORE INSERT OR UPDATE OR DELETE ON competition_reward_definitions
  FOR EACH ROW EXECUTE FUNCTION assert_competition_rewards_mutable();
--> statement-breakpoint

CREATE FUNCTION assert_competition_entry_binding() RETURNS trigger AS $$
DECLARE account_row trading_accounts%ROWTYPE;
BEGIN
  SELECT * INTO account_row FROM trading_accounts WHERE id=NEW.trading_account_id;
  IF NOT FOUND OR account_row.purpose <> 'COMPETITION' OR account_row.user_id <> NEW.user_id THEN
    RAISE EXCEPTION 'INVALID_COMPETITION_ACCOUNT_BINDING';
  END IF;
  IF TG_OP='UPDATE' AND NEW.participant_type IS DISTINCT FROM OLD.participant_type THEN
    RAISE EXCEPTION 'COMPETITION_PARTICIPANT_TYPE_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER competition_entries_binding
  BEFORE INSERT OR UPDATE ON competition_entries
  FOR EACH ROW EXECUTE FUNCTION assert_competition_entry_binding();
--> statement-breakpoint

CREATE FUNCTION assert_competition_prize_award() RETURNS trigger AS $$
DECLARE entry_row competition_entries%ROWTYPE;
DECLARE competition_row competitions%ROWTYPE;
DECLARE rank_row competition_rank_projections%ROWTYPE;
DECLARE reward_row competition_reward_definitions%ROWTYPE;
BEGIN
  SELECT * INTO entry_row FROM competition_entries WHERE id=NEW.entry_id;
  SELECT * INTO competition_row FROM competitions WHERE id=NEW.competition_id;
  SELECT * INTO rank_row FROM competition_rank_projections WHERE entry_id=NEW.entry_id;
  SELECT * INTO reward_row FROM competition_reward_definitions WHERE id=NEW.reward_definition_id;
  IF entry_row.id IS NULL OR competition_row.id IS NULL OR rank_row.entry_id IS NULL OR reward_row.id IS NULL
    OR entry_row.competition_id <> NEW.competition_id
    OR entry_row.user_id <> NEW.user_id
    OR entry_row.participant_type <> 'REAL'
    OR entry_row.status IN ('DISQUALIFIED','WITHDRAWN')
    OR competition_row.status <> 'COMPLETED'
    OR competition_row.final_rank_validated = false
    OR rank_row.is_final = false
    OR rank_row.prize_eligible = false
    OR rank_row.prize_rank <> NEW.placement
    OR reward_row.competition_id <> NEW.competition_id
    OR NEW.placement NOT BETWEEN reward_row.placement_from AND reward_row.placement_to
    OR reward_row.reward_type <> NEW.reward_type
  THEN
    RAISE EXCEPTION 'INVALID_COMPETITION_PRIZE_AWARD';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER competition_prize_awards_authority
  BEFORE INSERT ON competition_prize_awards
  FOR EACH ROW EXECUTE FUNCTION assert_competition_prize_award();
--> statement-breakpoint

ALTER TABLE payout_requests ALTER COLUMN funded_account_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE payout_requests ADD COLUMN competition_prize_award_id uuid REFERENCES competition_prize_awards(id);
--> statement-breakpoint
CREATE UNIQUE INDEX payout_requests_competition_prize_award_unique
  ON payout_requests(competition_prize_award_id) WHERE competition_prize_award_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE payout_requests DROP CONSTRAINT payout_requests_payout_type_check;
--> statement-breakpoint
ALTER TABLE payout_requests ADD CONSTRAINT payout_requests_payout_type_check
  CHECK (payout_type IN ('FUNDED_NON_SCALING','FUNDED_SCALING','FUNDED_UNIVERSAL','COMPETITION_PRIZE'));
--> statement-breakpoint
ALTER TABLE payout_requests DROP CONSTRAINT payout_requests_relation_check;
--> statement-breakpoint
ALTER TABLE payout_requests ADD CONSTRAINT payout_requests_relation_check CHECK (
  (payout_type IN ('FUNDED_NON_SCALING','FUNDED_UNIVERSAL') AND funded_account_id IS NOT NULL AND scaling_cycle_id IS NULL AND competition_prize_award_id IS NULL)
  OR (payout_type='FUNDED_SCALING' AND funded_account_id IS NOT NULL AND scaling_cycle_id IS NOT NULL AND competition_prize_award_id IS NULL)
  OR (payout_type='COMPETITION_PRIZE' AND funded_account_id IS NULL AND scaling_cycle_id IS NULL AND competition_prize_award_id IS NOT NULL)
);
--> statement-breakpoint

CREATE FUNCTION assert_competition_prize_payout() RETURNS trigger AS $$
DECLARE award_row competition_prize_awards%ROWTYPE;
BEGIN
  IF NEW.payout_type <> 'COMPETITION_PRIZE' THEN RETURN NEW; END IF;
  SELECT * INTO award_row FROM competition_prize_awards WHERE id=NEW.competition_prize_award_id;
  IF award_row.id IS NULL OR award_row.reward_type <> 'CASH' OR award_row.participant_type <> 'REAL'
    OR award_row.user_id <> NEW.user_id
  THEN
    RAISE EXCEPTION 'COMPETITION_PRIZE_PAYOUT_NOT_ELIGIBLE';
  END IF;
  IF NOT (TG_OP='UPDATE' AND NEW.status IN ('REJECTED','CANCELLED'))
    AND NOT EXISTS (
      SELECT 1 FROM kyc_cases k
       WHERE k.user_id=NEW.user_id AND k.trigger_type='COMPETITION' AND k.status='APPROVED'
    )
  THEN
    RAISE EXCEPTION 'COMPETITION_PRIZE_PAYOUT_NOT_ELIGIBLE';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER payout_requests_competition_prize_authority
  BEFORE INSERT OR UPDATE ON payout_requests
  FOR EACH ROW EXECUTE FUNCTION assert_competition_prize_payout();
--> statement-breakpoint

ALTER TABLE challenge_orders ALTER COLUMN checkout_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE challenge_orders ADD COLUMN source text NOT NULL DEFAULT 'PURCHASE';
--> statement-breakpoint
ALTER TABLE challenge_orders ADD COLUMN competition_prize_award_id uuid REFERENCES competition_prize_awards(id);
--> statement-breakpoint
CREATE UNIQUE INDEX challenge_orders_competition_prize_award_unique
  ON challenge_orders(competition_prize_award_id) WHERE competition_prize_award_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE challenge_orders ADD CONSTRAINT challenge_orders_source_check
  CHECK (source IN ('PURCHASE','COMPETITION'));
--> statement-breakpoint
ALTER TABLE challenge_orders ADD CONSTRAINT challenge_orders_source_relation_check CHECK (
  (source='PURCHASE' AND checkout_id IS NOT NULL AND competition_prize_award_id IS NULL)
  OR
  (source='COMPETITION' AND checkout_id IS NULL AND competition_prize_award_id IS NOT NULL AND final_amount=0 AND code_application_type='NONE')
);
--> statement-breakpoint

CREATE FUNCTION assert_competition_challenge_order() RETURNS trigger AS $$
DECLARE award_row competition_prize_awards%ROWTYPE;
BEGIN
  IF NEW.source <> 'COMPETITION' THEN RETURN NEW; END IF;
  SELECT * INTO award_row FROM competition_prize_awards WHERE id=NEW.competition_prize_award_id;
  IF award_row.id IS NULL OR award_row.reward_type <> 'FREE_CHALLENGE'
    OR award_row.participant_type <> 'REAL' OR award_row.user_id <> NEW.user_id
  THEN
    RAISE EXCEPTION 'COMPETITION_CHALLENGE_REWARD_NOT_ELIGIBLE';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER challenge_orders_competition_reward_authority
  BEFORE INSERT OR UPDATE ON challenge_orders
  FOR EACH ROW EXECUTE FUNCTION assert_competition_challenge_order();
--> statement-breakpoint

INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES
  ('COMPETITION',1,CURRENT_TIMESTAMP),
  ('COMPETITION_ENTRY',1,CURRENT_TIMESTAMP),
  ('COMPETITION_ACCOUNT',1,CURRENT_TIMESTAMP),
  ('COMPETITION_PAYOUT',1,CURRENT_TIMESTAMP)
ON CONFLICT(namespace) DO NOTHING;
--> statement-breakpoint
ALTER TABLE daily_risk_states DROP CONSTRAINT daily_risk_states_reference_source_check;
--> statement-breakpoint
ALTER TABLE daily_risk_states ADD CONSTRAINT daily_risk_states_reference_source_check
  CHECK (reference_source IN ('STARTING_BALANCE','EOD_MAX','BROKER_DAY_START_BALANCE'));
