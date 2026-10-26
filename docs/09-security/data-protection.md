# Data protection

**Status:** trader scoping, selected encryption, private KYC storage/access and immutable audit evidence exist. Retention, export and erasure mechanisms are built ([data retention](data-retention.md)); legal review and jurisdictional compliance remain unverified.

## Data categories and controls

Financial/trading data includes purchased snapshots, account balances, orders/executions, risk, ledger and payout/payment records. Preserve exact values and immutable provenance; correcting behavior must not rewrite historical commercial truth.

Identity/session data includes credentials, refresh hashes, verification/reset tokens and Admin security evidence. Do not log or export secret material. Customer-safe support/KYC reasons must remain separate from internal notes.

Selected KYC identity fields and payout destination values use AES-256-GCM. KYC document bytes use private filesystem storage with checksums and authorization; field encryption does not establish encrypted document storage. Restrict mounts/backups and verify access tokens/session binding in deployment.

## Access, exports and deletion

Trader reads are scoped by authenticated ownership; Admin/Support access is permission/team/assignment controlled. Analytics aggregate only the selected authorized data. Exact CSV exports still require privacy-aware access and handling.

Account deletion preview reports dependencies. Personal-data export, an admin-approved erasure/anonymisation workflow and the KYC retention job now exist and are described in [data retention](data-retention.md); a legal hold policy is not established, and the retention periods there still need counsel's review.

Sensitive backups, support transcripts and KYC documents require a separately accepted retention/access/recovery policy. No statutory retention period or certification is invented.

## Marketing and external services

Marketing stores an optional local theme preference and opens external email drafts. It does not save a waitlist submission. Draft privacy/terms/risk-disclosure pages describe pre-launch website context; they do not replace a reviewed commercial consent/data-processing framework.

Founder-provided incoming Cloudflare-to-Gmail forwarding is separate from the platform's Resend authentication email and database-backed Support tickets. No mailbox synchronization or Claude ingestion of private trading/identity data is implemented here.

## Sources and validation

Read [KYC service](../../apps/api/src/modules/compliance/infrastructure/drizzle-kyc-service.ts), [payout service](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts), [account operations](../../apps/api/src/modules/account-operations/), [Support](../../apps/api/src/modules/support/), [marketing privacy](../../apps/marketing/src/routes/privacy-route.tsx) and [security architecture](security-architecture.md).

Test cross-user access denial, expired/session-bound document tokens, safe response fields and protected backup restoration. DOCS-001 performed no real identity processing, export, deletion or legal assessment.
