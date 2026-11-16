# Data retention, export and erasure

**Status:** mechanisms built and tested against a disposable database (L-02, G-02). Retention periods are the founder's answers D-11, D-33 and D-46. **This is not legal advice: counsel must review every item under "For counsel" before launch.**

## Retention schedule (D-11)

| Data | Kept for | After that | Notes |
| ---- | -------- | ---------- | ----- |
| KYC documents and identity fields (name, date of birth, address, phone) | **5 years after account closure** | The API retention job deletes the document files and rows and overwrites the encrypted identity fields with a constant. The KYC case and the review decision stay. | The only closure event the product has today is a completed erasure; no code path sets `DEACTIVATED`. So the clock starts when an erasure completes (`data_erasure_requests.kyc_retention_until`). Accounts that are never closed keep their KYC data; there is no automatic closure. |
| Ledger, balance journal, trades, orders, payments, payouts and their transfers, funded and trading accounts | **7 years**, pseudonymised after an erasure | **No automated deletion exists.** The retention date is recorded (`financial_retention_until`); removal after it is a manual, separately approved operation. | Ledger rows are never deleted or edited (immutable by trigger). |
| Internet address, device id and user agent of **trader** sessions (`trader_sessions.created_ip`, `last_ip`, `device_id`, `user_agent`) | **12 calendar months after the session ended** (D-84). A session ends at the earlier of `revoked_at` and `expires_at`; a valid session is never touched. | The API retention job sets the four columns to NULL, at most 5,000 sessions per run. Nothing else on the row changes. | `approx_country` and `approx_region` are not named in D-84 and are kept. Admin and support sessions and `security_events` keep their values (append-only evidence). Fraud signals already written from these values are not removed. |
| Personal-data export files | **7 days** from the moment the export is ready | The encrypted file is deleted and the request becomes `EXPIRED`. | The database also refuses a longer lifetime. |
| Security events, admin audit trail, policy acceptances | Indefinitely (append-only evidence) | Free text and network identifiers of an erased person are blanked (below); the rows stay. | Admin audit rows keep action, actor and time. |
| Database backups | As decided in D-27 | Erasure does not reach backups; a restore must re-run the erasure for every completed request. | See [data protection](data-protection.md). |

## Personal-data export (D-46)

A signed-in trader asks for an export (password re-entry, rate limited). The API Worker job builds one ZIP per request: `profile`, `kyc`, `orders-and-payments`, `accounts`, `trades`, `payouts`, `support`, `policy-acceptances` and `security` as JSON, with money as exact decimal text. The ZIP is encrypted at rest with AES-256-GCM (`DSAR_EXPORT_ENCRYPTION_KEY_BASE64`, key ids and rotation as for the KYC keys) under `DSAR_EXPORT_STORAGE_ROOT`, with a random file name and the request and owner authenticated as additional data. The trader downloads it through one logged-in link (`GET /privacy/exports/:id/download`), only while the request is `READY` and before it expires; every request, completion and download is a `security_events` row. Another trader's id behaves as "not found". Admins see status and counters only, never the file.

Not in the export: password hashes and tokens, the images of identity documents, internal staff notes (including the internal KYC reason and internal support notes), other people's data and the identity-linkage hashes.

## Erasure and anonymisation (D-11, D-33)

1. A trader (with password re-entry) or an admin on their behalf files a request. `PRIVACY_MANAGE` is needed for admins.
2. A **different** admin with `PRIVACY_MANAGE` approves or rejects it with a written reason (20 to 4000 characters).
3. An admin executes an approved request (fresh re-authentication, scope `PRIVACY_ERASURE`).

**What blocks an erasure.** Approval and execution are both refused (the situation is checked again at execution) while any of these holds, each with its own stable error code and shown to the admin as a blocker:

- an open payout, an open position or a working order (`PRIVACY_ERASURE_PAYOUT_OPEN`, `PRIVACY_ERASURE_OPEN_TRADING`; the database function enforces these too);
- an OPEN risk flag that names the trader as subject or as a related user (`PRIVACY_ERASURE_RISK_FLAG_OPEN`, D-54): erasing would delete the linkage signals the investigation needs, so an admin must clear or confirm the flag first. The database function enforces it too;
- an ACTIVE funded account with unpaid profit (`PRIVACY_ERASURE_UNPAID_PROFIT`, D-55): the existing payout eligibility is reused, and any positive eligible gross counts. The trader must take the payout, or the account must be closed. An account whose eligibility cannot be evaluated is refused as well (`PRIVACY_ERASURE_PROFIT_UNVERIFIED`) rather than assumed fine. A small window remains between this check and the erasure in which new profit could appear; open positions cannot exist at that point (they block), so only a trade closing in that moment could add profit.
4. `public.erase_data_subject()` does all of it in one transaction and writes its own audit event.

**Removed or blanked:** the account e-mail (replaced by a placeholder address), names, country and phone on the profile, password and credentials, e-mail verification and password reset tokens, all sessions (revoked, with `created_ip`, `last_ip`, `user_agent`, `device_id`, `approx_country` and `approx_region` cleared), identity-linkage signals, queued authentication e-mails, support ticket subjects and message bodies, escalation text, free-text reasons on ticket events and assignments and on KYC reviews, the IP address, device and browser on security events and policy acceptances, and the free text and personal keys inside admin audit entries about the person or their records.

**Kept, pseudonymised by the user id and display number:** the ledger and balance journal, trades, orders, payments, payouts (including the encrypted payout destination, which stays on the payout for the 7-year record), transfers and their reconciliation, accounts, challenges, funded accounts, competition entries, risk flags, staff-authored reasons on financial records (payout reviews and status events, balance adjustments, challenge reviews), and the KYC case, documents and identity fields until their 5-year retention ends.

**Why the database enforces it (G-02, D-33):** the evidence tables stay immutable. Their guards accept exactly one kind of change: while the erasure function runs for an approved request, a row that belongs to that request's user may have named columns set to a blank value. The transaction setting `prop_venturas.subject_erasure_id` is only honoured when it names an approved erasure request of the row's own user; a well-formed id that is not one unlocks nothing. Deleting, changing any other column or writing any other value stays refused. An erased account can never become active again (`users_erasure_guard`), and signing in is refused.

## For counsel (not decided here)

- KYC documents and identity fields are kept for 5 years after an erasure completes (D-11). Whether that is acceptable for a given erasure request is a legal question.
- Staff-authored reasons on financial records, the payout destination on paid payouts and payment-provider data are kept as financial records for 7 years; the payment provider's stored metadata was not inspected for personal data.
- The export leaves out internal staff notes, internal compliance screening records and the identity-linkage hashes; whether they belong in a data-subject access response is a legal question.
- Backups keep erased data until they expire; the restore procedure must replay completed erasures.
- Whether refusing erasure while an open risk flag or unpaid profit exists (D-54, D-55) is acceptable for every data-subject request; a legal deadline for responding to a request may be shorter than the time an investigation or a payout takes.
