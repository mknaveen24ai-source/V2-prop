08 — RBAC & Permissions

Launch roles:

TRADER
SUPER_ADMIN
SUPPORT_AGENT

No additional admin roles at launch.

1. Principles

Deny by default.

Server-side enforcement.

Role grants capability class; resource ownership narrows access.

Support permissions are granular.

SUPER_ADMIN is full privileged platform owner.

Do not authorize by email address.

Do not rely on frontend navigation hiding.

2. Trader Permissions

Trader may:

profile:read_self
profile:update_self
security:read_self
security:revoke_self_sessions

challenge:catalog_read
challenge:purchase_self
challenge:read_self
challenge:reset_purchase_self

trading_account:read_self
trade:place_self
trade:cancel_self
trade:modify_self
trade:close_self

analytics:read_self

kyc:read_self
kyc:submit_self

funded:read_self
funded:select_mode_self
funded:reset_purchase_self

payout:read_self
payout:request_self

affiliate:read_self
affiliate:manage_code_self
affiliate:payout_request_self

competition:read
competition:join_self
competition:leaderboard_read

certificate:read_self
certificate:download_self

notification:read_self
notification:mark_read_self

support:ticket_create_self
support:ticket_read_self
support:message_self

Trader cannot:

approve own challenge;

approve KYC;

approve payout;

change balance;

change rules;

access other user data.

3. SUPER_ADMIN Permissions

SUPER_ADMIN has all platform administrative capabilities, including:

user:read
user:suspend
user:restore

account:read
account:adjust_balance
account:lock
account:unlock

trade:read_all
trade:correct_verified_error

challenge:read_all
challenge:review
challenge:free_reset

risk:read_all
risk:configure
fraud:read
fraud:review
fraud:action

kyc:read_all
kyc:review

payment:read_all
payment:mismatch_review
payment:refund

payout:read_all
payout:review
payout:approve
payout:reject
payout:cancel
payout:mark_processing
payout:mark_paid

finance:read
ledger:read

affiliate:read_all
affiliate:override_rate
affiliate:payout_review

coupon:manage

competition:manage
competition:correct
competition:test_participants

certificate:manage

transparency:manage_override

support:read_all
support:oversight

system:read
system:configure
system:platform_mode
system:disable_trading
system:emergency_close_all

audit:read
security:read
security:configure_retention

4. Support Agent Permission Groups

Recommended granular permissions:

ticket:read
ticket:reply
ticket:internal_note
ticket:claim
ticket:release
ticket:transfer
ticket:escalate
ticket:resolve
ticket:reopen

customer:basic_read
customer:account_read
customer:challenge_read
customer:trade_read
customer:kyc_status_read
customer:payment_read
customer:payout_read

attachment:read
attachment:upload

support_analytics:read
agent_presence:read

Sensitive KYC document access should be separate:

customer:kyc_document_read

Default OFF unless business need exists.

5. Support Prohibited Capabilities

Support Agent must not receive by default:

balance adjustment
payout approve/send
refund
KYC approve/reject
challenge approve/reject
system setting change
platform emergency control
coupon management
affiliate rate override
audit mutation
admin account access

6. Resource Ownership

Trader action requires:

resource.user_id == authenticated_user.id

or an explicit authorized relationship.

Never accept user ID from body as ownership proof.

7. Account-Purpose Authorization

Trading permission additionally checks:

account belongs to user;

account is ACTIVE;

platform mode permits;

account lock state permits;

symbol/rule permits.

RBAC alone does not replace business-state validation.

8. Admin Re-Auth Matrix

Require elevated recent authentication for:

Action

Re-auth

View ordinary admin dashboard

No

Challenge approve/hold/reject

Optional session policy

KYC approve/reject

Recommended

Payout approve/reduce/reject

Recommended

Mark payout paid/provider send

Yes

Balance adjustment

Yes

Platform mode → TRADING_DISABLED

Yes

Emergency close all

Yes + explicit second confirmation

Change provider secrets

Yes

Disable 2FA

Yes

9. Support Ticket Ownership

Normal reply requires:

ticket.assigned_agent_id == current_agent

unless permission permits supervisory override.

Claim is concurrency-safe.

Two agents cannot both successfully claim the same unassigned ticket.

10. Fraud Center Access

Only SUPER_ADMIN at launch.

Support may see a neutral indicator such as:

Account under review

only if needed, without exposing cross-user linkage data.

11. Audit Read Access

SUPER_ADMIN: full.

Support: no global audit access.

Trader: only trader-facing account/security history specifically exposed through dedicated read models.

12. Permission Evaluation

Recommended:

authenticate
→ load durable role/permissions
→ check permission
→ check resource ownership/scope
→ check business state
→ perform use case

Cache permissions only with safe invalidation/session versioning.

13. Permission Changes

Support permission changes:

immediate or near-immediate session effect;

audit before/after;

revoke sessions for severe privilege reduction where appropriate.

SUPER_ADMIN role itself is not editable through ordinary UI at launch.

14. Acceptance Criteria

exactly three launch roles;

no support-to-admin privilege leakage;

trader ownership checked server-side;

critical admin actions re-authenticated;

permission changes audited;

fraud cross-account data admin-only;

frontend never determines permission truth.