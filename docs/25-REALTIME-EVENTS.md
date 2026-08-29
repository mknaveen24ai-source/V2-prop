25 — Realtime Events

Transport: Socket.IO
Principle: realtime is delivery, not durable truth.

1. Channels / Rooms

Recommended:

user:<userId>
account:<accountId>
symbol:<symbol>
admin
support:ticket:<ticketId>

Server authorizes every join.

2. Event Envelope

Recommended:

{
  "type": "account.updated",
  "version": 1,
  "occurredAt": "ISO-8601",
  "sequence": "123",
  "data": {}
}

Use stable names and version intentionally.

3. Quote Events

market.quote
market.feed-status

Payload:

symbol,

bid,

ask,

provider timestamp,

server timestamp.

Browser receives only subscribed symbols.

4. Quote Throttling

Engine may process every valid tick.

UI broadcast recommended:

4–10 updates/sec per actively changing subscribed symbol

Coalesce intermediate UI-only updates.

Never throttle authoritative Engine risk evaluation because UI is throttled.

5. Account Events

account.snapshot
account.updated
account.status-changed
account.locked
account.unlocked
account.failed
risk.updated
risk.warning
risk.breach

Account snapshot includes only authorized account data.

6. Trading Events

order.accepted
order.rejected
order.updated
order.cancelled
order.triggered

position.opened
position.updated
position.closed

execution.recorded

Use command IDs/correlation IDs.

7. Challenge Events

challenge.progress
challenge.review-pending
challenge.phase-approved
challenge.phase-held
challenge.failed
challenge.expired

Do not publish “passed” before required admin approval.

8. Scaling Events

scaling.progress
scaling.target-reached
scaling.account-locked
scaling.payout-count-updated
scaling.review-pending
scaling.approved
scaling.held
scaling.rejected-continue
scaling.rejected-breach

9. Payout Events

payout.requested
payout.status-changed
payout.paid

Do not include sensitive full wallet in broad event payload unnecessarily.

Do not publish TXID to trader.

10. Notification Events

notification.created
notification.read
notification.read-all

Persist notification before treating delivery as durable.

11. Support Events

support.message
support.typing
support.read
support.assignment
support.status
support.presence

Messages durable; typing/presence ephemeral.

12. Admin Events

Admin room may receive:

new review item,

breach,

payout request,

KYC submission,

payment mismatch,

scaling review,

provider/feed incident.

Never rely on admin websocket event as only queue record.

13. Client Trading Commands

If Socket.IO command path is used:

trade.place-order
trade.cancel-order
trade.modify-position
trade.close-position
trade.partial-close
trade.close-all

Command envelope:

{
  "commandId": "...",
  "accountId": "...",
  "payload": {}
}

Ack:

{
  "commandId": "...",
  "accepted": true,
  "result": {},
  "error": null
}

14. Reconnect

On reconnect:

authenticate
→ authorize rooms
→ fetch/receive fresh account snapshot
→ resume event stream

Do not replay blind client state as authoritative.

15. Sequence

Use per-account/service sequence/version where necessary so client can detect missed/out-of-order state.

If gap detected:

request fresh snapshot

16. Authentication

Socket handshake requires valid session/auth.

Room subscription verifies resource ownership/permission.

Do not trust requested user/account ID.

17. Backpressure

coalesce quotes,

prioritize account/trade/risk state over cosmetic events,

disconnect/slow-client strategy when buffer grows,

never let one slow browser block Engine tick loop.

Exact thresholds TBD.

18. Redis Adapter

When API/socket layer scales horizontally, use Redis adapter/fanout.

Redis outage may degrade realtime but not erase durable financial truth.

19. Contract Location

Shared realtime schemas live in packages/contracts/realtime.

Contract changes require versioning/test updates.