# Historical legacy specification recovery

DOCS-002 safely consolidates the 54 obsolete documents listed in the [complete migration matrix](documentation-inventory.md). Their original current-tree paths are removed after migrating relevant facts and checking callers/links. The existing structured documentation remains the current guide.

Exact original bytes are retained in local Git at `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`, including designs, code examples, acceptance transcripts and prior milestones. Read a historical file without restoring or overwriting the task worktree:

```bash
git show 5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187:docs/02-ARCHITECTURE.md
git show 5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187:docs/PLISIO-INTEGRATION.md
```

The matrix lists every exact original path, relevant unique information, maintained replacement and disposition. Old documents mixed proposals/checkpoints/current facts; a recovered draft never overrides source or an immutable purchased contract. [Historical design notes](historical-design-notes.md) and [changelog](changelog.md) preserve the meaningful lineage.

The two marketing compatibility paths and [full historical contracts](retained-contracts/README.md) remain in the current tree. The [blocked P2-006 archive](blocked-development/p2-006/README.md) remains byte-identical and non-executable. Protected notices, routing guidance and the binary release audit are unchanged.

Current payment documentation is [Plisio](../07-commerce/plisio-integration.md), [payment security](../09-security/payment-security.md), [fulfillment](../07-commerce/order-fulfillment.md) and [provider history](../07-commerce/payment-provider-history.md). BTCPay is historical/deprecated, with original financial identities retained. Production operation is not verified by documentation migration.
