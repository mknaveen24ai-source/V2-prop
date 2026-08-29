30 — Notifications

1. Channels

In-app

Email

SMS provider boundary exists but SMS is not a locked launch requirement.

2. In-App UX

Top-right bell:

unread badge,

list/dropdown,

mark read,

mark all read,

deep links.

No standalone notifications page required.

3. Important Email Events

registration,

email verification,

challenge purchase/payment,

challenge review/pass/fail,

KYC,

payout status/paid,

password/security,

suspicious login,

important platform notices.

4. Domain-Driven Delivery

business transaction
→ outbox/domain event
→ notification record/job
→ worker
→ EmailProvider
→ realtime in-app event

Email failure must not roll back completed financial transaction.

5. Notification Record

Fields:

id
user_id
type
title
body
deep_link
read_at
created_at

6. Email Delivery Record

Track:

template,

recipient,

status,

attempts,

provider ref,

last error,

sent time.

Do not store provider secret.

7. Idempotency

One business event should not send duplicate user notification because worker retries.

Use source event/idempotency key.

8. Templates

Versioned templates.

Do not put core business calculations only in email template.

Use server-calculated values.

9. Security Notifications

High priority:

password changed,

suspicious login,

admin/security event relevant to user,

session/logout-all if product UX includes it.

10. Payout

Notify meaningful transitions.

Trader-facing paid message does not include blockchain TXID.

11. Challenge

Notify:

payment confirmed/account created,

review pending where useful,

phase approved/held/rejected,

breach/fail,

next phase activation,

KYC required after final approval.

12. Realtime

In-app notification saved first, then Socket.IO push.

Reconnect reads unread list from API.

13. Preferences

Marketing consent is separate from transactional/security notifications.

Do not allow marketing opt-out to suppress critical security/financial notices.

Detailed preference center is TBD.

14. Retention

Exact notification/email delivery retention is TBD.

Do not use notification rows as audit ledger.