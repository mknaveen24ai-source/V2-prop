# Support Portal design handoff

Standalone, local-only prototype for C1–C7. All identities, counts, monetary
values, competition evidence, sessions and messages are SAMPLE DATA. No API,
credential validation, remote mutation, persistence or production access exists.
The source applications and backend are unchanged.

## Screen map and Figma frame names

| Brief | Route                      | Suggested frame / Auto Layout section                                         |
| ----- | -------------------------- | ----------------------------------------------------------------------------- |
| C1    | `#/support/overview`       | `Support/01 Overview/{1440,1280,1024,390}`                                    |
| C2    | `#/support/tickets`        | `Support/02 Directory/{Default,Filtered,Empty,Page 2}`                        |
| C3    | `#/support/ticket/TK-2048` | `Support/03 Conversation/{Unassigned,Owned,Internal note,Context restricted}` |
| C4    | `#/support/queues`         | `Support/04 Queue workflows`                                                  |
| C5    | `#/support/competitions`   | `Support/05 Competition investigation/{Evidence,No match}`                    |
| C6    | `#/support/security`       | `Support/06 Security/{Sessions,Denied,Revocation pending,Uncertain}`          |
| C7    | `#/support/login`          | `Support/07 Agent login/{Default,Rejected,Rate limited,Expired}`              |

Apply both shared themes. The shell supplies navigation and theme switching.
Support CSS uses the shared semantic tokens with prefixed selectors. Desktop
ticket workspace uses information / conversation / permitted context columns;
below 1250px customer context moves below; below 800px the conversation becomes
one column. At 390px metadata, composers and session controls stack. Wide
directory/evidence tables use the shared accessible horizontal scroll container.
Actual Figma frames/components are not created by these source files; these are
frame names and implementation specifications for handoff.

## Components and variants

- `Support/Queue tile`: default, hover, focus, open/mine/unassigned/waiting/
  escalated/resolved; count computed from sample shared tickets.
- `Support/Ticket row`: ID + subject, customer, category, priority, status,
  assigned agent, UTC update, open link. Directory has six-row pagination and
  combined search/status/priority/category/assignment/UTC-date filters.
- `Support/Message`: customer public / agent public / internal note. Private
  notes use amber border, lock icon and explicit support-only copy.
- `Support/Composer`: public reply / internal note; draft preserved on tab
  change; disabled by ownership or unresolved outcome; empty-message validation.
- `Support/Lifecycle confirmation`: claim / release / transfer / escalate /
  resolve / reopen. Escalation requires reason and evidence summary. Transfer
  requires a known agent UUID. No supervisor override or owner reassignment.
- `Support/Operation feedback`: pending, confirmed, rejected, uncertain. A lost
  response blocks all support mutations. A separate sample refresh observation
  confirms present, confirms absent or leaves evidence unavailable. It does not
  blindly resend the original action. Sample message identifiers avoid duplicate
  insertion when reconciling a present result.
- `Support/Session`: current / other / revoked; confirmation before revocation
  or sign out all. Revoking current returns to support login.
- `Support/Evidence`: read-only authority summary, exact recorded values,
  ranking-config payload, correction, disqualification, trades, risk observations
  and unresolved incident. Unavailable eligibility stays undetermined.

## Connected flow

Trader creates shared ticket → support directory → claim → public support reply
→ switch to Trader and read reply → Trader reply → support resolve → permitted
reopen. Support fixtures are added only once and never replace existing tickets
or messages. Private entries carry `internal: true`; Trader must filter them.
Shared ticket updates mutate only the in-memory prototype state.

## Source contracts inspected

- `apps/support/src/app/app.tsx`: existing authenticated queues, tickets,
  ticket detail, competitions, security, separate login.
- `apps/support/src/lib/support-api.ts`: seven ticket statuses, nine categories,
  priorities, queue names, ticket/detail/customer/message/session DTOs,
  `competitionContext`, lifecycle, reply and private-note endpoints.
- `apps/support/src/routes/ticket-detail-route.tsx`: separate note visibility,
  request identifiers, ownership feedback, uncertain-result reconciliation,
  UUID transfer with no directory and Super Admin escalation.
- `apps/support/src/routes/competitions-route.tsx`: returned read-only entry
  context, ranking config, disqualification/corrections/trades/risk/incidents.
- `apps/support/src/routes/security-route.tsx` and `login-route.tsx`: session
  metadata, revoke/sign out all, separate agent authentication and failure states.
- `apps/api/src/modules/support/presentation/support-agent.controller.ts`:
  explicit permissions per mutation, bounded context.user.read, CSRF and
  message idempotency requirements; no support financial actions.
- `apps/api/src/modules/support/application/support-workspace.service.ts`:
  current ownership required for public reply/release/transfer/resolve;
  claim only unassigned, resolve distinct from closed, reopen resolved/closed,
  escalation to `SUPER_ADMIN`, restricted customer DTO.

## Explicit limitations and conflicts

1. Customer context is restricted to display ID, name, email, user status and
   country. The source does not return verified-contact evidence or authoritative
   related-account/payment status here. The design labels unavailable reads and
   customer-reported references instead of claiming settled money or eligibility.
2. The source has no agent directory. Transfer uses an explicitly sample UUID;
   a real integration must validate active targets and transfer permission.
3. Existing list/search returns a bounded limit without pagination cursors,
   offset or total. Prototype pagination demonstrates UX over local samples;
   production pagination requires a backend contract extension.
4. The brief requests pending-customer and open summaries. They are computed
   from sample statuses here; the actual queue endpoint uses named operational
   queues and should retain server definitions. No SLA/response-time metrics
   are fabricated.
5. The current shared seed category `Billing` is historical prototype wording;
   search maps it under Payment. Production should use the source enum `PAYMENT`.
6. The competition numbers/formula and correction are explicitly illustrative
   returned-payload examples. They do not assert current live competition rules.
   Final prize eligibility remains unknown. Support has no rank-edit or
   prize-payment control.
7. Session identifiers and device metadata are illustrative. No location/IP
   attribution is invented. Sign-in reads no real credential and transmits none.
8. Native dialogs/focus management are supplied by the shared artifact shell.
   Role navigation is a design preview, not an authentication boundary. Real
   access must remain server-enforced.

## Review checklist performed

All dynamic ticket subjects, message bodies, times, customer fields, identifiers,
history values and form values are HTML escaped. Attributes containing sample
ticket IDs/targets use escaping or encodeURIComponent. All event handling uses
delegated `data-action`; no inline JS handlers, external scripts or requests.
Operation guards recheck ownership/status on submission and block pending or
uncertain mutation. Public and private messages retain distinct visibility.
Support has no balance/payment/risk/rank/prize mutation. Final integrated browser
review is performed by the parent artifact owner after shared shell creation.

## Executed verification

- `node --check support.js` passed.
- Imported and rendered all seven routes against the agreed root ticket seed;
  no undefined output and no duplicate fixture insertion on repeat rendering.
- Injected HTML in ticket subject/message and confirmed escaped output.
  Restricted customer context removes the customer contact and name label.
- Executed local action handlers through pending claim, uncertain claim blocked
  retry, refreshed-present reconciliation, rejected reply without mutation,
  public reply, private note, resolve, reopen and release. Confirmed ownership
  prevents a public reply after release.
- Shared root owner corrected submit-button defaults and event delegation found
  during integration review. These checks are synthetic artifact behavior, not
  source-application, live-authentication or production evidence.
