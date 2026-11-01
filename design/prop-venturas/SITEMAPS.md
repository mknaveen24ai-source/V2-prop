# Prop Venturas — complete portal sitemaps

All destinations below are implemented in the standalone sample-data prototype.
Current application route mappings were inspected from source; this does not
create or modify those production routes. Prototype-only states are labelled.

## Trader Portal

27 prototype destinations.

| Screen                | Prototype destination      | Existing route / design relationship                           |
| --------------------- | -------------------------- | -------------------------------------------------------------- |
| Overview              | `#/trader/overview`        | `/app`                                                         |
| Challenges            | `#/trader/challenges`      | `/app/challenges`                                              |
| Trading Terminal      | `#/trader/terminal`        | `/app/trading`                                                 |
| Trade History         | `#/trader/history`         | `/app/trade-history`                                           |
| Analytics             | `#/trader/analytics`       | `/app/analytics`                                               |
| Weekly Subscriptions  | `#/trader/subscriptions`   | `/app/subscriptions`                                           |
| Funded Accounts       | `#/trader/funded`          | `/app/funded`                                                  |
| Payouts               | `#/trader/payouts`         | `/app/payouts`                                                 |
| Competitions          | `#/trader/competitions`    | `/app/competitions`                                            |
| Affiliates            | `#/trader/affiliates`      | `/app/affiliates`                                              |
| Identity Verification | `#/trader/kyc`             | `/app/kyc`                                                     |
| Support               | `#/trader/support`         | `/app/support`                                                 |
| Profile               | `#/trader/profile`         | `/app/profile`                                                 |
| Security              | `#/trader/security`        | `/app/profile/security`                                        |
| Checkout              | `#/trader/checkout`        | `/app/challenges/:productId/checkout`                          |
| Payment Status        | `#/trader/invoice`         | `/app/checkouts/:checkoutId; /app/billing/payments/:paymentId` |
| Competition Details   | `#/trader/competition`     | `/app/competitions/:competitionId`                             |
| Leaderboard           | `#/trader/leaderboard`     | `/app/competitions/:competitionId/leaderboard`                 |
| New Ticket            | `#/trader/new-ticket`      | `/app/support/new`                                             |
| Ticket Conversation   | `#/trader/ticket`          | `/app/support/:ticketId`                                       |
| Sign In               | `#/trader/login`           | `/login`                                                       |
| Create Account        | `#/trader/register`        | `/register`                                                    |
| Verify Email          | `#/trader/verify-email`    | `/verify-email`                                                |
| Forgot Password       | `#/trader/forgot-password` | `/forgot-password`                                             |
| Reset Password        | `#/trader/reset-password`  | `/reset-password`                                              |
| Link Expired          | `#/trader/invalid-reset`   | `/reset-password (invalid/expired state)`                      |
| Session Expired       | `#/trader/session-expired` | `/login (expired-session state)`                               |

## Admin Portal

33 prototype destinations.

| Screen                   | Prototype destination  | Existing route / design relationship                            |
| ------------------------ | ---------------------- | --------------------------------------------------------------- |
| Operations overview      | `#/admin/overview`     | `/`                                                             |
| Trader directory         | `#/admin/traders`      | `/traders`                                                      |
| Trading accounts         | `#/admin/accounts`     | `/accounts`                                                     |
| Challenge reviews        | `#/admin/reviews`      | `/challenge-reviews`                                            |
| KYC cases                | `#/admin/kyc`          | `/kyc`                                                          |
| Funded operations        | `#/admin/funded`       | `/funded`                                                       |
| Payment ledger           | `#/admin/payments`     | `/payment-reviews`                                              |
| Payout management        | `#/admin/payouts`      | `/payouts`                                                      |
| Weekly & Friday ops      | `#/admin/billing`      | `/billing`                                                      |
| Inventory & sale windows | `#/admin/inventory`    | `/inventory`                                                    |
| Coupon campaigns         | `#/admin/coupons`      | `/coupons`                                                      |
| Bundle orders            | `#/admin/bundles`      | `/bundles`                                                      |
| Business analytics       | `#/admin/analytics`    | `/analytics`                                                    |
| Weekly tier analytics    | `#/admin/tiers`        | `/analytics/weekly-tiers`                                       |
| System health            | `#/admin/health`       | `/system-health`                                                |
| News calendar            | `#/admin/news`         | `/news-calendar`                                                |
| Competitions             | `#/admin/competitions` | `/competitions`                                                 |
| Admin identities         | `#/admin/admins`       | `/admin-users`                                                  |
| Access & approvals       | `#/admin/governance`   | `/governance`                                                   |
| Audit trail              | `#/admin/audit`        | `/audit`                                                        |
| Break-glass operations   | `#/admin/break-glass`  | `/operations/break-glass`                                       |
| Balance adjustment       | `#/admin/balance`      | `/operations/break-glass/balance`                               |
| Security & sessions      | `#/admin/security`     | `/security`                                                     |
| Trader profile           | `#/admin/trader`       | `/traders/:id`                                                  |
| Account detail           | `#/admin/account`      | `/accounts/:id`                                                 |
| Payment investigation    | `#/admin/payment`      | `/payment-reviews/:paymentId`                                   |
| Challenge review         | `#/admin/review`       | `/challenge-reviews/:attemptId`                                 |
| KYC review               | `#/admin/kyc-case`     | `/kyc/:caseId`                                                  |
| Bundle detail            | `#/admin/bundle`       | `Design detail overlay for /bundles — no separate source route` |
| Metric evidence          | `#/admin/metric`       | `/analytics/metrics/:metricId`                                  |
| Competition operations   | `#/admin/competition`  | `/competitions/:competitionId`                                  |
| Admin sign in            | `#/admin/login`        | `/login`                                                        |
| Accept invitation        | `#/admin/invitation`   | `/invitation`                                                   |

## Support Portal

7 prototype destinations.

| Screen                | Prototype destination    | Existing route / design relationship                         |
| --------------------- | ------------------------ | ------------------------------------------------------------ |
| Support overview      | `#/support/overview`     | `/`                                                          |
| Ticket directory      | `#/support/tickets`      | `/tickets`                                                   |
| Queue workflows       | `#/support/queues`       | `Design supplement to / and /tickets — no new runtime route` |
| Competition context   | `#/support/competitions` | `/competitions`                                              |
| Security & sessions   | `#/support/security`     | `/security`                                                  |
| Ticket workspace      | `#/support/ticket`       | `/tickets/:id`                                               |
| Support agent sign in | `#/support/login`        | `/login`                                                     |

## Route coverage notes

- Trader `/app/bundles` is an existing redirect to `/app/challenges`.
- The invoice design covers checkout status and account billing-payment detail; the handoff retains both source routes.
- Authentication failure and session-expiry destinations are distinct prototype states of existing authentication routes.
- Operational overlays and detail tabs retain their parent production route unless source routing provides a separate child.
- Design studio pages are review aids, outside the three production applications.
- Full-route presentation checks and sampled interactions are recorded in VERIFICATION.md. Frame names in the JSON manifest are reconstruction specifications, not a claim that native Figma frames exist.
