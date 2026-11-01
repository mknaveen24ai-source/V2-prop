# Admin Portal handoff

The standalone prototype contains 33 Admin destinations covering B1–B26 of the
preserved master brief. Source references are `apps/admin/src/app/app.tsx`,
`apps/admin/src/lib/admin-api.ts`, the corresponding route files, and current
Admin permissions / privileged-action policies. Existing applications are unchanged
by this design task.

The design includes searchable registers, primary-record investigations, review
queues, KYC document viewing, funded operations, manual payout evidence, weekly
billing and Friday-close evidence, inventory windows, coupons, bundle detail,
metric evidence, weekly tiers, health, news, competitions, identities, governance,
audit, break-glass, balance correction, sessions, login and invitation.

All records are SAMPLE DATA. Alex Morgan is a sample Super Admin where privileged
workflows require that role. Permission text is design guidance, not authentication.
No credentials, real documents, wallet destinations or external transfers are used.

## Recorded review corrections

- Secondary and unknown detail records have their own limited evidence or a
  read-only unavailable state; they cannot silently execute Maya's primary action.
- Funded account details use the $50,000 principal and $49,000 permanent floor,
  without evaluation daily/trailing objectives.
- Pending operations retain their identity after dialog dismissal. Uncertain
  operations block new mutations until an explicit sample observation resolves
  them; an unknown observation retains the block.
- The balance correction is limited to account PV-25018, expected $26,420.00,
  target $26,500.00, version 18 and GV-438. Sam Rivera requests; Alex Morgan
  independently approves. Another payload invalidates the approval.
- Business charts use their own exact sample series, distinct from Trader P&L.
- KYC document categories are GOVERNMENT_ID, SELFIE and PROOF_OF_ADDRESS.
- Payout PAID recording represents external transfer evidence, never sending funds.

These corrections were inspected in saved source. The final browser matrix checks
presentation and rendering. Exhaustive cross-portal privileged-action lifecycle
verification, independent Antigravity review and CTO acceptance remain outstanding.
Refer to VERIFICATION.md for the exact evidence boundary.

## Implementation requirements

Preserve real server permission checks, scoped fresh authorization, CSRF,
idempotency, expected versions, durable audit records and revalidation. Financial
text must remain exact server strings. Unknown readiness or provider observations
must remain visibly unknown. Payout share/minimum are captured server facts;
never infer an authoritative share sequence from this prototype fixture.

Map shared primitives to the existing `@propfirm/ui` package when implementing.
The browser modules are a design artifact, not a replacement Admin runtime.
