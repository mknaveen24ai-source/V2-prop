# BTCPay Server integration — historical tombstone

Status: historical only. Superseded by [PLISIO-INTEGRATION.md](./PLISIO-INTEGRATION.md).

BTCPay Server was the previously selected incoming-payment design. It is not an active Pipzora V2
runtime provider after the Plisio cutover. Do not add new BTCPay invoice creation, API credentials,
API calls, webhook routes, reconciliation jobs, UI handoffs, or refund behavior.

Existing database rows may retain `provider=BTCPAY_SERVER` and their original provider reference so
financial/admin history remains truthful. This is legacy read support, not a selectable provider.
Historical release notes in `CHANGELOG.md` intentionally record the old decision.
