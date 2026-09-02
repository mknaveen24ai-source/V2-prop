08 — RBAC & Permissions

Project: PropFirm V2
Primary Model: RBAC + resource ownership + state-aware authorization
Launch Human Roles: TRADER, SUPER_ADMIN, SUPPORT_AGENT
Authentication: Separate JWT/session trust domains for Trader, Admin and Support
Default Policy: DENY
Server Authority: Every permission decision is enforced server-side
Related Docs: 06-API-CONTRACTS.md, 07-AUTH-SECURITY.md, 14-ADMIN-PORTAL.md, 15-SUPPORT-WORKSPACE.md

1. Purpose

This document defines:

who may authenticate to each application
who may call each API namespace
which resources each role may read
which actions each role may perform
which fields each role may see
which actions require ownership
which actions require business-state checks
which Admin actions require fresh re-auth
which Support permissions may be delegated
which operations remain impossible even for normal application roles

This is not only a frontend menu-visibility document.

Authorization is a backend security boundary.

2. Launch Human Roles

Exactly three human roles exist at launch:

TRADER
SUPER_ADMIN
SUPPORT_AGENT

Do not introduce:

ADMIN
RISK_MANAGER
FINANCE_ADMIN
KYC_ADMIN
MARKETING_ADMIN
MODERATOR
SUPPORT_ADMIN

as new launch roles unless Product/RBAC requirements are formally changed.

3. Support Supervisor Is Not a Fourth Role

Operational Support supervision is represented through additional permissions granted to a SUPPORT_AGENT.

Example bundle:

support.supervisor.override_owner
support.supervisor.reassign_any
support.supervisor.manage_queue
support.supervisor.manage_templates
support.analytics.read_team
support.agents.read_workload

The authenticated role remains:

SUPPORT_AGENT

This bundle does not grant:

SUPER_ADMIN
financial approval
KYC approval
risk override
trade correction
platform control

4. Machine / Service Identities

Internal services such as:

API
Trading Engine
Worker
Scheduler
Webhook processor
Reconciliation worker

are not human RBAC roles.

They use service-to-service authorization and infrastructure credentials.

Do not issue a SUPER_ADMIN JWT to a worker.

5. RBAC Is Necessary but Not Sufficient

Authorization decision is conceptually:

Authenticated?
+
Correct security surface?
+
Role allowed?
+
Permission allowed?
+
Resource ownership/scope allowed?
+
Resource state allows action?
+
Required re-auth satisfied?
+
Business invariant satisfied?
=
ALLOW

Otherwise:

DENY

6. Default-Deny Rule

If an endpoint/action does not have an explicit authorization policy:

DENY

Do not default to:

authenticated user = allowed

7. Frontend Is Not Authorization

Frontend may:

hide buttons
disable actions
show permission explanation

Backend must still enforce every rule.

A hidden Admin button is not security.

8. Role Hierarchy

There is no automatic role inheritance such as:

SUPER_ADMIN > SUPPORT_AGENT > TRADER

Each security surface is separate.

A SUPER_ADMIN session is not automatically a Trader session.

A Support session is not automatically a Trader session.

9. Separate Security Surfaces

Launch trust domains:

Trader
Admin
Support

Each has separate:

login
JWT audience
session store/domain
cookies
authorization middleware
route namespace

10. Trader Application

Application:

apps/web

Authenticated role:

TRADER

11. Admin Application

Application:

apps/admin

Authenticated role:

SUPER_ADMIN

Mandatory Admin TOTP applies according to Auth/Security.

12. Support Application

Application:

apps/support

Authenticated role:

SUPPORT_AGENT

Support-specific permissions are checked in addition to role.

13. API Namespace Separation

Canonical namespaces:

/api/v1/*
/api/v1/admin/*
/api/v1/support-agent/*

14. Trader Namespace

Trader/private customer routes use:

/api/v1/*

with explicit exclusions for:

/admin/*
/support-agent/*

15. Admin Namespace

Only a valid Admin session with:

role = SUPER_ADMIN
audience = ADMIN
surface = ADMIN

may access:

/api/v1/admin/*

16. Support Namespace

Only valid Support session with:

role = SUPPORT_AGENT
audience = SUPPORT
surface = SUPPORT

may access:

/api/v1/support-agent/*

17. Cross-Surface Denial

Must deny:

Trader JWT → Admin API
Trader JWT → Support-Agent API

Support JWT → Admin API
Support JWT → Trader-owned action pretending to be customer

Admin JWT → Trader action pretending to be customer
Admin JWT → Support-Agent ownership action unless explicit internal workflow exists

18. Public Routes

Some routes may be unauthenticated:

registration
login
email verification
password reset request
challenge product catalog
public transparency
health endpoints with minimal output
provider webhooks with provider authentication

Public does not mean unvalidated/unrate-limited.

19. Permission Naming Convention

Use stable machine-readable keys:

resource.action

Examples:

ticket.read
ticket.reply
payout.approve
kyc.review
system.platform_mode.update

20. Permission Naming Rules

Use:

lowercase
dot-separated namespace
verb at end

Prefer:

payout.approve

over:

CAN_APPROVE_PAYOUT

21. Actions

Common verbs:

read
list
create
update
delete
claim
release
transfer
reassign
approve
hold
reject
cancel
suspend
reactivate
adjust
correct
send
download
manage
override
reconcile
execute

Use domain-specific verbs when the action is meaningful.

22. No Generic Admin Permission

Avoid:

database.write
admin.do_anything
resource.edit_any

even for SUPER_ADMIN application code.

SUPER_ADMIN gets explicit domain capabilities.

23. Role vs Permission

Launch:

TRADER
SUPER_ADMIN
SUPPORT_AGENT

are roles.

Fine-grained keys describe:

capabilities

especially for Support delegation and code-level policy clarity.

24. Trader Authorization Model

Trader authorization is primarily:

role
+
ownership
+
resource state

Trader permission rows do not need to be stored individually at launch.

25. Trader Ownership Rule

TRADER may normally access only resources where:

resource.user_id = authenticated user id

or where access is explicitly public.

26. Ownership Through Parent

For nested resource:

Trade
→ TradingAccount
→ User

authorization verifies ownership through the canonical parent.

Do not trust a client-provided userId.

27. Display ID Is Not Authorization

Public ID such as:

2S1P000421

does not grant access.

Server resolves it and verifies ownership.

28. Enumeration Protection

For sensitive cross-user access attempts, API may return:

404

instead of revealing that another user's entity exists.

Use consistently.

29. Trader Profile Permissions

TRADER may:

profile.read_own
profile.update_allowed_own
preferences.read_own
preferences.update_own

30. Trader Cannot Update Protected Identity Fields

Trader cannot directly mutate:

role
account status
KYC approval state
fraud state
token version
Admin notes
funded mode after immutable selection
challenge review state

31. Trader Session Permissions

TRADER may:

session.list_own
session.revoke_own
session.logout_current
session.logout_all_own

32. Trader Cannot Read Session Secrets

Never expose:

refresh secret
refresh hash
JWT signing data
token private claims not needed by client

33. Trader Challenge Permissions

TRADER may:

challenge.list_own
challenge.read_own
challenge.progress.read_own
challenge.order.create
challenge.reset_order.create_if_eligible

34. Trader Cannot Review Challenge

TRADER cannot:

challenge.review.approve
challenge.review.hold
challenge.review.reject
challenge.status.force
challenge.target.override
challenge.risk.override

35. Trader Trading Account Permissions

TRADER may:

trading_account.list_own
trading_account.read_own
trading_account.snapshot.read_own
trading_account.events.read_own

36. Trader Trade Permissions

If account/business state allows:

order.create_own
order.cancel_own
position.modify_own
position.close_own
position.partial_close_own
position.close_all_own
trade.history.read_own

37. Trading Authorization Does Not Mean Execution Acceptance

A Trader may be authorized to submit:

POST order

but Engine may still reject because:

account inactive
risk lock
feed unavailable
position limit
news rule
margin
symbol disabled
market closed
platform mode

Authorization and business validation are separate.

38. Trader Cannot Control Fill

Trader cannot set authoritative:

fill price
commission
swap
slippage
spread
balance
equity
margin
risk floor
breach state

39. Trader Analytics Permissions

TRADER may read analytics only for owned accounts.

Examples:

analytics.summary.read_own
analytics.equity_curve.read_own
analytics.calendar.read_own
analytics.symbols.read_own
analytics.risk.read_own

40. Trader KYC Permissions

TRADER may:

kyc.status.read_own
kyc.submission.create_own_if_required
kyc.submission.list_own
kyc.upload.create_own

41. Trader Cannot KYC Review

TRADER cannot:

kyc.approve
kyc.reject
kyc.request_resubmission
kyc.internal_evidence.read

42. Trader Payout Permissions

TRADER may:

payout.eligibility.read_own
payout.request.create_own_if_eligible
payout.list_own
payout.read_own

43. Trader Cannot Change Payout Destination

After submission Trader cannot:

payout.wallet.update
payout.asset.update
payout.network.update

No permission exists.

44. Trader Cannot Cancel Payout

Trader has no:

payout.cancel_own

permission under current rules.

45. Trader Cannot Approve Payout

TRADER cannot:

payout.start_review
payout.approve
payout.reject
payout.mark_processing
payout.mark_paid
payout.provider_send

46. Trader Funded Permissions

TRADER may:

funded.list_own
funded.read_own
funded.mode.select_once_own
funded.scaling.read_own
funded.reset_order.create_own_if_eligible

47. Funded Mode Selection

Trader may choose:

NON_SCALING
or
SCALING

only when mode is not yet selected and business state allows.

After selection:

no update permission exists

48. Trader Affiliate Permissions

TRADER may:

affiliate.profile.read_own
affiliate.activate_own
affiliate.code.check
affiliate.code.update_own_if_allowed
affiliate.attributions.read_own
affiliate.commissions.read_own
affiliate.payouts.read_own
affiliate.payout.create_own_if_eligible

49. Trader Cannot Set Affiliate Rate

TRADER cannot:

affiliate.commission_override
affiliate.tier_override
affiliate.commission.correct

50. Trader Competition Permissions

TRADER may:

competition.list
competition.read
competition.join_own_if_eligible
competition.leaderboard.read
competition.entry.read_own

51. Trader Cannot Alter Leaderboard

TRADER cannot:

competition.rank.correct
competition.result.force
competition.prize.award
competition.test_participant.create

52. Trader Certificate Permissions

TRADER may:

certificate.list_own
certificate.read_own
certificate.download_own

53. Trader Support Permissions

TRADER may:

support_ticket.list_own
support_ticket.create_own
support_ticket.read_own
support_message.create_own
support_ticket.reopen_own_if_allowed

54. Trader Cannot Read Internal Notes

TRADER cannot access:

support.internal_note
support.internal_escalation
support.agent_presence
support.admin_context

55. Trader Notification Permissions

TRADER may:

notification.list_own
notification.unread_count_own
notification.mark_read_own
notification.mark_all_read_own

56. SUPER_ADMIN Authority

SUPER_ADMIN is the ONLY launch Admin role.
Do NOT create or implement:
- RISK_ADMIN
- FINANCE_ADMIN
- SUPPORT_ADMIN

Customer Support remains a completely separate application and role (SUPPORT_AGENT).

SUPER_ADMIN can operate across platform resources through explicit domain actions:
- Certificates (certificate.list, certificate.read, certificate.regenerate, certificate.revoke with fresh password+TOTP)
- Affiliate overrides (affiliate.override_rate - full replacement rate)
- Coupons (coupon.create, coupon.update, coupon.toggle)
- Transparency corrections (transparency.override_allowed_metric, transparency.revert_override)
- Competition cash payout reviews (competition.payout.review with KYC gate enforcement)

57. SUPER_ADMIN Is Still Constrained

SUPER_ADMIN does not bypass:
- input validation
- state machine
- idempotency
- financial invariants
- payout destination immutability
- ledger immutability
- execution immutability
- audit
- re-auth requirements

58. No "God Mode" Database Editing

SUPER_ADMIN application UI/API must not expose:

raw SQL
arbitrary row editor
generic status setter
generic balance setter
generic ledger editor

59. Admin User Read Permissions

SUPER_ADMIN may:

user.list
user.search
user.read
user.accounts.read
user.challenges.read
user.funded.read
user.payments.read
user.payouts.read
user.support.read
user.security.read
user.audit.read

subject to data minimization where relevant.

60. Admin User Actions

SUPER_ADMIN may:

user.suspend
user.reactivate
user.sessions.revoke_all

with required confirmation/reason/security controls.

61. Admin Cannot Read Passwords

No application permission exists to read:

plaintext password
password hash
refresh secret
TOTP secret
recovery code plaintext
JWT signing private key

62. Admin Session Security

SUPER_ADMIN may manage its own Admin sessions.

Security infrastructure may revoke Admin sessions through privileged system workflow.

63. Admin Challenge Read

SUPER_ADMIN may:

challenge.list
challenge.search
challenge.read
challenge.trade_history.read
challenge.risk.read
challenge.review_queue.read

64. Admin Challenge Review

SUPER_ADMIN may:

challenge.review.approve
challenge.review.hold
challenge.review.reject

only when current lifecycle state allows.

Reason/audit required.

65. Admin Free Challenge Reset

SUPER_ADMIN may:

challenge.reset.free

only for authorized use cases such as:

gift
giveaway
promotion
verified technical compensation

Audit required.

66. Admin Cannot Rewrite Challenge History

No permission exists to:

delete breach
delete failed attempt
rewrite old review
rewrite historical trade

Use correction/reset workflows.

67. Admin Trading Read

SUPER_ADMIN may:

trading_account.list
trading_account.search
trading_account.read
order.read
position.read
trade.read
execution.read
trading.exposure.read

68. Admin Trade Correction

SUPER_ADMIN may:

trade.correct

only through explicit compensating correction workflow.

Requires:

verified technical/calculation reason
evidence
audit

May require fresh re-auth according to security policy.

69. Admin Cannot Directly Edit Fill

No permission exists for:

execution.price.update
execution.pnl.update
execution.delete

Original execution is immutable.

70. Admin Risk Read

SUPER_ADMIN may:

risk.accounts.read
risk.account.read
risk.breaches.read
risk.warnings.read
risk.evidence.read

71. Admin Cannot Arbitrarily Remove Risk

No generic permission:

risk.breach.delete
risk.floor.set
risk.highest_balance.set

Verified correction uses explicit domain corrective workflow.

72. Admin KYC Read

SUPER_ADMIN may:

kyc.queue.read
kyc.case.read
kyc.submission.read
kyc.document.access
kyc.review_history.read

73. KYC Document Access

kyc.document.access is sensitive.

Every access should be:

authorized
short-lived
auditable where required

No permanent public object URL.

74. Admin KYC Review

SUPER_ADMIN may:

kyc.approve
kyc.reject
kyc.request_resubmission

with reason/audit.

75. Admin Payment Read

SUPER_ADMIN may:

payment.list
payment.search
payment.read
payment.provider_reference.read
payment.mismatch.read
refund.read

76. Admin Payment Actions

SUPER_ADMIN may:

payment.mismatch.resolve
payment.refund.create
payment.reconciliation.run

through explicit workflows.

77. Refund Security

Refund creation requires:

state validation
reason
idempotency
audit

Fresh re-auth if classified critical by Auth/Security.

78. Admin Payout Read

SUPER_ADMIN may:

payout.list
payout.search
payout.read
payout.review_history.read
payout.provider_state.read
payout.reconciliation.read

79. Admin Payout Actions

SUPER_ADMIN may:

payout.start_review
payout.approve
payout.reject
payout.cancel
payout.mark_processing
payout.provider_send
payout.mark_paid

subject to state, idempotency and re-auth policy.

80. Admin Cannot Increase Payout

Even with payout.approve:

approved amount <= requested amount
approved amount <= eligible amount

Domain must enforce.

81. Admin Cannot Edit Submitted Destination

SUPER_ADMIN has no:

payout.wallet.update
payout.asset.update
payout.network.update

permission after submission.

Immutability applies to Admin too.

82. Payout Provider Send

payout.provider_send is CRITICAL.

Requires:

valid SUPER_ADMIN session
mandatory Admin 2FA already completed
fresh scoped re-auth
Idempotency-Key
valid payout state
audit

83. Admin Balance Adjustment

Permission:

funded.balance_adjust

or canonical domain equivalent.

Requires:

explicit direction
amount
reason
preview
risk consequence
audit
idempotency

Fresh re-auth recommended/required by critical security policy.

84. Admin Cannot Set Balance Directly

Forbidden:

balance = 12345

through generic mutation.

Use:

credit/debit adjustment

with ledger.

85. Admin Scaling Read

SUPER_ADMIN may:

scaling.review_queue.read
scaling.review.read
scaling.history.read

86. Admin Scaling Decisions

SUPER_ADMIN may:

scaling.approve
scaling.hold
scaling.reject_continue
scaling.reject_breach

87. Scaling Approval Is Server-Computed

Admin cannot submit arbitrary:

new size
new baseline
new drawdown floor

The server calculates approved transition.

88. Admin Affiliate Read

SUPER_ADMIN may:

affiliate.list
affiliate.search
affiliate.read
affiliate.attribution.read
affiliate.commission.read
affiliate.payout.read

89. Admin Affiliate Actions

SUPER_ADMIN may:

affiliate.commission_override
affiliate.payout.review
affiliate.payout.mark_processing
affiliate.payout.mark_paid

according to affiliate/payout rules.

90. Affiliate Commission Correction

If needed, use explicit:

affiliate.commission.correct

workflow with financial/audit evidence.

No raw commission row editing.

91. Admin Coupon Permissions

SUPER_ADMIN may:

coupon.list
coupon.read
coupon.create
coupon.update
coupon.activate
coupon.deactivate

92. Coupon History Protection

Admin cannot rewrite historical:

redemption
purchase attribution
consumed usage

to manufacture a different past checkout.

93. Admin Competition Permissions

SUPER_ADMIN may:

competition.list
competition.read
competition.create
competition.update_allowed
competition.open_registration
competition.start
competition.end
competition.correct
competition.test_participant.create
competition.prize.manage

94. Test Participant Safety

competition.test_participant.create must create explicitly labeled:

TEST
DEMO
SIMULATION

participants.

They cannot win real prizes.

95. Admin Certificate Permissions

SUPER_ADMIN may:

certificate.list
certificate.read
certificate.generate
certificate.revoke_if_supported

according to certificate rules.

96. Admin Fraud Permissions

SUPER_ADMIN may:

fraud.case.list
fraud.case.search
fraud.case.read
fraud.case.assign
fraud.case.note
fraud.case.clear
fraud.case.action
fraud.link_analysis.read

97. Fraud Action

fraud.case.action does not mean arbitrary mutation.

Specific resulting action still needs its own domain permission/state validation.

Example:

suspend user
reject payout

must call those use cases.

98. Admin Audit Permissions

SUPER_ADMIN may:

audit.list
audit.search
audit.read

99. Audit Immutability

SUPER_ADMIN cannot:

audit.update
audit.delete

through application.

100. Admin Ledger Permissions

SUPER_ADMIN may:

ledger.list
ledger.search
ledger.read
finance.summary.read
finance.reconciliation.read

101. Ledger Immutability

No application permission exists for:

ledger.update
ledger.delete

Financial corrections use compensating entries.

102. Admin Transparency Permissions

SUPER_ADMIN may:

transparency.read
transparency.override_allowed_metric
transparency.revert_override

with reason/audit.

103. Transparency Cannot Be Fake

Permission does not authorize fabricated values.

Only legitimate audited correction/override permitted by Business Rules.

104. Admin Platform Settings

SUPER_ADMIN may read/update explicitly supported settings:

platform_limits
country_restrictions
security_retention
execution_overrides
provider_selection
payout_sla

No generic settings blob editor.

105. Admin Platform Mode

Permission:

system.platform_mode.update

High/critical sensitivity.

Requires:

reason
confirmation
fresh re-auth
audit

106. Emergency Disable New Trading

Permission:

system.emergency.disable_new_trading

CRITICAL.

107. Emergency Close All

Permission:

system.emergency.close_all_positions

CRITICAL.

Requires:

explicit typed confirmation
fresh password + TOTP re-auth
reason
Idempotency-Key
audit

108. Provider Configuration

SUPER_ADMIN may update non-secret provider selection/configuration through explicit settings permissions.

Secrets themselves should be managed through secret-management infrastructure.

109. Secret Read Prohibition

No UI permission should expose plaintext:

payment API secret
payout API secret
email API key
database password
JWT signing private key
MT5 credential
wallet signing key

Even SUPER_ADMIN uses secret-management workflow rather than app-readable plaintext where possible.

110. Admin Support Oversight

SUPER_ADMIN may view support cases/context where Admin workflow needs it.

But routine ticket ownership remains Support workspace responsibility.

111. SUPER_ADMIN and Support Ticket Replies

SUPER_ADMIN does not automatically reply as a Support Agent.

If an Admin response must reach customer:

Admin decision
→ support-visible result
→ Support communicates

or an explicitly designed Admin customer-message workflow.

Do not impersonate Support silently.

112. SUPPORT_AGENT Mission

SUPPORT_AGENT may:

investigate
communicate
own tickets
view permission-safe customer context
escalate
resolve/reopen operational cases

It does not receive destructive financial/Admin authority.

113. Base Support Permissions

Recommended launch base bundle:

ticket.list
ticket.read
ticket.claim
ticket.release
ticket.reply
ticket.internal_note
ticket.transfer_allowed
ticket.escalate
ticket.resolve
ticket.reopen
ticket.priority.update_allowed
ticket.category.update_allowed

context.user.read
context.account.read
context.challenge.read
context.funded.read
context.trade.read
context.risk.read
context.payment.read
context.payout.read
context.kyc_status.read
context.competition.read
context.certificate.read
context.prior_tickets.read

114. Support Ticket Ownership

Base agent may normally send customer-facing replies only when:

assigned_agent_id = authenticated agent

or after successful claim.

115. Support Claim

Permission:

ticket.claim

Claim must be atomic.

If already claimed:

DENY / conflict

unless supervisor override permission exists.

Claim never silently overrides ownership. A new ticket becomes `OPEN` on successful claim; any
other lifecycle status is preserved. Supervisor reassign and override are explicit ownership
operations using `support.supervisor.reassign_any` and `support.supervisor.override_owner`;
override requires a reason. Escalation is separate from assignment and does not change ownership.

116. Support Release

Permission:

ticket.release

Base agent may release their own ticket according to workflow.

117. Support Transfer

Permission:

ticket.transfer_allowed

May transfer according to team/agent rules.

Transfer does not grant Admin authority.

118. Support Internal Notes

Permission:

ticket.internal_note

Internal notes are Support/Admin operational data.

Never customer-visible.

119. Support Resolve

Permission:

ticket.resolve

requires:

current ownership or authorized supervisory permission
valid ticket state

120. Support Reopen

Permission:

ticket.reopen

according to ticket state/workflow.

121. Support Priority / Category

May be delegated through:

ticket.priority.update_allowed
ticket.category.update_allowed

All changes are operational/auditable.

122. Support Supervisor Bundle

Selected SUPPORT_AGENT may receive:

support.supervisor.override_owner
support.supervisor.reassign_any
support.supervisor.manage_queue
support.supervisor.manage_templates
support.supervisor.manage_team_views
support.analytics.read_team
support.agents.read_workload

123. Supervisor Bundle Does Not Grant Admin

Still denied:

payout.approve
kyc.approve
challenge.review.approve
trade.correct
funded.balance_adjust
scaling.approve
fraud.case.action
system.platform_mode.update
system.emergency.close_all_positions

124. Support User Context

SUPPORT_AGENT may see permission-safe customer identity:

public user ID
name
email
country
account status
KYC status
created date

as required for ticket resolution.

125. Support Account Context

May read:

public account ID
purpose
model/phase
size
status
Balance
Equity
P&L
risk summary

for the relevant customer.

Read-only.

126. Support Challenge Context

May read:

model
phase
status
target
consistency
scalping contribution
daily risk
max DD
news warnings
review state
reset eligibility/price

127. Support Cannot Review Challenge

Denied:

challenge.review.approve
challenge.review.hold
challenge.review.reject
challenge.reset.free

128. Support Trade Context

May read permission-safe:

trade ID
order ID
execution ID
symbol
side
volume
entry/exit
SL/TP
bid/ask
spread
slippage
commission
swap
P&L
timestamps
risk evidence
feed incident context

129. Support Cannot Correct Trade

Denied:

trade.correct
execution.update
balance.adjust
risk.override

Escalate to SUPER_ADMIN.

130. Support Risk Context

May read:

DailyReference
DailyFloor
HighestBalance/static baseline
risk floor
current Equity
warning history
breach evidence

when relevant.

131. Support Cannot Modify Risk

Denied:

risk.floor.update
risk.breach.delete
risk.state.force

132. Support Payment Context

May read:

payment ID
status
expected amount
received amount
asset
network
detected/confirmed time
mismatch state
safe provider reference if allowed

133. Support Cannot Resolve Payment Mismatch

Denied:

payment.mismatch.resolve
payment.refund.create

Escalate.

134. Support Payout Context

May read:

payout ID
requested amount
approved amount where customer-safe
status
age
SLA
asset
network
masked wallet
review state
paid date
certificate availability

135. Support Payout Destination

Default support visibility:

masked wallet

Full wallet is denied unless a future explicit tightly scoped permission is approved.

136. Support Payout TXID

Support does not see Trader-facing TXID by default.

If reconciliation requires it, that remains Admin/provider-ops data.

137. Support Cannot Decide Payout

Denied:

payout.approve
payout.reject
payout.reduce
payout.cancel
payout.mark_processing
payout.mark_paid
payout.provider_send

138. Support KYC Context

Base support may read:

KYC status
submission timestamp
resubmission-required state
customer-safe resubmission reason
required document type

139. Support KYC Documents

Base SUPPORT_AGENT cannot read raw:

government ID image
selfie
proof of address image
full encrypted identity data

140. Support KYC Decision

Denied:

kyc.approve
kyc.reject
kyc.request_resubmission

141. Support Fraud Context

Support may see a minimal high-level signal such as:

Administrative review in progress

when needed.

142. Support Cannot Read Fraud Graph

Denied by default:

fraud.link_analysis.read
fraud.score.read
fraud.related_users.read
fraud.shared_wallet_users.read
fraud.device_graph.read
fraud.internal_notes.read

143. Support Cannot Take Fraud Action

Denied:

fraud.case.action
user.suspend
payout.reject
challenge.review.reject

unless a future role/permission decision explicitly changes this.

144. Support Security Context

May see limited facts when relevant:

account status
email verified
active session count
recent customer-visible security event

145. Support Cannot Read Auth Secrets

Denied:

password hash
refresh token/hash
JWT
TOTP secret
recovery codes
session secret

146. Support Affiliate Context

May read customer-safe:

affiliate active
code
current rate/tier
attributed purchase count
commission status
affiliate payout status

147. Support Cannot Set Affiliate Rate

Denied:

affiliate.commission_override
affiliate.commission.correct
affiliate.payout.mark_paid

148. Support Competition Context

May read:

competition
entry status
account
rank
performance
risk
prize state
DQ state

149. Support Cannot Correct Competition

Denied:

competition.correct
competition.prize.manage
competition.test_participant.create

150. Support Certificate Context

May see availability/type/date.

May guide user to download.

No unauthorized cross-user certificate access.

151. Support Platform Context

May read normalized operational status when needed:

platform mode
market feed state
known incident
provider degraded state

152. Support Cannot Change Platform

Denied:

system.platform_mode.update
system.emergency.disable_new_trading
system.emergency.close_all_positions
provider.settings.update

153. Resource Scope Types

Authorization should support:

OWN
ASSIGNED
TEAM
ALL
SYSTEM

154. OWN

Resource belongs to authenticated Trader.

155. ASSIGNED

Support ticket is assigned to authenticated Support Agent.

156. TEAM

Support Agent has access to ticket/resource in permitted support team queue.

Read access may be broader than reply ownership.

157. ALL

SUPER_ADMIN platform-wide domain visibility/action where explicit permission exists.

158. SYSTEM

Internal service identity performing approved machine operation.

Not a human role.

159. Read vs Write Scope

A Support Agent may have:

ticket.read = TEAM

but:

ticket.reply = ASSIGNED

This is intentional.

160. Permission Decision Context

Recommended policy input:

principal.id
principal.role
principal.surface
principal.permissions
session.id
session.reauth scopes
resource.type
resource.id
resource.owner
resource.team
resource.status
requested action

161. JWT Claims

JWT may carry:

sub
sid
role
surface
aud
iss
tokenVersion

Avoid placing a huge mutable permission list in long-lived JWT if permissions can change during session.

162. Support Permission Loading

Support permission grants may be:

loaded/cached server-side

with revocation-aware invalidation.

Do not rely forever on stale JWT permission claims.

163. SUPER_ADMIN Role Check

At launch, SUPER_ADMIN capability can be role-derived because it is the only Admin role.

Still use explicit action policies in code for:

reauth
audit
state validation

164. Permission Revocation

If Support permission is removed:

future requests must honor removal promptly

Use token version/cache invalidation/session strategy from Auth/Security.

165. Suspended Principal

A suspended/deactivated principal cannot rely on a previously valid JWT.

Session/account state validation blocks access.

166. Permission Changes Are Audited

Grant/revoke of Support permissions should record:

actor
support agent
permission
before
after
reason
timestamp

167. Who Grants Support Permissions

SUPER_ADMIN manages Support accounts/permissions.

SUPPORT_AGENT cannot grant themselves permissions.

168. Support Account Creation

SUPER_ADMIN may:

support_agent.create
support_agent.activate
support_agent.deactivate
support_agent.permissions.update

according to Admin Portal scope.

169. Support Supervisor Cannot Create Admin

Supervisor permission bundle cannot:

create SUPER_ADMIN
change Admin role
grant admin permissions

170. Admin Provisioning

SUPER_ADMIN identity provisioning is security-sensitive and should be controlled out-of-band/explicitly according to Auth/Security.

Do not provide ordinary public signup for Admin.

171. Critical Action Classes

Recommended sensitivity levels:

STANDARD
SENSITIVE
CRITICAL
EMERGENCY

172. STANDARD

Examples:

read list
search
view dashboard
view trade history
view ticket

Requires authenticated authorization.

173. SENSITIVE

Examples:

challenge review decision
KYC decision
user suspension
payout review
competition correction
coupon configuration
affiliate override

Requires:

authorization
confirmation
reason where applicable
audit

174. CRITICAL

Examples:

payout provider send
refund
balance adjustment
financial correction
provider configuration
security-sensitive settings

Requires:

authorization
explicit confirmation
reason
fresh re-auth where defined
idempotency
audit

175. EMERGENCY

Examples:

disable new trading globally
close all positions globally

Requires strongest controls.

176. Fresh Admin Re-Auth

Fresh re-auth means:

password
+
TOTP

according to 07-AUTH-SECURITY.md.

177. Re-Auth Is Scoped

Re-auth proof should be scoped.

Examples:

PAYOUT_PROVIDER_SEND
BALANCE_ADJUSTMENT
EMERGENCY_CLOSE_ALL
PLATFORM_MODE_CHANGE

Do not use one recent re-auth forever for unrelated critical actions.

178. Re-Auth Expiry

Fresh proof has short expiry defined by Auth/Security.

Expired proof:

ADMIN_REAUTH_REQUIRED

179. Re-Auth Does Not Replace Permission

Valid TOTP does not grant a denied action.

Required:

role/permission
+
re-auth

180. Re-Auth Does Not Replace State Validation

Even with fresh re-auth, payout cannot be sent from invalid state.

181. Re-Auth Does Not Replace Confirmation

Frontend intentional confirmation remains a separate safeguard.

182. Suggested Action Security Matrix

Action

Role

Reason

Confirmation

Fresh Re-Auth

Audit

Read own challenge

TRADER

No

No

No

Normal logs

Place trade

TRADER

No

UX action

Password session

Trade evidence

Request payout

TRADER

No

Yes

Password re-entry

Financial history

Challenge approve

SUPER_ADMIN

Yes

Yes

Usually no

Yes

KYC approve/reject

SUPER_ADMIN

Yes

Yes

Policy-dependent

Yes

User suspend

SUPER_ADMIN

Yes

Yes

Policy-dependent

Yes

Payout approve/reject

SUPER_ADMIN

Yes

Yes

Policy-dependent

Yes

Payout provider send

SUPER_ADMIN

Yes

Yes

Yes

Yes

Refund

SUPER_ADMIN

Yes

Yes

Yes recommended

Yes

Balance adjustment

SUPER_ADMIN

Yes

Yes

Yes

Yes

Trade correction

SUPER_ADMIN

Yes

Yes

Yes recommended

Yes

Scaling decision

SUPER_ADMIN

Yes

Yes

Policy-dependent

Yes

Platform mode change

SUPER_ADMIN

Yes

Yes

Yes

Yes

Emergency close all

SUPER_ADMIN

Yes

Typed confirmation

Yes

Yes

Support owner override

SUPPORT_AGENT + supervisor permission

Yes

Yes

No

Yes

Exact re-auth policy must remain synchronized with Auth/Security.

183. Trader Payout Re-Entry

Trader payout request requires:

current authenticated session
+
password re-entry

This is separate from Admin TOTP re-auth.

184. Field-Level Authorization

Authorization is not only endpoint-level.

Response DTO must also restrict fields.

185. Identity Field Matrix

Field

Trader Self

Support

SUPER_ADMIN

Public User ID

Yes

Yes

Yes

Name

Yes

Yes

Yes

Email

Yes

Yes

Yes

Country

Yes

Yes

Yes

Phone

Own

Limited/permission-safe

Yes if operationally needed

Password Hash

Never

Never

Never

Refresh Secret/Hash

Never

Never

Never

TOTP Secret

Never

Never

Never

Token Version

No

No

Security backend only

186. KYC Field Matrix

Data

Trader

Support

SUPER_ADMIN

KYC Status

Own

Relevant customer

Yes

Submission Date

Own

Yes

Yes

Resubmission Reason

Own/customer-safe

Customer-safe

Yes

Government ID Image

Own upload flow only

No by default

Authorized access

Selfie

Own upload flow only

No by default

Authorized access

Proof of Address Image

Own upload flow only

No by default

Authorized access

Duplicate Identity Links

No

No

Yes

Internal KYC Notes

No

No

Yes

187. Payout Field Matrix

Data

Trader

Support

SUPER_ADMIN

Payout ID

Own

Relevant customer

Yes

Requested Amount

Own

Yes

Yes

Approved Amount

Own

Yes if customer-safe

Yes

Asset/Network

Own

Yes

Yes

Wallet

Submitted own value / masked display

Masked

Full only if operationally required

TXID/Provider Ref

No Trader TXID

No by default

Yes for reconciliation

Fraud Notes

No

No

Yes

Admin Internal Notes

No

Only explicitly support-visible

Yes

188. Trading Field Matrix

Data

Trader

Support

SUPER_ADMIN

Own Trades

Yes

Relevant customer

All

Bid/Ask Evidence

Own relevant

Relevant dispute

All

Spread/Slippage

Own relevant

Relevant dispute

All

Internal Engine Debug

No

No

Restricted operational view

Provider Secret

No

No

No plaintext through normal API

Fraud Correlation

No

No

Yes

189. Audit Field Matrix

Trader:

No platform Admin audit access

Support:

ticket operational history only

SUPER_ADMIN:

platform audit read

Sensitive secrets remain redacted for all.

190. Data Minimization

Having a role that can read an entity does not mean returning every column.

Use purpose-built DTOs:

TraderPayoutDto
SupportPayoutContextDto
AdminPayoutDto

191. Never Reuse Admin DTO for Support

Do not:

fetch AdminPayoutDto
→ hide wallet in React

Support API must return a support-safe server DTO.

192. Server-Side Authorization Layers

Recommended:

Authentication Guard
→ Surface Guard
→ Role/Permission Guard
→ Resource Scope Policy
→ Application Use-Case State Validation
→ Domain Invariants

193. NestJS Authorization

Potential structure:

@RequireRole(...)
@RequirePermission(...)
PolicyGuard
ResourcePolicy

Exact implementation may vary.

Do not hardcode authorization independently in every controller.

194. Example Admin Controller Policy

Conceptual:

POST /admin/payouts/:id/approve

requires:

SUPER_ADMIN
payout.approve
valid Admin session
payout UNDER_REVIEW
reason
idempotency

195. Example Support Controller Policy

POST /support-agent/tickets/:id/messages

requires:

SUPPORT_AGENT
ticket.reply
ticket assigned to caller
valid ticket state

196. Example Trader Controller Policy

POST /trading-accounts/:id/orders

requires:

TRADER
owned account
active/authenticated session

then Engine/domain checks trade state.

197. Repository Is Not Authorization Layer

Repository should not be the only place deciding:

who may perform action

Authorization belongs at application policy/use-case boundary.

Repository still scopes queries safely.

198. Query Scoping

Trader repository/API queries should include ownership where practical:

WHERE account.id = ?
AND account.user_id = authenticatedUserId

rather than fetch-any then forget to check.

199. Support Context Scoping

Support context fetch should be tied to:

authorized ticket/customer relationship

where practical.

Do not create unrestricted /support-agent/users/:id/all-data.

200. Admin Read Scope

SUPER_ADMIN may use cross-user search.

Still use explicit resource endpoints and auditing for highly sensitive access where required.

201. Socket.IO Authorization

Socket authorization follows same surface/resource policies.

202. Trader Socket Rooms

TRADER may join only authorized:

user:<self>
account:<owned account>
symbol:<allowed subscription>

203. Support Socket Rooms

SUPPORT_AGENT may join:

support:agent:<self>
support:ticket:<authorized ticket>

204. Admin Socket Rooms

SUPER_ADMIN may join authorized Admin/system rooms.

Trader/Support token denied.

205. Room Re-Authorization

Session/permission revocation must eventually disconnect or revalidate long-lived sockets.

206. Queue Authorization

Worker queues are not reachable by normal browser roles.

A client cannot submit arbitrary BullMQ jobs.

207. Provider Webhooks

Provider webhook routes use:

provider signature/token

not Trader/Admin/Support roles.

208. Webhook Scope

A valid provider webhook can only invoke the specific normalized provider use case.

It cannot call arbitrary Admin operations.

209. System Jobs

Scheduler/system worker uses machine identity.

System operation should still record:

actor_type = SYSTEM

in audit/evidence where relevant.

210. Impersonation

No launch requirement for:

Admin impersonates Trader
Support impersonates Trader

Do not implement hidden impersonation.

211. Future Impersonation

If later introduced, require:

explicit start/stop
visible banner
read-only by default
strong audit
reason
time limit
no payout/trade/security mutations

and a separate approved design.

212. Delegation

SUPER_ADMIN may grant/revoke Support permissions.

Support Agent cannot delegate their own permission.

213. Permission Bundles

Code/config may define named bundles for convenience:

SUPPORT_BASE
SUPPORT_SUPERVISOR

These are not new RBAC roles.

214. Bundle Expansion

At authorization time, bundle expands to stable permission keys.

Persist explicit grants or bundle version consistently.

215. Bundle Drift

Changing a bundle should not silently create unexpected permissions without audit/deployment review.

216. Permission Registry

Maintain canonical permission registry in:

packages/contracts
or
packages/shared/security

with one source of truth.

217. Permission Type

Use literal union/enum generated from registry.

Avoid arbitrary permission strings across codebase.

218. Permission Metadata

Each permission may define:

key
description
surface
sensitivity
resource scope
requires reason?
requires audit?
requires reauth scope?

219. Permission Example

{
  "key": "payout.provider_send",
  "surface": "ADMIN",
  "sensitivity": "CRITICAL",
  "requiresReason": true,
  "requiresAudit": true,
  "reauthScope": "PAYOUT_PROVIDER_SEND"
}

220. Denied Permission Errors

Recommended error:

FORBIDDEN

or a stable domain-specific permission code.

Do not leak:

"You need the secret SUPER_ADMIN_PAYOUT_SEND permission"

to unauthorized external clients.

221. Admin UI Permission State

Admin button may be disabled/hidden if permission unavailable.

At launch SUPER_ADMIN has all approved Admin domain capabilities, but state/re-auth still controls action.

222. Support UI Permission State

Support workspace should hide/disable:

supervisor controls
team analytics
template management
owner override

when permission not granted.

223. Trader UI State

Trader UI hides actions they cannot perform because of role/ownership/state.

Examples:

no Admin controls
no KYC approve button
no payout edit destination after submit

224. Audit of Denied Attempts

Not every ordinary 403 requires a durable audit record.

Security-significant denied attempts may be logged.

Examples:

Support attempts Admin endpoint
Trader attempts another user's payout
Admin critical action without re-auth
repeated access-control probing

225. Security Event vs Audit

Use:

security event

for suspicious authorization behavior.

Use:

audit

for privileged successful/attempted administrative business actions according to policy.

226. Rate Limits and Permissions

Authorization does not replace rate limiting.

Rate limiting does not replace authorization.

Both apply.

227. CSRF

Valid role/permission does not bypass CSRF for cookie-authenticated state-changing browser requests.

228. CORS

Valid JWT from wrong unapproved browser origin does not bypass Origin/CORS/CSRF policy.

229. Session Revocation

A revoked session cannot continue using old permissions.

230. Token Audience

Permission checks must include expected audience/surface.

Do not accept a correctly signed Trader JWT as Admin just because sub exists.

231. Token Role Tampering

Role/permission claims are server-signed and validated.

Never accept role from:

request body
query string
localStorage user profile
frontend hidden field

232. Resource ID Tampering

Server ignores client userId for ownership when authenticated identity already determines owner.

233. Horizontal Privilege Escalation

Must test:

Trader A → Trader B account
Trader A → Trader B payout
Trader A → Trader B KYC
Trader A → Trader B ticket
Trader A → Trader B certificate

All denied.

234. Vertical Privilege Escalation

Must test:

Trader → Admin
Trader → Support
Support → Admin
Support → financial mutation
Support supervisor bundle → Admin

All denied.

235. Mass Assignment

Request DTOs must not allow unauthorized fields such as:

role
status
approved
isAdmin
balance
riskFloor
payoutStatus
kycStatus

236. Object-Level Authorization

Every ID-based sensitive endpoint needs resource authorization.

Do not protect only route namespace.

237. Function-Level Authorization

Every privileged action endpoint needs explicit permission.

Do not assume "Admin page is protected" is enough.

238. Field-Level Authorization

Every sensitive DTO needs explicit field policy.

Do not send secret field then hide with CSS.

239. State-Level Authorization

Action may be permitted by role but denied by resource state.

Examples:

Approve payout not UNDER_REVIEW
Review challenge not PENDING_ADMIN_REVIEW
Reset funded SCALING account
Trader closes position after account lock

240. Invariant-Level Authorization

Some actions remain impossible even if a caller is authorized.

Examples:

Admin increases payout above requested
Admin edits payout wallet
Admin deletes ledger
Admin deletes execution
Admin converts SCALING to NON_SCALING

These are domain invariants, not permission choices.

241. Ownership Transfer

Trading accounts/challenges are not transferred between Traders through normal Admin/support workflow.

No permission exists.

242. Payout Ownership Transfer

Payout cannot be reassigned to another user.

243. KYC Ownership Transfer

KYC case cannot be reassigned to another Trader identity to solve mismatch.

Use proper correction/review workflow.

244. Support Ticket Ownership vs Customer Ownership

Support ownership:

which agent handles ticket

Customer ownership:

which Trader owns ticket

Do not confuse them.

245. Admin Data Export

SUPER_ADMIN may export explicitly allowed datasets through:

admin.export.create
admin.export.download

if feature is enabled.

246. Export Field Restrictions

Export permission does not bypass field-level controls.

Highly sensitive columns require explicit allowlist.

247. Support Export

Not required by default.

Do not grant broad customer export to SUPPORT_AGENT.

248. Trader Export

Trader may later export own trade/history data if feature exists.

Not automatically implied by read permission.

249. Admin Saved Views

SUPER_ADMIN may manage own Admin saved views.

No security consequence.

250. Support Saved Views

SUPPORT_AGENT may manage own saved views.

Supervisor permission may manage shared team views.

251. Saved View Cannot Escalate Permission

A saved filter referencing restricted fields must be rejected.

Views store preferences, not authorization.

252. Search Authorization

Search results are permission-filtered.

253. Trader Search

Trader does not receive platform-wide user/account search.

254. Support Search

Support global search is limited to support-permitted customer/entity fields.

It must not reveal fraud-linked unrelated users.

255. Admin Search

SUPER_ADMIN may search platform-wide operational identifiers.

Sensitive fields still follow display policy.

256. Analytics Authorization

Trader:

own account analytics

Support:

support operational analytics if permission granted

SUPER_ADMIN:

platform/admin analytics

257. Finance Analytics

Support does not receive company-wide financial analytics.

SUPER_ADMIN does.

Trader receives only own relevant financial/account views.

258. Fraud Analytics

Only SUPER_ADMIN.

Support may receive high-level review indicator, not graph/intelligence.

259. Support Analytics Base

Base SUPPORT_AGENT may see own workload/basic queue data as needed.

Team-wide analytics requires supervisor permission.

260. Sensitive KYC Access Audit

SUPER_ADMIN raw KYC document access should record:

actor
case
document
timestamp
reason where required

261. Sensitive Fraud Access

Fraud graph access is SUPER_ADMIN only.

May be logged/audited depending security design.

262. Secrets and Credentials

No human role should receive plaintext secret material through normal application API.

263. Database Credentials

Never exposed through Admin settings response.

264. Provider Credentials

Admin may know provider is configured and health status.

Secret value should be:

write-only / secret-manager controlled

where possible.

265. TOTP Secret

Only enrollment/verification security workflow may handle it.

Normal Admin read API never returns it.

266. Recovery Codes

Shown only at secure generation time to the owning Admin.

Stored hashed.

No later read permission.

267. JWT Signing Keys

Infrastructure-only.

No RBAC permission exposes them.

268. Audit Log Immutability

No human role can delete audit records through app.

269. Ledger Immutability

No human role can edit/delete ledger history through app.

270. Execution Immutability

No human role can edit/delete original execution through app.

271. Review History Immutability

Challenge/KYC/Payout review history is append-oriented.

Correction/next decision uses new record.

272. Support Message Immutability

Launch recommendation:

sent messages/internal notes cannot be silently edited/deleted

No normal permission for destructive history rewrite.

273. Permission Cache

Permission cache may use Redis.

PostgreSQL remains durable grant truth.

274. Permission Cache Invalidation

On grant/revoke:

invalidate relevant cache

Promptly enforce new policy.

275. Permission Database Model

Launch Support grants may use:

support_agent_permissions(
  support_agent_id,
  permission_key,
  granted_at,
  granted_by_admin_id
)

276. Trader Role Persistence

Trader identity has role/surface implied by Trader account domain.

Do not let user update it.

277. Admin Role Persistence

Admin identity:

role = SUPER_ADMIN

at launch.

No normal UI role dropdown.

278. Permission Migration

Adding a new permission:

define registry
→ define policy
→ update route/use case
→ update UI gating
→ update tests
→ update this document if material

279. Removing Permission

Remove code paths and grants safely.

Do not leave orphaned permission checks that default allow.

280. Feature Flags

Feature flag is not permission.

A feature can be:

enabled

but caller still requires authorization.

281. Platform Mode

Platform mode is not role.

Even SUPER_ADMIN must respect mode/state rules except explicit system-control actions.

282. Business Rule Overrides

Do not create a generic:

business_rule.override

permission.

Every legitimate override/correction needs a named workflow.

283. Break-Glass Access

No launch break-glass role is defined.

Do not implement hidden master account.

284. Future Break-Glass

If operationally required later:

separate design
short-lived
strong MFA
reason
incident ID
full audit
automatic expiry
post-use review

285. Second-Admin Approval

Not required at launch.

Do not invent maker-checker/dual approval.

Security comes from:

2FA
re-auth
confirmation
reason
idempotency
audit
domain invariants

286. Permission Documentation Matrix — High-Level

Capability

TRADER

SUPPORT_AGENT

SUPER_ADMIN

Own Profile

Read/limited edit

Context only

Read

Own Trading

Yes

Read relevant

Read/correction workflow

Other Traders

No

Support-scoped

Yes

Challenge Review

No

No

Yes

KYC Decision

No

No

Yes

Payout Decision

No

No

Yes

Provider Payout Send

No

No

Yes + re-auth

Balance Adjustment

No

No

Yes + re-auth

Fraud Graph

No

No

Yes

Platform Settings

No

No

Yes

Emergency Controls

No

No

Yes + re-auth

Support Ticket Reply

Own customer messages

Assigned tickets

Not automatic Support impersonation

Support Ownership Override

No

Supervisor permission only

Admin oversight

Audit Logs

Own domain history only

Ticket history only

Platform audit

Ledger

Own derived views only

No platform ledger

Read/correction workflows

Raw Secrets

Never

Never

Never through normal API

287. Trader Route Matrix

Route Family

TRADER

/auth/*

Own auth actions

/me/*

Own

/challenge-products

Read

/challenge-orders

Own/create

/challenges

Own

/trading-accounts

Own

/analytics/accounts/:id

Owned account

/kyc/*

Own

/funded-accounts/*

Own

/payouts/*

Own read/request

/affiliate/*

Own

/competitions/*

Public/own join

/certificates/*

Own

/notifications/*

Own

/support/*

Own

/admin/*

DENY

/support-agent/*

DENY

288. Admin Route Matrix

Route Family

SUPER_ADMIN

/admin/auth/*

Admin auth

/admin/users/*

Yes

/admin/trading-accounts/*

Yes

/admin/trades/*

Yes

/admin/risk/*

Yes

/admin/challenge-reviews/*

Yes

/admin/kyc/*

Yes

/admin/payments/*

Yes

/admin/payouts/*

Yes

/admin/scaling-reviews/*

Yes

/admin/ledger/*

Read + explicit corrections elsewhere

/admin/coupons/*

Yes

/admin/affiliates/*

Yes

/admin/competitions/*

Yes

/admin/fraud/*

Yes

/admin/transparency/*

Yes

/admin/audit-logs/*

Read only

/admin/system/*

Yes with sensitivity controls

289. Support Route Matrix

Route Family

SUPPORT_AGENT

/support-agent/auth/*

Own Support auth

/support-agent/queues

Yes

/support-agent/tickets

Permission-scoped

/support-agent/context/*

Support-safe read

/support-agent/analytics

Permission-scoped

/support-agent/agents

Permission-scoped

/admin/*

DENY

Trader mutation routes

DENY

Provider webhooks

DENY

290. Permission Test Strategy

Every protected endpoint requires tests for:

unauthenticated
wrong surface
wrong role
missing permission
wrong owner
invalid resource state
valid request
revoked session
suspended principal

291. Trader Ownership Tests

For every Trader-owned resource:

Trader A own → ALLOW
Trader A accessing Trader B → DENY

292. Admin Isolation Tests

Test:

Trader token on Admin API → DENY
Support token on Admin API → DENY
Admin pre-2FA token on full Admin API → DENY
expired Admin session → DENY
Admin without fresh re-auth on critical action → DENY

293. Support Isolation Tests

Test:

base Support read team ticket → according to policy
base Support reply unassigned ticket → DENY until claim
base Support reply another owner ticket → DENY
supervisor override → ALLOW + audit
Support payout approve → DENY
Support KYC approve → DENY
Support fraud graph → DENY

294. Field-Level Tests

Verify forbidden fields are absent from JSON, not merely null/hidden.

Examples:

SupportPayoutDto has no full wallet
TraderPayoutDto has no TXID
SupportKycDto has no document object path
AdminUserDto has no password hash

295. Mass Assignment Tests

Submit forbidden request fields and ensure ignored/rejected.

Examples:

{
  "status": "PAID",
  "role": "SUPER_ADMIN",
  "balance": "999999999"
}

must not change protected state.

296. Permission Cache Tests

Test:

grant Support supervisor permission
→ action allowed

revoke permission
→ cache invalidated
→ action denied

297. Socket Authorization Tests

Test cross-room attempts:

Trader A account B
Support agent unrelated ticket
Trader joins Admin room
Support joins Admin room

All denied.

298. Re-Auth Tests

For every critical Admin action:

no re-auth
expired re-auth
wrong scope
valid scope
replay/expired session

299. Audit Tests

Sensitive action must create expected audit.

Failed critical action may create security/audit evidence according to policy.

300. Authorization Performance

Authorization should not require many PostgreSQL queries per ordinary request.

Use:

JWT/session validation
cached permission state
properly scoped resource query

without sacrificing revocation correctness.

301. No Authorization DB Query Per Tick

Trading tick processing does not run human RBAC checks per market tick.

Command authorization occurs before accepted command enters Engine ownership boundary.

Engine then applies account/risk/business rules.

302. Admin Search Performance

Admin cross-user search is indexed.

RBAC does not justify full-table scans.

303. Support Search Performance

Support search is permission-safe and indexed.

Do not return unrestricted result then filter thousands of rows in frontend.

304. Error Codes

Recommended:

AUTH_REQUIRED
FORBIDDEN
RESOURCE_NOT_FOUND
SESSION_REVOKED
ACCOUNT_SUSPENDED
ADMIN_2FA_REQUIRED
ADMIN_REAUTH_REQUIRED
RESOURCE_VERSION_CONFLICT

Domain errors remain separate.

305. 401 vs 403

401
→ not validly authenticated

403
→ authenticated but not authorized

Sensitive object ownership may use:

404

to avoid existence disclosure.

306. Permission Denied UX — Trader

Use safe message:

You don't have access to this resource.

Do not expose internal role architecture.

307. Permission Denied UX — Support

May show operational explanation:

Claim this ticket before replying.

or:

Supervisor permission required.

where safe.

308. Permission Denied UX — Admin

Critical action may say:

Re-authentication required.

if role/permission already valid but proof expired.

309. Permission Registry Acceptance Criteria

Complete when:

all permission keys are centrally defined;

no arbitrary permission strings are scattered;

every Support capability maps to a key;

critical Admin operations have metadata;

removed permissions fail closed.

310. Trader Acceptance Criteria

Complete when:

Trader accesses only own private resources;

all ownership checks are server-side;

Trader can trade only owned eligible accounts;

Trader cannot call Admin/Support-Agent APIs;

Trader cannot mutate lifecycle/financial authority fields;

Trader cannot see another user's data.

311. SUPER_ADMIN Acceptance Criteria

Complete when:

only Admin trust domain can access /admin/*;

mandatory 2FA is enforced;

explicit domain actions replace generic row edit;

financial/risk/KYC operations are audited;

critical operations require re-auth;

payout destination remains immutable;

ledger/executions/audit remain immutable;

no second Admin role is invented.

312. Support Acceptance Criteria

Complete when:

only Support trust domain accesses /support-agent/*;

Support gets context, not destructive Admin power;

ticket reply requires ownership;

claim is atomic;

supervisor bundle is permissions, not a fourth role;

raw KYC/fraud data is minimized;

payout/trade/risk/KYC decisions are denied;

escalation is available.

313. Field Security Acceptance Criteria

Complete when:

role-specific DTOs exist;

secrets never appear in API responses;

Support sees masked payout destination;

Trader sees no TXID;

raw KYC access is Admin-only;

fraud graph is Admin-only;

password/TOTP/refresh secrets are inaccessible to all normal roles.

314. Critical Action Acceptance Criteria

Complete when:

confirmation exists;

reason captured;

fresh re-auth applied where required;

idempotency used where required;

audit written;

domain state still validated.

315. Concurrency Acceptance Criteria

Authorization must remain correct under:

Support claim races
permission revoke during active session
user suspension during active session
Admin action double-click
payout decision race
challenge review race

316. Explicit Non-Goals

Do not introduce at launch:

multiple Admin roles
Trader role hierarchy
hidden master role
break-glass account
Admin impersonation
Support impersonation
generic CRUD permission
generic database editor
second-Admin approval
client-side-only authorization
permission based on UI visibility

317. Explicit Do-Not-Grant List — Support

Never grant SUPPORT_AGENT at launch:

payout.approve
payout.reject
payout.provider_send
payment.refund.create
funded.balance_adjust
trade.correct
risk.override
challenge.review.approve
challenge.review.reject
kyc.approve
kyc.reject
scaling.approve
fraud.case.action
ledger.correct
system.platform_mode.update
system.emergency.disable_new_trading
system.emergency.close_all_positions
provider.secrets.read
audit.delete

318. Explicit Do-Not-Grant List — Trader

Never grant TRADER:

admin.*
support-agent.*
user.read_other
trading_account.read_other
payout.approve
kyc.review
challenge.review
balance.adjust
fraud.read
audit.platform_read
provider.manage
system.manage

319. Explicit Impossible Actions

No normal human role should have a permission for:

password_hash.read
refresh_secret.read
totp_secret.read
jwt_private_key.read
ledger_entry.delete
ledger_entry.update
trade_execution.delete
trade_execution.update_original
audit_record.delete
audit_record.update
payout_destination.edit_after_submit
funded_mode.change_after_selection

320. Final Authorization Rule

PropFirm V2 authorization must answer three separate questions:

1. WHO are you?
2. MAY you access this resource/action?
3. IS this action valid in the resource's current business state?

The correct implementation is:

Authentication
→ Surface Isolation
→ RBAC / Permission
→ Ownership / Scope
→ Re-Auth if required
→ State Validation
→ Domain Invariants
→ Transaction / Idempotency
→ Audit

Never:

frontend button visible
→ therefore allowed

Never:

SUPER_ADMIN
→ bypass all invariants

Never:

Support needs more context
→ give Support Admin powers

The launch security model remains deliberately small:

TRADER
SUPER_ADMIN
SUPPORT_AGENT

with explicit permissions, strict resource scopes and default-deny enforcement.

Implementation note: Day 24 enables the existing `SUPPORT_AGENT` trust domain without adding a
fourth role. Support JWTs carry `surface=SUPPORT` and `role=SUPPORT_AGENT`; Trader/Admin/Support JWTs
are rejected across trust surfaces. Support authorization loads current permission assignments from
`support_agent_permissions`, validates them against the server-side Support permission catalog and
denies by default. Supervisor keys augment SUPPORT_AGENT and never grant SUPER_ADMIN authority.
