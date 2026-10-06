30 — Notifications

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

Project: PropFirm V2
Channels at Launch: In-App + Email
Optional Provider Boundary: SMS exists as an abstraction but is not a locked launch channel
Primary UX: Top-right notification bell for Trader; operational notification surfaces for Admin and Support
Delivery Architecture: Domain event / transactional outbox → notification orchestration → durable notification record → EmailProvider / realtime delivery
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document → implementation
Core Rules: NOTIF-001, NOTIF-002, NOTIF-003

1. Purpose

The notification system communicates meaningful platform events without becoming another source of business truth.

It must:

notify from authoritative lifecycle events
avoid duplicate notifications
preserve unread/read state
retry delivery safely
separate transactional/security messaging from marketing
support realtime bell updates
support email delivery
never roll back financial state because email failed
never invent statuses

2. Launch Channels

Supported at launch:

IN_APP
EMAIL

Optional future provider boundary:

SMS

SMS is not a launch requirement.

3. Trader Notification UX

Trader notifications are exposed primarily through the top-right bell.

The bell includes:

unread badge
latest notification list
mark one as read
mark all as read
deep links
timestamp
category
priority indicator where useful

Rule:

NOTIF-001
NOTIF-002

4. No Standalone Notifications Page

There is no dedicated full Notifications route/page at launch.

The bell/dropdown is the primary interface.

Do not create:

/notifications

as a required Trader navigation item.

The backend may still expose paginated notification APIs.

5. Notification Truth

Every notification must be derived from an authoritative domain state/event.

Do not send:

"Payment confirmed"

before payment is actually confirmed.

Do not send:

"Challenge passed"

before SUPER_ADMIN approval.

Do not send:

"Payout paid"

before payout reaches PAID.

Rule:

NOTIF-003

6. Notifications Are Not Business State

A notification record is a communication projection.

It is not authoritative for:

challenge status
account status
payment status
payout status
KYC status
funded status
competition result
security session state

If notification and domain state conflict:

domain state wins

7. Notifications Are Not Audit

Notification history does not replace:

audit log
ledger
payment history
payout history
security event log
support ticket history

Notifications may reference those entities.

8. Domain-Driven Delivery

Canonical flow:

business transaction
→ domain state committed
→ transactional outbox event
→ worker consumes event
→ NotificationOrchestrator decides channels
→ in-app notification persisted
→ email delivery record created if needed
→ realtime event emitted
→ EmailProvider called

9. Financial Transaction Independence

A failed email send must never roll back already-committed:

payment confirmation
challenge creation
payout status
funded state
scaling result
ledger entry
KYC decision
risk breach

Notification delivery is asynchronous.

10. Transactional Outbox

For important state changes:

business write
+
outbox event

must commit in the same database transaction.

Examples:

PAYMENT_CONFIRMED
CHALLENGE_PHASE_APPROVED
CHALLENGE_FAILED
KYC_APPROVED
PAYOUT_PAID
FUNDED_FAILED
SCALING_APPROVED
PASSWORD_CHANGED

11. Notification Event Envelope

Recommended normalized event:

{
  "eventId": "evt_...",
  "eventType": "PAYOUT_PAID",
  "aggregateType": "PAYOUT",
  "aggregateId": "...",
  "userId": "...",
  "occurredAt": "2026-08-29T10:00:00Z",
  "version": 1,
  "payload": {}
}

12. Event ID

eventId must uniquely identify one logical source event.

Retries reuse the same logical event identity.

13. Notification Dedupe Key

Recommended:

notificationType
+
sourceEventId
+
recipient

Example:

PAYOUT_PAID:evt_123:user_456

Unique storage prevents duplicate in-app creation.

14. Email Dedupe Key

Recommended:

templateKey
+
templateVersion
+
sourceEventId
+
recipient

A worker retry must not send the same intended email twice when the original delivery is already known successful.

15. Notification Categories

Recommended canonical categories:

ACCOUNT
SECURITY
CHALLENGE
TRADING
RISK
KYC
PAYMENT
PAYOUT
FUNDED
SCALING
AFFILIATE
COMPETITION
CERTIFICATE
SUPPORT
PLATFORM
MARKETING

16. Priority Levels

Recommended:

LOW
NORMAL
HIGH
CRITICAL

Priority affects presentation and delivery policy.

It must not alter business state.

17. LOW

Examples:

new certificate available
competition reminder
non-critical product update

May be in-app only depending preference.

18. NORMAL

Examples:

challenge account created
payment detected
support response
competition joined

19. HIGH

Examples:

challenge review result
KYC result
payout status
funded failure
password changed

Usually:

IN_APP + EMAIL

20. CRITICAL

Examples:

security compromise signal
password reset success
important account-security event
platform-wide safety notice

Critical notifications cannot be disabled through ordinary user preferences.

21. Delivery Policy Types

Every notification type should define:

required channels
optional channels
priority
preference behavior
deep-link target
template key
dedupe policy

22. Mandatory Transactional Notifications

Important transactional/security events are not marketing.

User marketing opt-out must not disable them.

23. Marketing Consent

Marketing consent is separate.

If:

acceptMarketing = false

the user may still receive:

security notices
payment notices
challenge lifecycle notices
KYC notices
payout notices
legal/platform notices

24. Marketing Notifications

Marketing notifications require valid consent where required.

Examples:

promotional challenge campaign
competition promotion
affiliate promotion
marketing newsletter

25. Unsubscribe

Marketing email should provide compliant unsubscribe/preferences behavior.

Do not add an unsubscribe link to a critical security notice in a way that suggests the user can disable mandatory security events.

26. In-App Notification Record

Recommended fields:

id
user_id
type
category
priority
title
body
deep_link
source_event_id
source_type
source_id
read_at
created_at
expires_at optional
metadata safe JSON

27. In-App Record Constraints

Recommended uniqueness:

UNIQUE(user_id, type, source_event_id)

where semantics guarantee one notification of that type per event.

28. Notification Body

Notification body should be concise.

It should not attempt to replicate the complete underlying domain record.

Example:

Your Phase 1 challenge has been approved.

Deep link opens details.

29. Deep Link Safety

Deep links must be internal and allowlisted.

Valid examples:

/challenges/:id
/payouts?selected=:id
/kyc
/support/tickets/:id
/competitions/:id
/certificates
/settings/security

30. Forbidden Deep Links

Do not persist untrusted arbitrary:

https://attacker.example
javascript:
data:

from domain/user input.

31. Deep Link Authorization

A deep link does not bypass authorization.

Opening:

/challenges/:id

still requires the challenge to belong to the authenticated Trader.

32. Read State

Unread:

read_at = NULL

Read:

read_at = timestamp

33. Mark One Read

API:

POST /notifications/:id/read

must verify ownership.

Repeated request is idempotent.

34. Mark All Read

API:

POST /notifications/read-all

sets all currently unread Trader notifications to read in one bounded operation.

35. Unread Counter

Unread count should come from durable notification state.

Realtime events may update the displayed count optimistically after server confirmation.

36. Unread Count API

Recommended:

GET /notifications/unread-count

Response:

{
  "data": {
    "count": 7
  }
}

37. Bell List API

Recommended:

GET /notifications?limit=20&cursor=...

Order:

createdAt DESC

38. Bell Initial Load

Load:

unread count
+
recent notification page

after authentication.

Do not load entire notification history.

39. Bell Realtime Update

When a new notification is created:

persist notification
→ commit
→ emit notification.created

Browser appends/refreshes.

40. Persist Before Realtime

Do not emit the realtime notification before durable notification record exists.

If socket delivery is lost, the user can recover it through API.

41. Reconnect

On Socket.IO reconnect:

reload unread count
reload recent list if needed

Do not assume all realtime events were delivered.

42. Notification Realtime Room

Trader notifications route through:

user:<userId>

or the canonical user room defined in Realtime Events.

43. Cross-User Isolation

A notification for User A must never be emitted to User B's room.

Authorization/room membership is server-controlled.

44. Trader UI Empty State

When no notifications:

No notifications yet

with simple icon/message.

No fake demo activity.

45. Bell Badge

Suggested behavior:

0
→ hide badge

1–99
→ exact count

100+
→ 99+

This is presentation-only.

46. Bell Sorting

Primary sort:

Newest first

Unread indicator remains visible.

47. Bell Grouping

Optional UI grouping:

Today
Yesterday
Earlier

No business meaning.

48. In-App Notification Expiration

Important transactional/security notifications should not expire prematurely.

Optional low-value notifications may later have expiry.

Exact retention remains configurable/TBD.

49. Email Delivery Record

Recommended:

id
user_id optional
recipient_normalized
template_key
template_version
source_event_id
source_type
source_id
provider
provider_reference
status
attempt_count
next_attempt_at
last_attempt_at
last_error_code
last_error_message_safe
created_at
sent_at
delivered_at optional
failed_at optional

50. Email Delivery States

Recommended:

PENDING
SENDING
SENT
DELIVERED
FAILED_RETRYABLE
FAILED_FINAL
SUPPRESSED

Provider capabilities may not support DELIVERED.

Do not fabricate it.

51. PENDING

Created but not yet attempted.

52. SENDING

Worker currently owns the send attempt.

Stale SENDING jobs must be recoverable after worker crash.

53. SENT

EmailProvider accepted the message.

This does not necessarily prove inbox delivery.

54. DELIVERED

Only use if provider supplies authoritative delivery webhook/event.

55. FAILED_RETRYABLE

Examples:

provider timeout
temporary 5xx
rate limit
temporary DNS/provider failure

56. FAILED_FINAL

Examples:

invalid recipient syntax after validation defect
provider permanent rejection
blocked/suppressed destination
unsupported payload

57. SUPPRESSED

Used when delivery should intentionally not be attempted.

Examples may include:

marketing consent absent
known provider suppression/bounce policy
disabled optional channel

Never suppress mandatory transactional/security email solely due to marketing preference.

58. EmailProvider

All email sending goes through:
EmailProvider (ResendEmailProvider)

Domain modules do not import provider SDK directly.

59. Email Provider Interface

Conceptual:
send(message)
getHealth()
handleWebhook()

Provider-specific response is normalized.
Resend adapter normalizes raw payloads from unknown -> validated -> internal EmailProvider contract.

60. Email Retry

Recommended retry pattern:

attempt 1
→ retry after ~1 minute
→ retry after ~5 minutes
→ retry after ~15 minutes
→ retry after ~1 hour
→ bounded further retries

Exact policy is operational configuration.

61. Retry Jitter

Add jitter to retry delays to avoid synchronized retry storms.

62. Maximum Attempts

Maximum attempts must be bounded/configurable.

After final failure:

FAILED_FINAL

plus alert/operational visibility for critical notification types.

63. No Duplicate Send After Unknown Result

If provider outcome is uncertain:

reconcile provider reference/idempotency if supported

before blindly sending again.

Provider adapter should support safe retry semantics.

64. Email Provider Idempotency

If provider supports idempotency key, use:

emailDeliveryId
or
deterministic send key

65. Email Webhooks

If provider supports:

delivered
bounced
complaint
suppressed

validate webhook authenticity before updating delivery state.

66. Email Bounce

Hard bounce may place address in local/provider suppression for optional email.

Security/account recovery policy must handle unreachable email safely.

67. Email Complaint

Complaint event should suppress marketing and be handled according to provider/legal policy.

Do not suppress essential security communication blindly without a fallback/account recovery policy.

68. Email Template Versioning

Every email type uses a versioned template.

Example:

challenge_phase_approved:v2

69. Template Storage

Templates may live in:

code
template files
approved provider templates

but version/control must be explicit.

70. Template Business Logic

Do not hide core formulas or eligibility logic only inside a template.

Template receives already calculated safe values.

71. Template Inputs

Every template has a typed payload schema.

Example:

PayoutPaidTemplateData

may include:

customerFirstName
payoutDisplayId
amount
asset
paidAt
certificateDeepLink

72. Template Validation

Before send:

validate template payload

If required field missing:

fail notification job safely

Do not send broken placeholders.

73. No Raw Domain Object Injection

Do not pass an entire database entity directly to template rendering.

Use explicit DTO.

74. HTML + Text

Emails should include:

HTML version
plain-text fallback

where supported.

75. Email Branding

Use consistent:

PropFirm identity
logo
typography
safe transactional layout
clear CTA
support footer

Avoid excessive animation/marketing decoration in security/financial email.

76. Email CTA

CTA must link to trusted application routes.

Examples:

View Challenge
View Payout
Review Security
Open Support Ticket
Complete KYC

77. No Sensitive Tokens in Email Body

Do not include:

password
JWT
refresh token
TOTP secret
private provider credentials
full KYC document
full internal fraud evidence

78. Verification / Reset Tokens

Email verification/password reset emails may contain the dedicated single-use verification/reset link/token designed by Auth Security.

Do not use Access JWT.

79. Payout Email Privacy

Payout emails may show:

payout ID
amount
asset
network
masked wallet if useful
status

Do not include:

raw provider secret
internal fraud score
full blockchain provider metadata

80. Payout TXID

Trader-facing payout notification/email does not include blockchain TXID/hash.

This remains consistent with payout product rules.

81. KYC Email Privacy

KYC emails may show:

status
resubmission requirement
safe reason
next action

Do not include:

full ID number
full identity document
duplicate-identity graph
fraud notes

82. Security Email Privacy

Security email may show:

time
approximate location
device/browser
IP when product/security UX permits
action taken
security link

Do not reveal unrelated active sessions/users.

83. Trader Event Matrix — Registration

USER_REGISTERED

Suggested channels:

EMAIL
IN_APP optional after first login

Purpose:

welcome
verification instruction if required

84. EMAIL_VERIFICATION_REQUIRED

Channels:

EMAIL

Contains single-use verification action.

85. EMAIL_VERIFIED

Channels:

IN_APP
EMAIL optional

86. PASSWORD_CHANGED

Priority:

CRITICAL/HIGH

Channels:

IN_APP
EMAIL

Mandatory.

87. PASSWORD_RESET_COMPLETED

Channels:

IN_APP where session exists
EMAIL

Mandatory security event.

88. SUSPICIOUS_LOGIN

Channels:

IN_APP
EMAIL

High priority.

The platform logs/flags unusual login.

Notification must not claim confirmed account compromise unless confirmed.

89. NEW_LOGIN

Optional security notification:

EMAIL
IN_APP

may be enabled by policy.

Do not force OTP merely because it is a new device under the current security rule.

90. SESSION_REVOKED

In-app/email depending cause.

For Admin forced security revocation:

EMAIL recommended

91. LOGOUT_ALL

Security confirmation may be emailed.

Do not expose other sessions' secrets.

92. ACCOUNT_SUSPENDED

Channels:

IN_APP where still viewable before logout
EMAIL

But suspension revokes login/session according to Auth rules.

Email becomes the reliable user communication.

93. ACCOUNT_REACTIVATED

Channels:

EMAIL

and in-app after fresh login.

94. Challenge Event Matrix — Order Created

CHALLENGE_ORDER_CREATED

Channels:

IN_APP optional
EMAIL optional

Useful if payment instructions are required.

95. Payment Awaiting

Do not spam the user repeatedly for every poll.

One meaningful payment-instruction message is sufficient.

Payment Notification Normalization Rule:
All notifications must use normalized PropFirm states (AWAITING_PAYMENT, DETECTED, CONFIRMING, CONFIRMED, MISMATCH_REVIEW, EXPIRED, FAILED).
Do not expose raw Plisio statuses, transaction IDs, callback fields, or provider internals in user-facing notification text.

96. PAYMENT_DETECTED

Channels:

IN_APP

Email optional.

Message should state:

payment detected / confirming

not:

confirmed

97. PAYMENT_CONFIRMED

Channels:

IN_APP
EMAIL

High importance.

98. PAYMENT_MISMATCH_REVIEW

Channels:

IN_APP
EMAIL

Explain:

payment requires manual review

Do not promise refund/credit outcome.

99. PAYMENT_FAILED

Channels:

IN_APP
EMAIL

where the state is actually terminal.

100. PAYMENT_REFUNDED

Channels:

IN_APP
EMAIL

Use actual refund state.

101. CHALLENGE_ACCOUNT_CREATED

Channels:

IN_APP
EMAIL

Include:

model
size
phase
public account ID

No secrets.

102. CHALLENGE_TARGET_REACHED_BUT_HELD

Potential in-app notification only where useful.

Reason may be:

CONSISTENCY_ABOVE_LIMIT
SCALPING_CONTRIBUTION_ABOVE_LIMIT

Message must not say failed.

103. CONSISTENCY_COMPLETION_HOLD

Example message:

Your profit target is reached, but consistency is still above your purchased consistency completion limit (40% v2; 50% v1). Your phase remains active.

104. SCALPING_COMPLETION_HOLD

Example:

Historical scalping contract only: Your profit target is reached, but scalping-profit contribution is above the 20% completion limit. Your phase remains active.

No warning/fail wording.

105. CHALLENGE_REVIEW_PENDING

Channels:

IN_APP
EMAIL optional/high depending UX

State:

PENDING_ADMIN_REVIEW

Trading is locked during review.

106. CHALLENGE_PHASE_APPROVED

Channels:

IN_APP
EMAIL

High.

107. CHALLENGE_NEXT_PHASE_ACTIVATED

Channels:

IN_APP
EMAIL

Include new public account ID.

108. FINAL_CHALLENGE_APPROVED

Channels:

IN_APP
EMAIL

Must state:

KYC required next

not funded already active.

109. CHALLENGE_HELD

Channels:

IN_APP
EMAIL

Use safe Admin-provided trader-facing reason where defined.

110. CHALLENGE_REJECTED

Channels:

IN_APP
EMAIL

High.

111. CHALLENGE_FAILED_RISK

Channels:

IN_APP
EMAIL

High.

May include:

rule type
time
account ID
safe explanation
reset/new challenge deep link

112. NEWS_WARNING

Channels:

IN_APP
EMAIL optional

First challenge news violation warning.

Do not generate a scalping warning event under the current scalping model.

113. CHALLENGE_EXPIRED

Channels:

IN_APP
EMAIL

114. RESET_AVAILABLE

Optional in-app informational notification after eligible failure.

Do not imply reset is free unless it is.

115. RESET_PAYMENT_CONFIRMED

Channels:

IN_APP
EMAIL

116. RESET_ACCOUNT_CREATED

Channels:

IN_APP
EMAIL

Include reset-suffixed public account ID.

117. KYC Event Matrix — Required

KYC_REQUIRED

Channels:

IN_APP
EMAIL

Triggered after final challenge approval.

118. KYC_SUBMITTED

Channels:

IN_APP
EMAIL optional

Confirmation only.

119. KYC_UNDER_REVIEW

In-app useful.

Email optional.

120. KYC_RESUBMISSION_REQUIRED

Channels:

IN_APP
EMAIL

High.

Include customer-safe reason and action.

121. KYC_APPROVED

Channels:

IN_APP
EMAIL

High.

May lead to funded activation flow.

122. KYC_REJECTED

Channels:

IN_APP
EMAIL

High.

Use customer-safe approved reason.

123. Funded Event Matrix — Activated

FUNDED_ACCOUNT_ACTIVATED

Channels:

IN_APP
EMAIL

Include funded public account ID and size.

124. FUNDED_MODE_SELECTED

Channels:

IN_APP
EMAIL

Important because mode is permanent.

Message should explicitly confirm:

NON_SCALING
or
SCALING

125. FUNDED_PAYOUT_ELIGIBLE

Optional notification where useful.

Must be based on authoritative eligibility.

126. FUNDED_FAILED

Channels:

IN_APP
EMAIL

High.

127. FUNDED_RESET_AVAILABLE

Only for eligible failed NON_SCALING accounts.

Never send to failed SCALING account.

128. Scaling Event Matrix — Target Reached

SCALING_TARGET_REACHED

Channels:

IN_APP
EMAIL

High.

Message:

+2% Equity target reached
trading locked
positions being settled / settled

based on actual state.

129. SCALING_PAYOUT_READY

Channels:

IN_APP
EMAIL

Only after authoritative settlement.

130. SCALING_QUALIFYING_PAYOUT_PAID

Channels:

IN_APP
EMAIL

May include:

cycle count 1/2 or 2/2

131. SCALING_REVIEW_PENDING

After second PAID qualifying payout.

Channels:

IN_APP
EMAIL

132. SCALING_APPROVED

Channels:

IN_APP
EMAIL

Include:

new account size
new baseline
new scaling level

133. SCALING_HELD

Channels:

IN_APP
EMAIL

134. SCALING_REJECT_CONTINUE

Channels:

IN_APP
EMAIL

Explain:

account continues at same size/baseline
new 0/2 generation

135. SCALING_REJECT_BREACH

Channels:

IN_APP
EMAIL

High.

136. Payout Event Matrix — Requested

PAYOUT_REQUESTED

Channels:

IN_APP
EMAIL

137. PAYOUT_UNDER_REVIEW

Channels:

IN_APP
EMAIL optional

Meaningful state transition.

138. PAYOUT_APPROVED

Channels:

IN_APP
EMAIL

139. PAYOUT_PROCESSING

Channels:

IN_APP
EMAIL optional

Do not send repeated provider-poll updates.

140. PAYOUT_PAID

Channels:

IN_APP
EMAIL

High.

Include:

amount
asset
paid timestamp
certificate availability

Do not include TXID.

141. PAYOUT_REJECTED

Channels:

IN_APP
EMAIL

High.

Use trader-safe decision reason.

142. PAYOUT_CANCELLED

Channels:

IN_APP
EMAIL

143. Payout Reduced

If approved amount is lower than requested:

PAYOUT_APPROVED_REDUCED

or equivalent notification context.

Clearly state:

requested
approved
forfeited amount if customer-facing policy permits

Do not hide a material reduction.

144. Affiliate Event Matrix — Activated

AFFILIATE_ACTIVATED

Channels:

IN_APP
EMAIL

Include assigned/generated code.

145. AFFILIATE_CODE_CHANGED

Channels:

IN_APP
EMAIL

Security/account confirmation useful.

146. AFFILIATE_COMMISSION_EARNED

In-app recommended.

Email optional or digestable later.

147. AFFILIATE_COMMISSION_REVERSED

Channels:

IN_APP
EMAIL

when material.

Reference refund/reversal safely.

148. AFFILIATE_PAYOUT_REQUESTED

Channels:

IN_APP
EMAIL

149. AFFILIATE_PAYOUT_PAID

Channels:

IN_APP
EMAIL

150. Competition Event Matrix — Registration

COMPETITION_JOINED

Channels:

IN_APP
EMAIL optional

151. COMPETITION_STARTING_SOON

Optional notification.

Timing should be configurable.

Do not over-notify.

152. COMPETITION_STARTED

Channels:

IN_APP
EMAIL optional

153. COMPETITION_ENDED

Channels:

IN_APP
EMAIL optional

154. COMPETITION_PRIZE_AWARDED

Channels:

IN_APP
EMAIL

High.

155. COMPETITION_DISQUALIFIED

Channels:

IN_APP
EMAIL

Use customer-safe reason.

156. Competition Test Accounts

Never send real-prize notifications for:

TEST
DEMO
SIMULATION

participants.

157. Certificate Events

CERTIFICATE_AVAILABLE

In-app recommended.

Email optional.

Types:

Challenge Passed
Funded
Payout
Competition

158. Payout Certificate

Payout certificate is generated for every PAID payout.

Notification may deep-link to Certificates.

159. Support Event Matrix — Ticket Created

SUPPORT_TICKET_CREATED

Channels:

IN_APP
EMAIL optional

160. SUPPORT_AGENT_REPLIED

Channels:

IN_APP
EMAIL

if user is not actively viewing or according to product policy.

Avoid duplicate email for every rapid multi-message burst if batching is enabled.

161. SUPPORT_TICKET_RESOLVED

Channels:

IN_APP
EMAIL

162. SUPPORT_TICKET_REOPENED

Channels:

IN_APP
EMAIL optional

163. Support Internal Notes

Never notify Trader about:

internal note
internal escalation
fraud note
agent-only tag

unless an explicit customer-facing event is created.

164. Platform Notices

Examples:

planned maintenance
important trading outage update
critical provider outage
security incident action

Use only verified platform information.

165. Maintenance Notice

May be:

IN_APP
EMAIL

depending impact/notice period.

166. Trading Disabled Notice

If platform-level trading is disabled and user action is impacted:

IN_APP

and email only when operationally appropriate.

167. Emergency Close-All Notice

If emergency close-all materially affects Trader account:

IN_APP
EMAIL

after authoritative operation state/evidence is available.

Do not send speculative counts/status.

168. System Incident Messaging

Approved incident communication may be emitted to affected users.

Do not let every low-level technical alert become a customer notification.

169. Incident Audience

Audience must be derived from actual impact when possible.

Avoid notifying the whole platform for a narrow issue.

170. Security Notification Rules

High-priority security events include:

password changed
password reset complete
suspicious login
session/security revocation
account suspended/reactivated
critical account security change

171. Suspicious Login Wording

Use:

"We noticed a sign-in that may be unusual."

not:

"Your account was hacked."

unless compromise is actually confirmed.

172. Suspicious Login Content

May include:

time
device/browser
IP
approximate location
security deep link

according to privacy/security policy.

173. Approximate Location

Always label IP-derived location:

Approximate

174. Security CTA

Examples:

Review Sessions
Change Password
Logout All Sessions
Contact Support

175. Password Changed Email

Should say:

If this was you, no action is needed.
If this wasn't you, secure your account immediately.

without exposing password data.

176. Admin Notifications

Admin portal may maintain a separate operational notification center/bell.

It is not the Trader bell.

177. Admin Notification Categories

Recommended:

PAYOUT_REVIEW
PAYMENT_MISMATCH
KYC_REVIEW
CHALLENGE_REVIEW
SCALING_REVIEW
FRAUD
SUPPORT_ESCALATION
SYSTEM
PROVIDER
SECURITY
INCIDENT

178. Admin Review Queue Notifications

Important new review items may generate:

Admin in-app notification
queue count update

Do not send an email for every routine queue item by default.

179. Critical Admin Alerts

Examples:

market feed down
payment provider outage
payout provider uncertainty
Engine unhealthy
database integrity issue
admin brute-force spike
security incident
emergency operation failure

These belong primarily in observability/incident systems.

Admin in-app/email may supplement them.

180. Admin Notification Truth

Admin notices must be based on:

actual queue/system/provider state

not frontend assumptions.

181. Support Notifications

Support app has operational notifications separate from Trader.

Examples:

ticket assigned
customer replied
urgent ticket
SLA at risk
SLA overdue
escalation returned
ownership changed

182. Support Ticket Notification Deep Link

Deep link opens:

/support workspace ticket

with exact ticket selected.

183. Support SLA Notification

Do not confuse:

support SLA

with:

payout SLA

184. Support Notification Preferences

Agents may control non-critical sounds/desktop indicators.

Critical queue/escalation events may remain mandatory per operations policy.

185. Admin/Support Email

Routine internal work should not flood email.

Prefer:

in-app/realtime queue state

for high-frequency operational items.

Email is best for:

critical security
incident escalation
important assignment outside active app

186. Launch Notification Preferences Rule

Launch rule: NO user notification preference center.
Do NOT create:
- user_notification_preferences table
- notification preference API
- notification preferences page
- per-user email/in-app toggle system

Operational email suppression for hard bounce, spam complaint, provider suppression is maintained separately for deliverability.

187. Mandatory Channels

Users cannot disable critical notifications required for:

security
account access
payment
payout
KYC
challenge terminal state
legal/platform safety

where email/in-app is designated mandatory.

188. Optional Channels

Examples that may become user-configurable:

competition reminders
affiliate commission earned
certificate available email
product tips
marketing

189. Preference Resolution

Conceptual:

event policy
+
mandatory channel rules
+
user preference
+
marketing consent
+
deliverability state
→ channels

190. Preference Snapshot

If delivery behavior depends on preference, resolve preference when the notification job is created/sent according to product policy.

Do not later claim a suppressed message was delivered.

191. Marketing vs Transactional Classification

Every email template must be classified:

TRANSACTIONAL
SECURITY
MARKETING
INTERNAL_OPERATIONAL

192. Marketing Misclassification

Do not classify promotional email as transactional merely to bypass consent/unsubscribe rules.

193. Notification Localization

Launch language may be English.

Architecture should allow:

locale
template locale

later.

Do not embed business logic in translation strings.

194. Locale Fallback

If a locale template is unavailable:

fallback to approved default language

Do not fail critical notification unnecessarily.

195. Time Rendering

Stored timestamps:

UTC

Display may use:

user local
broker time where rule explanation requires it

Emails should clearly label relevant timezone.

196. Money Rendering

Use server-provided decimal strings.

Format:

$1,000.00
1,000.00 USDT

as appropriate.

Do not recalculate financial result in template.

197. Account IDs

Prefer user-facing public IDs in notification content.

Example:

2S1P000421
F0000421

Internal UUID should not be shown unless operational support needs it.

198. Sensitive Error Details

Do not include raw:

provider response
database error
fraud score
internal incident root cause
stack trace

in customer notifications.

199. Notification Worker

Recommended worker responsibilities:

consume outbox/domain event
load notification policy
resolve recipient
resolve preferences
create in-app record idempotently
create email delivery idempotently
emit realtime
send/retry email
record outcome
metrics/logging

200. Domain Module Responsibility

Domain module emits meaningful event.

Example:

PayoutPaid

It does not directly:

render HTML
call SendGrid/SMTP
increment unread badge

201. NotificationOrchestrator

Maps:

domain event
→ notification type
→ recipient
→ channels
→ template
→ deep link
→ priority

202. Event-to-Notification Mapping

Keep mapping explicit.

Do not rely on:

event name magically equals email template name

without validated policy.

203. One Event May Produce Multiple Notifications

Example:

PAYOUT_PAID

can produce:

Trader in-app
Trader email
Admin operational update
certificate generation event

Each is separately idempotent.

204. One Notification May Reference Multiple Events

Avoid this at first.

Digest notifications may later aggregate many low-priority events.

Critical events should remain individually traceable.

205. Notification Ordering

Use source occurredAt and durable creation order.

Do not rely on worker completion time alone.

206. Out-of-Order Delivery

If events arrive out of order:

notification body must not overwrite domain state

Example:

if PAYOUT_PAID is processed before a delayed PAYOUT_PROCESSING event:

do not create misleading "processing" notification after paid

Notification policy should validate current terminal state where necessary.

207. Terminal-State Suppression

For stale earlier lifecycle events, suppress notification when current state already advanced and sending it would mislead.

Record suppression reason.

208. Notification Correction

If a notification was factually wrong due to verified system error:

do not silently edit sent email

Create a corrective notification if customer communication is required.

In-app text may preserve original or support explicit corrected state depending product policy.

209. Notification Deletion

Trader does not need notification deletion at launch.

Read state is sufficient.

210. Email Immutability

Already-sent email cannot be recalled reliably.

Therefore event/state validation must occur before send.

211. Failure Classification

Notification failures fall into:

RENDER_FAILURE
RECIPIENT_INVALID
PROVIDER_TIMEOUT
PROVIDER_RATE_LIMIT
PROVIDER_REJECTED
WEBHOOK_INVALID
DUPLICATE_SUPPRESSED
STALE_EVENT_SUPPRESSED
POLICY_SUPPRESSED

212. Retryable Classification

Retry:

timeout
temporary provider unavailable
rate limit
transient network error

213. Non-Retryable Classification

Normally final:

bad template
invalid payload
known permanent invalid recipient
blocked template configuration

after code/config issue is surfaced.

214. Dead-Letter / Failed Queue

After bounded attempts, move/mark delivery as:

FAILED_FINAL

and surface in operations.

Do not retry forever.

215. Manual Retry

SUPER_ADMIN/authorized operator may retry a failed delivery if the underlying problem is fixed.

Manual retry must preserve original delivery identity/history.

Do not create an unrelated duplicate send.

216. Resend

A deliberate customer-requested resend may create a new delivery attempt/version with explicit reason.

Examples:

resend verification email
resend password-reset email

Single-use token security rules still apply.

217. Verification Resend

Resending verification should supersede/expire previous token according to Auth Security policy.

Notification system must not independently decide token validity.

218. Password Reset Resend

Auth module creates reset token.

Notification module only delivers it.

219. Email Rate Limits

Public resend endpoints are rate limited according to Auth Security.

Notification worker retries are not counted as new user resend requests.

220. Provider Rate Limits

EmailProvider adapter should respect provider throughput/rate-limit headers.

Use queue backpressure.

221. Queue Priorities

Suggested worker queues:

SECURITY_CRITICAL
TRANSACTIONAL_HIGH
TRANSACTIONAL_NORMAL
MARKETING_LOW

Critical security/payment/payout notices should not sit behind a giant marketing batch.

222. Queue Isolation

Marketing campaign volume must not starve:

password reset
email verification
payout
KYC
security

delivery.

223. Worker Concurrency

Configure based on provider limits.

Do not use unbounded concurrency.

224. Backpressure

If email provider is slow:

queue grows
metrics alert
critical queue prioritized

Business API remains operational.

225. Provider Outage

During provider outage:

persist notifications
queue email deliveries
retry
show operational health

Do not mark email as SENT.

226. In-App During Email Outage

In-app notifications can continue if database/API/realtime are healthy.

Email outage does not invalidate in-app state.

227. Realtime Outage

If Socket.IO unavailable:

notification record remains durable

On reload/reconnect:

bell API shows it

228. Database Outage

If durable notification creation cannot be persisted:

outbox remains authoritative retry source

Do not emit transient-only user notification and lose durable record.

229. Outbox Lag

Track delay:

business event occurred
→ notification job created

High lag should alert operations.

230. Email Latency

Track:

delivery record created
→ provider accepted

by category/priority.

231. Notification Metrics

Recommended:

notifications_created_total
notifications_deduped_total
notifications_suppressed_total
notification_unread_count aggregate
notification_outbox_lag_seconds
email_send_attempts_total
email_sent_total
email_failed_total
email_retry_total
email_provider_latency_seconds
email_queue_depth
email_oldest_pending_age
realtime_notification_emit_failures

232. Metric Labels

Safe low-cardinality labels:

notification_type
category
priority
channel
status
provider

Do not label metrics by:

userId
email
wallet
ticketId

233. Logging

Log:

eventId
notificationId
deliveryId
type
category
channel
provider
attempt
result
correlationId

234. Log Redaction

Never log:

password reset token
verification token
JWT
refresh token
email body containing sensitive token
TOTP
provider key
full KYC data

235. Email Address Logging

Prefer masked/hashed email in ordinary logs.

Full recipient may appear only in restricted delivery/debug records where necessary.

236. Alerting

Alert on:

critical email queue age
provider outage
high final-failure rate
password reset delivery failures
verification delivery failures
payout notification failures spike
outbox lag
notification worker stopped
webhook validation failures

237. Admin Notification Health

Admin system health may display:

email provider
queue depth
oldest pending
send success rate
last successful send

No provider secrets.

238. Support Notification Health

Support may see:

Email delivery delayed

for customer troubleshooting where permission allows.

Do not expose provider internals.

239. Email Delivery Visibility — Trader

Trader generally does not need to see email delivery telemetry.

In-app status remains domain truth.

240. Verification Email Troubleshooting

Support may see safe facts such as:

verification email requested
last send status
last send time

without seeing token.

241. Password Reset Troubleshooting

Support should not be able to access/reset password token.

May see:

reset email requested
delivery status

if permission allows.

242. Notification Retention

Exact retention period is not yet locked.

Treat as configurable policy.

Do not hardcode an arbitrary legal retention period.

243. Email Delivery Retention

Delivery telemetry retention may differ from:

notification records
security events
audit
financial records

244. Marketing Retention

Marketing delivery/consent records may have legal requirements.

Legal/privacy review required before production.

245. Transactional Retention

Important financial/security communication history should be retained long enough for:

customer dispute
support investigation
incident review

Exact period remains policy-defined.

246. User Deletion

Privacy deletion/anonymization may anonymize notification PII while preserving required legal/financial evidence.

Do not cascade-delete underlying business records.

247. Email Body Storage

Prefer storing:

template key/version
payload reference/safe metadata
delivery state

rather than full rendered email forever.

If full body is retained for support/legal reasons, apply strict retention/privacy controls.

248. Notification Metadata

Metadata must be bounded.

Do not store whole domain entities inside notifications.metadata.

249. No Secret Metadata

Never include:

wallet private data
password/token
provider secret
KYC image
fraud graph

in notification metadata.

250. Notification API

Trader:

GET  /notifications
GET  /notifications/unread-count
POST /notifications/:id/read
POST /notifications/read-all

251. Pagination

Use cursor pagination.

Default:

20

Suggested max:

100

252. Notification Filters

The bell does not require complex filters.

Backend may support:

unread
category
from
to

253. API Ownership

Trader may read/mark only their own notifications.

254. API Read Idempotency

Mark-read operations are idempotent.

Repeated call returns current read state.

255. API Response DTO

Example:

{
  "id": "...",
  "category": "PAYOUT",
  "type": "PAYOUT_PAID",
  "priority": "HIGH",
  "title": "Payout paid",
  "message": "Your payout has been completed.",
  "read": false,
  "createdAt": "2026-08-29T10:00:00Z",
  "deepLink": "/payouts?id=..."
}

256. Internal Worker APIs

Notification jobs are internal.

Do not expose:

POST /notifications/send-any-email

to normal Trader clients.

257. Admin Manual Notification

A generic Admin broadcast feature is not automatically required.

If introduced:

explicit audience
approved template
preview
confirmation
audit
rate/volume safety

must be defined.

258. No Arbitrary HTML Broadcast

Do not give Admin a raw unrestricted HTML email editor tied directly to all users at launch.

259. Platform Broadcast

For critical platform notices, use controlled template + audience rules.

260. Announcement Scheduling

Not a locked launch requirement.

If added later, use worker scheduling and audited Admin action.

261. No Notification Preferences Table at Launch

Launch constraint:
Do NOT create a user_notification_preferences table or user toggle system at launch. All transactional notifications are mandatory.

262. Marketing Consent Source

Marketing consent remains canonical in user/profile consent data.

Do not create a conflicting independent boolean without reconciliation.

263. Email Suppression Table

Optional:

email_hash
reason
source
created_at
expires_at

Use for provider bounce/complaint operational handling.

Do not suppress account recovery/security mail without clear fallback policy.

264. Template Registry

Recommended code/config registry:

notificationType
templateKey
templateVersion
category
priority
requiredChannels
optionalChannels
deepLinkBuilder
payloadSchema

265. Template Version Upgrade

New business wording:

v1 remains historical
v2 used for future events

Do not rewrite old delivery history to v2.

266. Template Preview

Admin/dev tools may preview with test data.

Clearly label:

TEST PREVIEW

Never send preview as a real lifecycle notification.

267. Test Recipient Safety

Staging/test must not send real production customer email accidentally.

Use:

provider sandbox
allowlist
email sink

268. Environment Separation

Use separate:

local
test
staging
production

provider credentials/configuration.

269. Local Development

Preferred:

Mailpit / MailHog / local email sink

or a mock EmailProvider.

No paid provider required for local development.

270. Test EmailProvider

Must support:

capture sent messages
simulate timeout
simulate permanent failure
simulate retryable failure
simulate provider acceptance

271. No Production Secret in Local

Do not use production email API key in local/test.

272. Notification Security

Notification payload must be treated as user-visible.

Never put hidden internal data in a payload merely because frontend does not render it.

273. Email Header Injection

Validate:

recipient
subject variables
reply-to

to prevent header injection.

274. HTML Injection

Escape/sanitize user-derived template variables.

Do not inject raw support message/customer text into HTML unsafely.

275. URL Construction

Construct email links from trusted environment base URL + validated path.

Do not accept full URL from user/domain metadata.

276. CSRF

Mark-read endpoints are state-changing browser requests and use normal API CSRF protection.

277. Rate Limiting

Notification read APIs use ordinary authenticated limits.

Resend endpoints use stricter Auth Security rate limits.

278. Email Enumeration

Verification/reset resend responses must remain account-enumeration safe.

Notification system must not leak:

"email does not exist"

through provider response.

279. Provider Webhook Security

Validate email provider webhook signature/token.

Reject unauthenticated delivery-status updates.

280. Webhook Idempotency

Duplicate provider delivery webhook must not duplicate state transitions.

281. Realtime Security

Only authenticated authorized users join their notification room.

Session revocation should disconnect socket according to Auth/Realtime docs.

282. Notification Content Review

Financial/security templates should receive stricter review than marketing copy.

283. Copywriting Rule

Use precise language.

Avoid:

"Guaranteed"
"Instant"
"Successfully paid"

unless the exact state supports it.

284. Error Message vs Notification

An API error is immediate request feedback.

A notification is durable lifecycle communication.

Do not create a persistent notification for every validation error.

285. Trade Rejection Notifications

Do not create a bell notification for every:

insufficient margin
invalid volume
position limit rejection

Trading terminal already displays command result.

Only meaningful account/risk lifecycle events should persist.

286. Live P&L Notifications

Do not notify for every P&L update/tick.

287. Daily Risk Warnings

If product later adds configured proactive risk-warning thresholds, they require explicit Business Rules.

Do not invent 80%/90% warning thresholds in notification code.

288. Challenge News Warning

Current explicit first-warning event may notify.

No additional unapproved risk warnings.

289. Scaling Target Notification

Only after authoritative target claim.

Do not notify based on frontend-calculated Equity.

290. Payout Eligibility Notification

If emitted, eligibility must be server-calculated.

Do not notify from cached frontend balance.

291. Deep Link After Terminal State

A notification deep link must still work if lifecycle advanced.

Example:

PAYOUT_APPROVED notification

opened after payout becomes PAID should show current payout page, not stale modal assuming APPROVED.

292. Notification Timestamp

Show:

event occurred at

or notification created at according to UX.

Prefer source event time for lifecycle context.

293. Delayed Notification

If delivery is delayed, do not alter event timestamp to pretend it occurred recently.

294. Duplicate Browser Tabs

Notification realtime may arrive in multiple tabs.

Each tab must not trigger duplicate API writes/email.

Server notification record remains one.

295. Browser Notification API

Native browser push/desktop notifications are not a locked launch requirement.

Do not assume permission prompts.

296. Mobile Push

Native mobile push is not a locked launch requirement.

Architecture may later add:

PushProvider

through the same notification orchestration.

297. SMS

SMS remains future/optional.

Do not send SMS at launch simply because SMSProvider abstraction exists.

298. WhatsApp/Telegram

Not launch channels.

Require product/security/provider approval before introduction.

299. Notification Digest

Not required at launch.

If introduced later, suitable for:

low-priority affiliate updates
competition reminders
marketing

Never delay urgent security/financial events into a daily digest.

300. Admin Daily Digest

Optional future feature.

Not required by this document.

301. Support Digest

Operational support should rely on live queues, not daily digest for urgent tickets.

302. Accessibility — Bell

Bell button requires:

accessible name
keyboard access
focus state
unread count announced appropriately

303. Accessibility — New Notification

Do not aggressively announce every realtime notification to screen reader.

Use polite live region for important changes.

304. Color

Unread/priority state must not rely only on color.

Use:

dot/icon/text/weight

with accessible contrast.

305. Motion

Bell opening and new-item insertion should use subtle motion.

Respect:

prefers-reduced-motion

306. Mobile Bell

On mobile, bell may open:

sheet/drawer

instead of tiny dropdown.

No full standalone route required.

307. Responsive List

Notification item must keep:

title
body preview
timestamp
unread state

readable without horizontal scrolling.

308. Loading State

Use skeletons for initial bell load.

Do not show spinner forever when API fails.

309. Error State

If list fails:

Unable to load notifications
Retry

Do not clear unread count incorrectly.

310. Offline State

If browser offline:

show last loaded list
mark freshness if needed

Mark-read action may retry safely once connectivity returns.

311. Mark Read Optimistic UI

May optimistically update locally, but reconcile on server error.

312. New Notification Toast

Optional:

brief toast

for high-priority in-app events while user is active.

Bell record remains durable.

313. Toast vs Bell

Toast is ephemeral.

Bell notification is durable.

Do not use toast-only delivery for important lifecycle events.

314. Security Toast

Avoid showing sensitive security information in a transient toast on a shared screen.

Use generic text + bell/email.

315. Notification Testing — Unit

Test:

event mapping
channel policy
preference resolution
template payload
deep-link generation
dedupe key
priority
stale-event suppression

316. Notification Testing — Integration

Test:

outbox consumed
notification persisted
email delivery created
realtime emitted after persistence
retry updates status
provider webhook updates delivery

317. Notification Testing — Idempotency

For every important event:

same event once
same event twice
parallel duplicate processing
worker crash after persistence
worker crash after provider acceptance

No duplicate user notification/email.

318. Notification Testing — Lifecycle Truth

Test:

PAYOUT_PAID only after PAID
CHALLENGE_APPROVED only after Admin approval
KYC_APPROVED only after actual approval
SCALING_APPROVED only after Admin decision
PAYMENT_CONFIRMED only after provider-normalized confirmation

319. Challenge Notification Tests

Include:

account created
review pending
approved
next phase
final approval → KYC
held
rejected
risk fail
expired
news warning
consistency hold wording
scalping hold wording
reset created

320. Scalping Notification Test

Explicitly verify:

Historical scalping contract only: scalping >20%
→ completion hold message

and never:

first scalping warning
second scalping failure

321. Payment Notification Tests

detected != confirmed
confirmed
mismatch
refund
duplicate webhook

322. Payout Notification Tests

requested
under review
approved
reduced
processing
paid
rejected
cancelled
no TXID

323. KYC Notification Tests

required
submitted
resubmission
approved
rejected
PII redaction

324. Security Notification Tests

password changed
password reset
suspicious login
logout all
suspension
reauth/session revocation where applicable

325. Preference Tests

marketing disabled
optional email disabled
mandatory security still sent
mandatory payout still sent
competition reminder disabled

326. Email Failure Tests

timeout
5xx
rate limit
hard failure
max attempts
provider recovery
manual retry

327. Provider Webhook Tests

valid signature
invalid signature
duplicate webhook
delivered
bounce
complaint

328. Realtime Tests

correct user room
cross-user isolation
reconnect
duplicate event
socket down
notification persists

329. API Tests

list own
cannot list another user
mark own read
cannot mark another user
read-all
unread count
pagination
CSRF
rate limit

330. Accessibility Tests

Verify:

keyboard bell
focus
screen reader label
unread status
reduced motion
mobile sheet

331. Load Tests

Test:

1,000 logged-in users
burst of challenge failures
burst of payout events
competition broadcast
provider slowdown
email queue backlog
Socket.IO fanout

332. Midnight Burst

Challenge Daily Risk reset should not normally generate a notification per account.

Do not create unnecessary midnight notification flood.

333. Incident Burst

Large incident notification must be queue/backpressure safe.

Critical security/password-reset queue remains prioritized.

334. Notification Acceptance Criteria — Trader UX

Complete when:

top-right bell exists;

unread badge works;

recent list loads;

mark one read works;

mark all read works;

deep links work;

no dedicated Notifications page is required;

mobile drawer/sheet works;

reconnect restores unread state.

335. Notification Acceptance Criteria — Architecture

Complete when:

domain events drive notifications;

transactional outbox protects delivery intent;

in-app notification persists before realtime;

email sending is async;

business transaction does not fail because email fails;

worker retries are bounded;

provider abstraction is used.

336. Notification Acceptance Criteria — Idempotency

Complete when:

source event has stable identity;

duplicate worker delivery does not duplicate in-app record;

duplicate worker delivery does not duplicate successful email;

provider webhook is idempotent;

manual resend is explicit.

337. Notification Acceptance Criteria — Security

Complete when:

mandatory security notifications cannot be disabled by marketing opt-out;

tokens/secrets never appear in logs;

deep links are trusted/authorized;

provider webhook is authenticated;

cross-user notification leakage is tested;

KYC/fraud/private data is minimized.

338. Notification Acceptance Criteria — Challenge

Complete when:

payment-confirmed/account-created events notify correctly;

review pending is distinct from pass;

final approval directs to KYC;

consistency/scalping holds are not labeled failed;

first news violation may warn;

second news violation can notify failure;

reset/new account can notify.

339. Notification Acceptance Criteria — Payout

Complete when:

meaningful states notify;

paid means actually PAID;

reduced amount is communicated accurately;

wallet/provider secrets are not exposed;

TXID is absent from Trader messaging;

payout certificate is linked when available.

340. Notification Acceptance Criteria — KYC

Complete when:

KYC required after final challenge approval;

resubmission includes safe reason;

approved/rejected is accurate;

private documents never appear in notification content;

duplicate identity/fraud graph is not exposed.

341. Notification Acceptance Criteria — Admin

Complete when:

review/system notification stream is separate from Trader;

high-volume queues do not flood Admin email;

critical system/security alerts can surface;

Admin notices do not replace observability/incident alerts.

342. Notification Acceptance Criteria — Support

Complete when:

ticket assignment/customer reply/SLA/escalation notices are available;

ticket link opens exact workspace context;

internal notes do not notify customer;

Support alerts do not reveal restricted fraud/KYC data.

343. Explicit Non-Goals at Launch

Do not introduce without approval:

standalone Trader Notifications page
SMS as mandatory launch channel
WhatsApp notifications
Telegram notifications
native mobile push
browser push permission flow
AI auto-generated customer notifications
daily digest
automatic marketing campaigns
arbitrary Admin HTML broadcast
notification-based business state

344. Explicit TBD Items

Still configurable/TBD:

exact notification retention period
exact email delivery retention period
exact optional preference-center scope
exact low-priority email defaults
exact EmailProvider
exact retry count/backoff values
exact competition reminder timing
exact support email-batching behavior

Do not convert these into permanent business rules without approval.

345. Final Notification Rule

The correct sequence is:

authoritative business state
→ durable domain/outbox event
→ idempotent notification
→ asynchronous delivery
→ realtime presentation

Never:

frontend guess
→ optimistic email
→ later try to make domain state match

A notification must be:

truthful
timely
permission-safe
deduplicated
recoverable
auditable where necessary

The notification system exists to communicate PropFirm V2 state.

It never creates that state.
