05 — Database Design

Database: PostgreSQL
ORM: Drizzle
Critical SQL: pg / explicit SQL allowed for transactions, locking and performance-critical paths
Principle: PostgreSQL stores durable truth; Engine memory is hot runtime state.

1. Design Principles

Use opaque internal primary keys.

Use separate public/display IDs.

Use foreign keys.

Use unique constraints for business uniqueness.

Use NUMERIC for authoritative monetary/price data.

Use UTC timestamps plus explicit broker-trading-day fields where needed.

Use explicit status enums/checks.

Never silently mutate financial history.

Use append-only records for ledger/audit/executions where practical.

Critical state transitions occur in transactions.

Add indexes from real query patterns, not guesses alone.

Recommended internal ID:

UUIDv7 or equivalent time-sortable opaque UUID

Display IDs are not relational PKs.

2. Logical Schemas

A single physical database is recommended at launch.

Optional PostgreSQL schemas for organization:

identity
trading
finance
operations

It is also acceptable to use one default schema with strong table naming.

Do not create separate databases per module at launch.

3. Identity Tables

users

id uuid PK
display_number bigint UNIQUE NOT NULL
display_id text generated/app-formatted UNIQUE
email_normalized text UNIQUE NOT NULL
email_original text NOT NULL
email_verified_at timestamptz NULL
status user_status NOT NULL
created_at timestamptz NOT NULL
updated_at timestamptz NOT NULL
version bigint NOT NULL DEFAULT 0

Public display:

#000000001

Use sequence/allocator for display_number.

trader_profiles

user_id uuid PK/FK users
first_name text
last_name text
country_code text
marketing_consent boolean
terms_accepted_at timestamptz
privacy_accepted_at timestamptz
risk_disclosure_accepted_at timestamptz
created_at
updated_at

auth_credentials

user_id PK/FK
password_hash
password_changed_at
failed_login_count
locked_until

sessions

id uuid PK
user_id FK
session_type TRADER|ADMIN|SUPPORT
device_id text
user_agent text
ip inet
approx_country text NULL
approx_region text NULL
created_at
last_active_at
expires_at
revoked_at NULL
revoke_reason NULL

Indexes:

(user_id, revoked_at, expires_at)
(device_id)
(ip)
last_active_at

security_events

id uuid PK
user_id uuid NULL
session_id uuid NULL
event_type
ip inet
device_id text NULL
user_agent text NULL
success boolean NULL
metadata jsonb
created_at

Partitioning may be added later if volume requires.

Retention is admin-configurable.

4. Admin / Support Identity

admin_identities

At launch one active SUPER_ADMIN row.

id uuid PK
user_id uuid UNIQUE
role = SUPER_ADMIN
two_factor_enabled boolean
status
created_at

Enforce one active SUPER_ADMIN through application rule plus database-safe provisioning process.

support_agents

id uuid PK
email_normalized UNIQUE
password_hash
display_name
status
created_at
updated_at

support_agent_permissions

support_agent_id FK
permission_key
PRIMARY KEY (support_agent_id, permission_key)

5. Product Tables

challenge_products

id uuid PK
product_version int
challenge_type ONE_STEP|TWO_STEP|THREE_STEP
account_size numeric(24,8)
base_price numeric(24,8)
currency text
status
created_at
updated_at
UNIQUE(challenge_type, account_size, product_version)

challenge_phase_templates

id uuid PK
challenge_product_id FK
phase_number int
profit_target_pct numeric
duration_days int
daily_loss_pct numeric
max_drawdown_pct numeric
consistency_pct numeric
rule_snapshot jsonb
UNIQUE(challenge_product_id, phase_number)

Historical orders reference immutable product/version snapshot.

6. Display ID Allocation

Use dedicated counters/sequences, separate per entity/type.

Recommended allocator table:

display_id_counters

namespace text PK
next_value bigint NOT NULL
updated_at timestamptz NOT NULL

Namespaces:

USER
CHALLENGE_1S
CHALLENGE_2S
CHALLENGE_3S
FUNDED

Allocation must be transactional/atomic.

Formatting:

USER        # + 9 digits
CHALLENGE_1S 1S + 6 digits
CHALLENGE_2S 2S<phase>P + 6 digits
CHALLENGE_3S 3S<phase>P + 6 digits
FUNDED        F + 7 digits

Reset suffix:

-R<reset_number>

The base account number stays associated with the challenge lineage; each phase still has its own phase display ID.

7. Challenge Order Tables

challenge_orders

id uuid PK
user_id FK
public_order_id text UNIQUE
challenge_product_id FK
product_snapshot jsonb NOT NULL
base_amount numeric
discount_amount numeric
final_amount numeric CHECK (final_amount >= 0)
currency text
code_application_type NONE|COUPON|AFFILIATE
status
created_at
updated_at
completed_at NULL
version bigint

Constraint:

COUPON and AFFILIATE must be mutually exclusive.

coupon_redemptions

id uuid PK
coupon_id FK
user_id FK
challenge_order_id FK UNIQUE
discount_amount numeric
redeemed_at

affiliate_attributions

id uuid PK
affiliate_id FK
challenge_order_id FK UNIQUE
buyer_user_id FK
code_used
commission_rate_snapshot numeric
attributed_at

At application/DB level prevent an order having both redemption and attribution.

8. Coupon Tables

coupons

id uuid PK
code citext UNIQUE
discount_type PERCENTAGE|FIXED
discount_value numeric
minimum_purchase_amount numeric NULL
active boolean
starts_at NULL
expires_at NULL
global_usage_limit bigint NULL
usage_count bigint NOT NULL DEFAULT 0
per_user_reuse_policy ONE_TIME|REUSABLE
created_by_admin_id FK
created_at
updated_at
version bigint

coupon_challenge_types

coupon_id
challenge_type
PK(coupon_id, challenge_type)

coupon_account_sizes

coupon_id
account_size numeric
PK(coupon_id, account_size)

Coupon usage validation + increment occurs in one transaction with row lock/version guard.

9. Affiliate Tables

affiliate_profiles

id uuid PK
user_id FK UNIQUE
code citext UNIQUE
status
commission_override_pct NULL
attributed_purchase_count bigint
created_at
updated_at

affiliate_commissions

id uuid PK
affiliate_id FK
challenge_order_id FK
rate_snapshot numeric
commission_amount numeric
status PENDING|EARNED|REVERSED|PAID
earned_at NULL
reversed_at NULL
created_at
UNIQUE(affiliate_id, challenge_order_id)

affiliate_payouts

May reuse generic payout rails while preserving payout type.

10. Challenge Tables

challenges

id uuid PK
user_id FK
challenge_order_id FK UNIQUE
challenge_type
original_account_size numeric
product_version int
current_phase_number int
status
created_at
completed_at NULL
failed_at NULL
version bigint

challenge_phases

id uuid PK
challenge_id FK
phase_number int
trading_account_id uuid UNIQUE NULL
public_account_id text UNIQUE
base_public_number bigint
reset_number int DEFAULT 0
rule_snapshot jsonb
profit_target_pct numeric
started_at NULL
deadline_at NULL
status
review_status
completed_at NULL
failed_at NULL
version bigint
UNIQUE(challenge_id, phase_number, reset_number)

For reset, preserve prior attempt row and create a new phase-attempt record or separate attempt table.

Recommended normalized design:

challenge_phase_attempts

id uuid PK
challenge_phase_id FK
attempt_number int
trading_account_id FK UNIQUE
public_account_id text UNIQUE
started_at
deadline_at
status
failure_reason NULL
UNIQUE(challenge_phase_id, attempt_number)

Displayed reset suffix derives from attempt_number - 1.

challenge_reviews

id uuid PK
challenge_phase_attempt_id FK
admin_id FK
decision APPROVE|HOLD|REJECT
reason text
notes text NULL
eligibility_snapshot jsonb
created_at

Append-only decision history.

11. Trading Account Tables

trading_accounts

id uuid PK
user_id FK
purpose CHALLENGE|FUNDED|COMPETITION
currency
starting_balance numeric
balance numeric
equity numeric
floating_pnl numeric
realized_pnl numeric
status
lock_reason NULL
rule_snapshot jsonb
created_at
closed_at NULL
version bigint

Do not make equity the only durable accounting fact; it is a current snapshot.

Indexes:

(user_id, status)
(purpose, status)

Use explicit owner relation tables rather than ambiguous polymorphic FK where practical.

12. Order Tables

orders

id uuid PK
trading_account_id FK
client_command_id text
order_type MARKET|LIMIT|STOP
side BUY|SELL
symbol
requested_volume numeric
requested_price numeric NULL
stop_loss numeric NULL
take_profit numeric NULL
status
created_at
activated_at NULL
cancelled_at NULL
version bigint
UNIQUE(trading_account_id, client_command_id)

positions

id uuid PK
trading_account_id FK
symbol
side BUY|SELL
volume numeric
entry_price numeric
stop_loss numeric NULL
take_profit numeric NULL
opened_at
closed_at NULL
status
version bigint

Indexes:

(trading_account_id, status)
(symbol, status)

trade_executions

Append-only.

id uuid PK
trading_account_id FK
order_id FK NULL
position_id FK NULL
execution_type
symbol
side
volume numeric
raw_provider_bid numeric NULL
raw_provider_ask numeric NULL
spread_markup numeric DEFAULT 0
slippage_points numeric DEFAULT 0
execution_price numeric
commission numeric
swap numeric DEFAULT 0
realized_pnl numeric NULL
provider_reference text NULL
executed_at
created_at

Unique provider execution reference when provider guarantees uniqueness.

13. Risk Tables

daily_risk_states

id uuid PK
trading_account_id FK
broker_trading_day date
reference_balance numeric
reference_equity numeric
daily_reference numeric
daily_floor numeric
captured_at
UNIQUE(trading_account_id, broker_trading_day)

On Day 1 of account creation/activation (prior to first 00:00 broker rollover), seeded with daily_reference = starting_balance and daily_floor = starting_balance × 0.98. At each subsequent 00:00 reset, daily_reference = max(reference_balance, reference_equity) and daily_floor = daily_reference × 0.98.

drawdown_states

trading_account_id PK/FK
drawdown_type TRAILING|STATIC
highest_balance numeric NULL
reference_balance numeric NULL
current_floor numeric
updated_at
version bigint

rule_violations

id uuid PK
trading_account_id FK
rule_type
occurrence_number int
evidence jsonb
disposition WARNING|BREACH
occurred_at

risk_breaches

id uuid PK
trading_account_id FK
breach_key text UNIQUE
rule_type
threshold numeric
observed_balance numeric
observed_equity numeric
evidence jsonb
detected_at
finalized_at NULL
status

14. Account Event Table

account_events

id uuid PK
trading_account_id FK
event_type
payload jsonb
created_at
sequence bigint
UNIQUE(trading_account_id, sequence)

Useful for timeline/realtime recovery, but not a replacement for ledger/audit.

15. Funded Tables

funded_accounts

id uuid PK
user_id FK
source_challenge_id FK UNIQUE
public_account_id text UNIQUE
public_number bigint
mode NON_SCALING|SCALING
original_funded_size numeric
current_funded_size numeric
current_baseline numeric
scaling_level int CHECK (scaling_level BETWEEN 0 AND 5)
status
activated_at NULL
failed_at NULL
version bigint

Mode is immutable after activation.

funded_mode_selections

funded_account_id PK/FK
mode
selected_by_user_id FK
selected_at

16. Funded Reset Tables

funded_resets

id uuid PK
funded_account_id FK
previous_trading_account_id FK
new_trading_account_id FK NULL
reset_price numeric
payment_id FK NULL
status
created_at
applied_at NULL
idempotency_key text UNIQUE

Only non-scaling funded.

17. Scaling Tables

scaling_progress

funded_account_id PK/FK
current_scale_level int
current_baseline numeric
qualifying_payout_count int CHECK (0 <= count <= 2)
status
version bigint

scaling_cycles

id uuid PK
funded_account_id FK
scale_level int
cycle_number int CHECK (cycle_number IN (1,2))
baseline numeric
target_profit_pct numeric
target_profit_amount numeric
target_balance numeric
status
reached_at NULL
qualifying_payout_id FK NULL
UNIQUE(funded_account_id, scale_level, cycle_number, cycle_generation)

A generation/version may be required after REJECT_CONTINUE resets 0/2 at same scale.

scaling_reviews

id uuid PK
funded_account_id FK
from_level int
from_size numeric
proposed_level int
proposed_size numeric
decision NULL
admin_id FK NULL
reason NULL
created_at
decided_at NULL

18. Payment Tables

payments

id uuid PK
user_id FK
purpose
purpose_reference_id uuid
asset BTC|USDT
network
expected_amount numeric
received_amount numeric NULL
status
provider
provider_reference text NULL
expires_at NULL
confirmed_at NULL
created_at
updated_at
version bigint

Index:

(provider, provider_reference)
(status, created_at)

payment_events

Append normalized/raw metadata safely:

id
payment_id
provider_event_id
normalized_status
payload_hash
received_at
UNIQUE(provider, provider_event_id)

Sensitive raw provider payload should be minimized/redacted.

payment_mismatch_reviews

id
payment_id
admin_id
decision
reason
expected_amount
received_amount
created_at

refunds

id
payment_id
amount
asset
network
status
reason
admin_id
provider_reference
created_at
completed_at

19. Payout Tables

payout_requests

id uuid PK
public_payout_id text UNIQUE
user_id FK
funded_account_id FK NULL
affiliate_id FK NULL
payout_type FUNDED|AFFILIATE
requested_gross_amount numeric
approved_gross_amount numeric NULL
trader_net_amount numeric NULL
firm_share numeric NULL
fee_amount numeric NULL
split_trader_pct numeric
split_firm_pct numeric
asset BTC|USDT
network text
wallet_address text
status
requested_at
paid_at NULL
version bigint

Check exactly one payout owner context as applicable.

Partial unique index:

one active funded payout per funded_account_id
WHERE status IN (REQUESTED, UNDER_REVIEW, APPROVED, PROCESSING)

payout_reviews

Append-only:

id
payout_id
admin_id
decision
original_amount
approved_amount NULL
forfeited_amount NULL
reason
created_at

payout_provider_transfers

Internal only:

id
payout_id UNIQUE
provider
provider_reference
status
created_at
updated_at

Do not expose TXID to trader API.

20. Ledger Tables

ledger_entries

Append-only.

id uuid PK
ledger_scope
account_id uuid
entry_type
amount numeric
currency
direction DEBIT|CREDIT
source_type
source_id uuid
idempotency_key text
metadata jsonb
created_at
UNIQUE(idempotency_key)

Do not update/delete entries in normal application paths.

balance_adjustments

id
trading_account_id
amount
direction
before_balance
after_balance
reason
admin_id
ledger_entry_id UNIQUE
created_at

21. KYC Tables

kyc_cases

id
user_id
source_challenge_id
status
created_at
submitted_at NULL
reviewed_at NULL
version

kyc_submissions

id
kyc_case_id
submission_number
date_of_birth
residential_address_encrypted
country_code
phone_encrypted
government_id_object_ref
selfie_object_ref
proof_of_address_object_ref
submitted_at
UNIQUE(kyc_case_id, submission_number)

kyc_reviews

id
kyc_case_id
submission_id
admin_id
decision
reason
created_at

Use encryption/field-protection strategy in security docs.

identity_link_signals

For duplicate-identity/fraud review:

id
subject_user_id
related_user_id
signal_type
confidence
evidence_ref
status
created_at
reviewed_at NULL

Never treat as automatic guilt.

22. Fraud Intelligence Tables

device_identities

device_id text PK
first_seen_at
last_seen_at

user_device_links

user_id
device_id
first_seen_at
last_seen_at
seen_count
PRIMARY KEY(user_id, device_id)

wallet_usage_links

wallet_hash
asset
network
user_id
first_seen_at
last_seen_at
payout_count
PRIMARY KEY(wallet_hash, asset, network, user_id)

Store normalized wallet plus encrypted/raw value where needed for actual payout; use hash for cross-account matching.

fraud_cases

id
primary_user_id NULL
status OPEN|REVIEWING|CLEARED|ACTIONED
risk_score numeric NULL
created_at
updated_at
assigned_admin_id NULL

fraud_signals

id
fraud_case_id
signal_type
subject_type
subject_id
related_subject_id NULL
weight NULL
evidence jsonb
created_at

fraud_notes

id
fraud_case_id
admin_id
note
created_at

23. Competition Tables

competitions

id
name
description
status
starting_balance
ranking_policy jsonb
eligibility_policy jsonb
risk_profile jsonb
schedule_policy jsonb
registration_policy jsonb
max_participants NULL
leaderboard_policy jsonb
violation_policy jsonb
prize_configuration jsonb
created_at
updated_at
version

competition_entries

id
competition_id
user_id NULL
participant_type REAL|TEST|DEMO|SIMULATION
trading_account_id UNIQUE
status
joined_at
UNIQUE(competition_id, user_id) WHERE user_id IS NOT NULL

competition_corrections

Append-only.

24. Certificate Tables

certificates

id
user_id
type
source_type
source_id
storage_object_ref
status
generated_at
revoked_at NULL

No public verification token at launch.

25. Notification Tables

notifications

id
user_id
type
title
body
deep_link NULL
read_at NULL
created_at

Indexes:

(user_id, read_at, created_at DESC)

email_deliveries

id
user_id NULL
template_key
recipient
status
provider_reference NULL
attempt_count
last_error_code NULL
created_at
sent_at NULL

26. Support Tables

support_tickets

id
public_ticket_id UNIQUE
user_id
category
priority
status
assigned_agent_id NULL
team_id NULL
subject
created_at
updated_at
resolved_at NULL
version

support_messages

id
ticket_id
author_type
author_id
body
visibility CUSTOMER_VISIBLE|INTERNAL_NOTE
created_at

support_attachments

Store object references, not file blobs.

ticket_assignments

Append-only claim/release/transfer history.

27. Economic Calendar Tables

economic_events

id
provider
provider_event_id
title
currency
impact
scheduled_at
status
source_payload_hash
created_at
updated_at
UNIQUE(provider, provider_event_id)

economic_event_overrides

Append/change-history record with admin reason.

news_symbol_mappings

id
currency
symbol
mapping_type
enabled
updated_by
updated_at
UNIQUE(currency, symbol)

28. Symbol / Execution Configuration

symbol_definitions

symbol PK
asset_class
provider_symbol
digits
point_size numeric
tick_size numeric
tick_value numeric
contract_size numeric
leverage numeric
provider_commission_config jsonb NULL
provider_swap_config jsonb NULL
tradable boolean
updated_at

symbol_execution_overrides

symbol PK/FK
spread_markup_points numeric DEFAULT 0
market_slippage_points numeric DEFAULT 0
stop_slippage_points numeric DEFAULT 0
sl_slippage_points numeric DEFAULT 0
tp_slippage_points numeric DEFAULT 0
commission_override jsonb NULL
swap_override jsonb NULL
updated_by
updated_at

Overrides are snapshotted into execution/rule configuration.

29. Transparency Tables

transparency_metric_snapshots

metric_key
period_key
automatic_value jsonb
calculated_at
PRIMARY KEY(metric_key, period_key)

transparency_overrides

Append-oriented with:

metric;

override;

reason;

actor;

start;

expiry;

revert time.

30. Audit Tables

audit_records

Append-only.

id
actor_type
actor_id
action
target_type
target_id
before_data jsonb NULL
after_data jsonb NULL
reason NULL
correlation_id
ip inet NULL
device_context jsonb NULL
created_at

Protect from ordinary update/delete paths.

31. Outbox / Idempotency

outbox_messages

id
event_type
aggregate_type
aggregate_id
payload jsonb
created_at
published_at NULL
attempt_count
last_error NULL

idempotency_records

scope
idempotency_key
request_fingerprint
status
result_reference
created_at
expires_at NULL
PRIMARY KEY(scope, idempotency_key)

Financial idempotency records should have durable retention appropriate to reconciliation.

32. Platform Configuration

Separate typed configuration tables by responsibility.

Examples:

platform_limits

maximum active challenges per user;

maximum funded accounts per user;

maximum total funded allocation;

max active sessions;

payout SLA target;

security-log retention;

country denylist references.

platform_modes

Current:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

Track changes in audit.

33. Country Denylist

country_restrictions

country_code PK
restricted boolean
reason
updated_by
updated_at

Default absence means allowed, subject to legal launch review.

34. Index Strategy

Critical indexes should support:

active sessions by user;

active accounts by user;

active positions/orders by account;

open positions by symbol;

pending orders by symbol;

payout admin queues;

KYC admin queues;

challenge review queue;

scaling review queue;

payment confirmation lookup;

audit by actor/target/time;

fraud linkage by IP/device/wallet;

support ticket queues;

competition leaderboard data;

notifications unread by user.

Use EXPLAIN (ANALYZE, BUFFERS) before speculative indexing at scale.

35. Locking Strategy

Use SELECT ... FOR UPDATE or equivalent for:

payment confirmation;

challenge creation from payment;

coupon usage;

payout request creation;

payout review/reduction/forfeiture;

funded balance adjustment;

funded reset;

scaling approval;

challenge phase progression;

affiliate commission credit/reversal.

Do not use Redis lock as the only protection for PostgreSQL-owned financial state.

36. Partitioning

Not required initially.

Candidates if volume proves need:

security_events;

audit_records;

trade_executions;

account_events;

market/tick archival if stored.

Do not prematurely partition core transactional tables.

37. Deletion and Retention

Financial/trading/audit rows are retained according to compliance policy.

User deletion request should not cascade-delete:

ledger;

payments;

payouts;

trade executions;

audit;

required compliance history.

PII may be anonymized/encrypted/deleted where legally appropriate.

Avoid unsafe ON DELETE CASCADE from users into financial history.

38. Migration Rules

Version and commit migrations.

Never casually rewrite applied production migrations.

Destructive migrations require backup/restore plan.

Add constraints only after existing data is validated.

Prefer expand/migrate/contract for zero-downtime changes.

39. Database Acceptance Criteria

Database design is acceptable when:

display IDs are not PKs;

challenge phases/resets retain lineage;

funded and challenge lifecycles are distinct;

live trades are durable/reconcilable;

risk thresholds are auditable;

payout uniqueness/concurrency is enforceable;

ledger/audit are append-oriented;

KYC objects are externalized from DB blobs;

fraud linkage can be queried without declaring guilt;

critical transaction paths have locking strategy;

no table requires browser-computed authoritative data.