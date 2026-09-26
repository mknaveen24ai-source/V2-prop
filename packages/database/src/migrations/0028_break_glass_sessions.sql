CREATE TABLE admin_break_glass_sessions (
  id uuid PRIMARY KEY,
  admin_id uuid NOT NULL REFERENCES admin_identities(id),
  admin_session_id uuid NOT NULL REFERENCES admin_sessions(id),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  request_id text NOT NULL,
  correlation_id text,
  activated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > activated_at)
);
--> statement-breakpoint
CREATE INDEX admin_break_glass_session_active_idx
  ON admin_break_glass_sessions (admin_session_id, expires_at DESC)
  WHERE revoked_at IS NULL;
--> statement-breakpoint

CREATE TABLE global_order_halt (
  id integer PRIMARY KEY CHECK (id = 1),
  halted boolean NOT NULL DEFAULT false,
  changed_at timestamptz NOT NULL,
  changed_by_admin_id uuid REFERENCES admin_identities(id),
  break_glass_id uuid REFERENCES admin_break_glass_sessions(id),
  reason text,
  last_idempotency_key text UNIQUE
);
--> statement-breakpoint
INSERT INTO global_order_halt (id,halted,changed_at) VALUES (1,false,CURRENT_TIMESTAMP);
--> statement-breakpoint

CREATE TABLE admin_operational_actions (
  idempotency_key text PRIMARY KEY,
  action_type text NOT NULL,
  payload jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL
);
--> statement-breakpoint

ALTER TABLE admin_governance_requests DROP CONSTRAINT admin_governance_action_type_check;
--> statement-breakpoint
ALTER TABLE admin_governance_requests ADD CONSTRAINT admin_governance_action_type_check
  CHECK (action_type IN ('ADMIN_ACCESS_REVIEW', 'FORCE_SET_BALANCE'));
--> statement-breakpoint
ALTER TABLE admin_governance_requests DROP CONSTRAINT admin_governance_execution_status_check;
--> statement-breakpoint
ALTER TABLE admin_governance_requests ADD CONSTRAINT admin_governance_execution_status_check
  CHECK (execution_status IN ('NOT_STARTED', 'AWAITING_EXECUTION', 'EXECUTED'));
