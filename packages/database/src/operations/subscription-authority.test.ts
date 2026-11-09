import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { DatabaseTransaction } from "../transactions/index.js";
import type { DbInstant } from "./account-lifecycle-authority.js";
import {
  grantSubscriptionCoverage,
  lockRollingBillingAuthority,
  type SubscriptionAuthority,
} from "./subscription-authority.js";

/** PV-ROLLING-MODEL-002 Phase 5 U3: scripted-transaction unit cases (no database). */

interface Recorded {
  text: string;
  params: readonly unknown[];
}
type Handler = [RegExp, (params: readonly unknown[]) => unknown[] | undefined];

function scriptedTx(handlers: Handler[]): { tx: DatabaseTransaction; queries: Recorded[] } {
  const queries: Recorded[] = [];
  const tx = {
    query(text: string, params: readonly unknown[]) {
      queries.push({ text: text.replace(/\s+/g, " ").trim(), params });
      for (const [pattern, respond] of handlers) {
        if (pattern.test(text)) {
          const rows = respond(params) ?? [];
          return Promise.resolve({ rows, rowCount: rows.length });
        }
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as DatabaseTransaction;
  return { tx, queries };
}

const NOW: DbInstant = {
  text: "2026-11-12T09:30:15.123456Z",
  date: new Date("2026-11-12T09:30:15.123Z"),
};
const PAYMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GRANT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function authority(overrides: Partial<SubscriptionAuthority> = {}): SubscriptionAuthority {
  return {
    id: "sub-1",
    user_id: "user-1",
    initial_checkout_id: "checkout-1",
    evaluation_challenge_id: "chal-1",
    funded_account_id: null,
    account_size: "10000.00000000",
    weekly_fee: "49.00000000",
    unlock_fee: "0.00000000",
    renewal_anchor: new Date("2026-10-28T14:37:00.000Z"),
    paid_through: null,
    billing_state: "DUE",
    version: "4",
    trading_account_id: "acct-1",
    instance_id: null,
    ...overrides,
  };
}

const lifecycleRow = (overrides: Record<string, unknown> = {}) => ({
  id: "life-1",
  scope: "EVALUATION",
  challenge_id: "chal-1",
  funded_account_id: null,
  state: "OPEN",
  version: "3",
  activated_at_text: "2026-10-28T14:37:00.000000Z",
  last_activity_at_text: null,
  inactivity_deadline_text: "2026-11-27T14:37:00.000000Z",
  terminal_effective_text: null,
  terminal_reasons: null,
  ...overrides,
});

interface GrantScript {
  previous?: string | null;
  unpaid?: string | null;
  expired?: boolean | null;
  terminalDue?: boolean | null;
  version?: string;
  lifecycle?: Record<string, unknown> | null;
  update?: number;
}

function grantHandlers(script: GrantScript = {}): Handler[] {
  const lifecycle = script.lifecycle === undefined ? lifecycleRow() : script.lifecycle;
  return [
    [
      /^SELECT lifecycle_id, ordinal FROM account_lifecycle_accounts/,
      () => (lifecycle ? [{ lifecycle_id: "life-1", ordinal: 1 }] : []),
    ],
    [/FROM account_lifecycles WHERE id=\$1 FOR UPDATE/, () => (lifecycle ? [lifecycle] : [])],
    [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-1", ordinal: 1 }]],
    [
      /AS previous,/,
      () => [
        {
          previous: script.previous ?? null,
          unpaid_deadline: script.unpaid ?? null,
          expired: script.expired ?? null,
          terminal_due: script.terminalDue ?? null,
          version: script.version ?? "4",
        },
      ],
    ],
    [/^SELECT account_lifecycle_holds|^SELECT status FROM account_lifecycle_holds/, () => []],
    [/^INSERT INTO account_lifecycle_holds/, () => [{ id: "hold-1" }]],
    [/^INSERT INTO account_liquidation_intents/, () => [{ id: "intent-1" }]],
    [
      /^INSERT INTO billing_periods/,
      () => [
        {
          id: "period-1",
          kind: "INITIAL",
          start_text: NOW.text,
          end_text: "2026-11-19T09:30:15.123456Z",
          previous_text: null,
        },
      ],
    ],
    [/^UPDATE weekly_subscriptions/, () => (script.update === 0 ? [] : [{}])],
  ];
}

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  subscriptionId: "sub-1",
  obligationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  paymentId: PAYMENT,
  couponGrantId: null,
  purchasedWeeks: 1,
  now: NOW,
  ledgerTransactionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  locked: authority(),
  ...overrides,
});

describe("grantSubscriptionCoverage", () => {
  it("locks the lifecycle first, then writes the period and the subscription, outside any savepoint", async () => {
    const { tx, queries } = scriptedTx(grantHandlers());
    const result = await grantSubscriptionCoverage(tx, baseInput());
    expect(result).toEqual({
      periodId: "period-1",
      kind: "INITIAL",
      startText: NOW.text,
      endText: "2026-11-19T09:30:15.123456Z",
      previousPaidThroughText: null,
    });
    const order = queries.map((query) => query.text.split(" ").slice(0, 3).join(" "));
    expect(order.at(-2)).toBe("INSERT INTO billing_periods");
    expect(order.at(-1)).toBe("UPDATE weekly_subscriptions SET");
    expect(queries.some((query) => /SAVEPOINT/i.test(query.text))).toBe(false);
    const firstLock = queries.findIndex((query) =>
      /FROM account_lifecycles WHERE id=\$1 FOR UPDATE/.test(query.text),
    );
    const insert = queries.findIndex((query) => /^INSERT INTO billing_periods/.test(query.text));
    expect(firstLock).toBeGreaterThanOrEqual(0);
    expect(firstLock).toBeLessThan(insert);
  });

  it("decides the kind and the start in SQL on the microsecond text instant", async () => {
    const { tx, queries } = scriptedTx(grantHandlers());
    await grantSubscriptionCoverage(tx, baseInput({ purchasedWeeks: 3 }));
    const insert = queries.find((query) => /^INSERT INTO billing_periods/.test(query.text));
    expect(insert?.text).toMatch(/WHEN s\.paid_through IS NULL THEN 'INITIAL'/);
    expect(insert?.text).toMatch(/WHEN s\.paid_through > \$6::timestamptz THEN 'ADVANCE'/);
    expect(insert?.text).toMatch(/ELSE 'LATE'/);
    expect(insert?.text).toMatch(/make_interval\(secs =>/);
    expect(insert?.params[5]).toBe(NOW.text);
    expect(insert?.params[6]).toBe(3);
    expect(insert?.params.slice(1, 5)).toEqual([
      "sub-1",
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      PAYMENT,
      null,
    ]);
    expect(insert?.params[7]).toBe("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
  });

  it("updates the subscription with the period end text, the same instant, and the locked version", async () => {
    const { tx, queries } = scriptedTx(grantHandlers());
    await grantSubscriptionCoverage(tx, baseInput());
    const update = queries.find((query) => /^UPDATE weekly_subscriptions/.test(query.text));
    expect(update?.params).toEqual(["sub-1", "4", "2026-11-19T09:30:15.123456Z", NOW.text]);
    expect(update?.text).toMatch(/activated_at=COALESCE\(activated_at, \$4::timestamptz\)/);
    expect(update?.text).toMatch(/billing_state='PAID'/);
    expect(update?.text).toMatch(/version=version\+1/);
    expect(update?.text).toMatch(/WHERE id=\$1 AND version=\$2::bigint/);
  });

  it("accepts a coupon grant without a payment and refuses both or neither", async () => {
    const free = scriptedTx(grantHandlers());
    await grantSubscriptionCoverage(
      free.tx,
      baseInput({ paymentId: null, couponGrantId: GRANT, ledgerTransactionId: null }),
    );
    const insert = free.queries.find((query) => /^INSERT INTO billing_periods/.test(query.text));
    expect(insert?.params.slice(3, 5)).toEqual([null, GRANT]);
    for (const bad of [
      { paymentId: PAYMENT, couponGrantId: GRANT },
      { paymentId: null, couponGrantId: null },
    ]) {
      const { tx, queries } = scriptedTx(grantHandlers());
      await expect(grantSubscriptionCoverage(tx, baseInput(bad))).rejects.toThrow(
        "SUBSCRIPTION_GRANT_AUTHORITY_INVALID",
      );
      expect(queries).toHaveLength(0);
    }
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2])(
    "refuses purchasedWeeks %s before any query",
    async (weeks) => {
      const { tx, queries } = scriptedTx(grantHandlers());
      await expect(
        grantSubscriptionCoverage(tx, baseInput({ purchasedWeeks: weeks })),
      ).rejects.toThrow("SUBSCRIPTION_GRANT_WEEKS_INVALID");
      expect(queries).toHaveLength(0);
    },
  );

  it("refuses a malformed instant and a lock for another subscription before any query", async () => {
    const a = scriptedTx(grantHandlers());
    await expect(
      grantSubscriptionCoverage(
        a.tx,
        baseInput({ now: { text: "2026-11-12T09:30:15.123Z", date: NOW.date } }),
      ),
    ).rejects.toThrow("SUBSCRIPTION_GRANT_NOW_INVALID");
    const b = scriptedTx(grantHandlers());
    await expect(
      grantSubscriptionCoverage(b.tx, baseInput({ locked: authority({ id: "other" }) })),
    ).rejects.toThrow("SUBSCRIPTION_GRANT_LOCK_MISMATCH");
    expect(a.queries.length + b.queries.length).toBe(0);
  });

  it("refuses a stale caller read and writes nothing", async () => {
    const { tx, queries } = scriptedTx(grantHandlers({ version: "5" }));
    await expect(grantSubscriptionCoverage(tx, baseInput())).rejects.toThrow(
      "SUBSCRIPTION_GRANT_STALE_LOCK",
    );
    expect(queries.some((query) => /^INSERT INTO billing_periods/.test(query.text))).toBe(false);
  });

  it("surfaces a lost version race on the subscription update as a retryable conflict", async () => {
    const { tx } = scriptedTx(grantHandlers({ update: 0 }));
    await expect(grantSubscriptionCoverage(tx, baseInput())).rejects.toMatchObject({
      message: "SUBSCRIPTION_AUTHORITY_CHANGED",
      code: "40001",
    });
  });

  it("materializes the expired interval before a LATE grant", async () => {
    const expired = "2026-11-09T00:00:00.000000Z";
    const { tx, queries } = scriptedTx(
      grantHandlers({
        previous: expired,
        unpaid: "2026-11-19T00:00:00.000000Z",
        expired: true,
        terminalDue: false,
        version: "4",
      }),
    );
    await grantSubscriptionCoverage(
      tx,
      baseInput({ locked: authority({ paid_through: new Date(expired) }) }),
    );
    const texts = queries.map((query) => query.text);
    const hold = texts.findIndex((text) => /^INSERT INTO account_lifecycle_holds/.test(text));
    const intent = texts.findIndex((text) => /^INSERT INTO account_liquidation_intents/.test(text));
    const period = texts.findIndex((text) => /^INSERT INTO billing_periods/.test(text));
    expect(hold).toBeGreaterThan(-1);
    expect(intent).toBeGreaterThan(hold);
    expect(period).toBeGreaterThan(intent);
    expect(queries[hold]?.params[2]).toBe(expired);
  });

  it("does not materialize anything for an ADVANCE or INITIAL grant", async () => {
    const advance = scriptedTx(
      grantHandlers({
        previous: "2026-11-14T00:00:00.000000Z",
        expired: false,
        terminalDue: false,
      }),
    );
    await grantSubscriptionCoverage(advance.tx, baseInput());
    const initial = scriptedTx(grantHandlers());
    await grantSubscriptionCoverage(initial.tx, baseInput());
    for (const { queries } of [advance, initial])
      expect(queries.some((query) => /account_lifecycle_holds/.test(query.text))).toBe(false);
  });

  it("refuses a closed lifecycle and an elapsed unpaid deadline without writing", async () => {
    const closed = scriptedTx(
      grantHandlers({ lifecycle: lifecycleRow({ state: "PERMANENTLY_CLOSED" }) }),
    );
    await expect(grantSubscriptionCoverage(closed.tx, baseInput())).rejects.toThrow(
      "ACCOUNT_TERMINAL",
    );
    const due = scriptedTx(
      grantHandlers({
        previous: "2026-11-01T00:00:00.000000Z",
        unpaid: "2026-11-11T00:00:00.000000Z",
        expired: true,
        terminalDue: true,
      }),
    );
    await expect(grantSubscriptionCoverage(due.tx, baseInput())).rejects.toThrow(
      "ACCOUNT_TERMINAL_DEADLINE_DUE",
    );
    for (const { queries } of [closed, due])
      expect(
        queries.some((query) =>
          /^INSERT INTO (billing_periods|account_lifecycle_holds)/.test(query.text),
        ),
      ).toBe(false);
  });

  it("grants for an unmapped account without any lifecycle write", async () => {
    const { tx, queries } = scriptedTx(grantHandlers({ lifecycle: null }));
    await grantSubscriptionCoverage(tx, baseInput());
    expect(
      queries.some((query) => /account_lifecycle_holds|account_liquidation/.test(query.text)),
    ).toBe(false);
  });
});

describe("lockRollingBillingAuthority", () => {
  it("throws for an unknown subscription after one read", async () => {
    const { tx, queries } = scriptedTx([]);
    await expect(lockRollingBillingAuthority(tx, "sub-1")).rejects.toThrow(
      "SUBSCRIPTION_NOT_FOUND",
    );
    expect(queries).toHaveLength(1);
  });

  it("falls back to the legacy billing lock chain and derives coverage from the row when no lifecycle is mapped", async () => {
    const { tx, queries } = scriptedTx([
      [
        /^SELECT evaluation_challenge_id, funded_account_id FROM weekly_subscriptions/,
        () => [{ evaluation_challenge_id: "chal-1", funded_account_id: null }],
      ],
      [/^SELECT s\.\*, COALESCE/, () => [authority()]],
      [/AS paid_through_text/, () => [{ paid_through_text: null, unpaid_deadline_text: null }]],
    ]);
    const result = await lockRollingBillingAuthority(tx, "sub-1");
    expect(result.lifecycle).toBeNull();
    expect(result.coverage).toEqual({
      kind: "RESOLVED",
      subscriptionId: "sub-1",
      paidThroughText: null,
      unpaidDeadlineText: null,
    });
    const texts = queries.map((query) => query.text);
    expect(texts.some((text) => /^SELECT id FROM users WHERE id=\$1 FOR UPDATE/.test(text))).toBe(
      true,
    );
    expect(
      texts.some((text) =>
        /^SELECT id FROM weekly_subscriptions WHERE id=\$1 FOR UPDATE/.test(text),
      ),
    ).toBe(true);
  });

  it("reports a shared legacy row as unresolved coverage and never resolves a lifecycle by target", async () => {
    const { tx, queries } = scriptedTx([
      [
        /^SELECT evaluation_challenge_id, funded_account_id FROM weekly_subscriptions/,
        () => [{ evaluation_challenge_id: "chal-1", funded_account_id: "funded-1" }],
      ],
      [
        /^SELECT s\.\*, COALESCE/,
        () => [authority({ funded_account_id: "funded-1", instance_id: "inst-1" })],
      ],
    ]);
    const result = await lockRollingBillingAuthority(tx, "sub-1");
    expect(result.coverage).toEqual({ kind: "UNRESOLVED_LEGACY_SHARED", subscriptionId: "sub-1" });
    expect(queries.some((query) => /FROM account_lifecycles l\b/.test(query.text))).toBe(false);
  });

  it("takes the Phase 3 chain with the subscription when the target is mapped and re-reads the row", async () => {
    const { tx, queries } = scriptedTx([
      [
        /^SELECT evaluation_challenge_id, funded_account_id FROM weekly_subscriptions/,
        () => [{ evaluation_challenge_id: "chal-1", funded_account_id: null }],
      ],
      [/FROM account_lifecycles l\s+WHERE l\.challenge_id = \$1/, () => [{ id: "life-1" }]],
      [
        /FROM account_lifecycles l\s+LEFT JOIN LATERAL/,
        () => [
          {
            scope: "EVALUATION",
            challenge_id: "chal-1",
            funded_account_id: null,
            trading_account_id: "acct-1",
            instance_id: null,
            user_id: "user-1",
          },
        ],
      ],
      [/FROM account_lifecycles WHERE id=\$1 FOR UPDATE/, () => [lifecycleRow()]],
      [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-1", ordinal: 1 }]],
      [
        /FROM weekly_subscriptions s\s+WHERE s\.evaluation_challenge_id = \$1\s+FOR UPDATE/,
        () => [
          {
            id: "sub-1",
            shared: false,
            paid_through_text: "2026-11-19T09:30:15.123456Z",
            unpaid_deadline_text: "2026-11-29T09:30:15.123456Z",
          },
        ],
      ],
      [/^SELECT s\.\*, COALESCE/, () => [authority()]],
    ]);
    const result = await lockRollingBillingAuthority(tx, "sub-1");
    expect(result.lifecycle?.id).toBe("life-1");
    expect(result.coverage).toMatchObject({ kind: "RESOLVED", subscriptionId: "sub-1" });
    expect(result.subscription.id).toBe("sub-1");
    const texts = queries.map((query) => query.text);
    const users = texts.findIndex((text) => /^SELECT id FROM users/.test(text));
    const lifecycleLock = texts.findIndex((text) =>
      /FROM account_lifecycles WHERE id=\$1 FOR UPDATE/.test(text),
    );
    const subscriptionLock = texts.findIndex((text) =>
      /weekly_subscriptions s WHERE s\.evaluation_challenge_id = \$1 FOR UPDATE/.test(text),
    );
    expect(users).toBeLessThan(lifecycleLock);
    expect(lifecycleLock).toBeLessThan(subscriptionLock);
  });

  it("refuses a chain whose subscription row changed target under the lock", async () => {
    const { tx } = scriptedTx([
      [
        /^SELECT evaluation_challenge_id, funded_account_id FROM weekly_subscriptions/,
        () => [{ evaluation_challenge_id: "chal-1", funded_account_id: null }],
      ],
      [/FROM account_lifecycles l\s+WHERE l\.challenge_id = \$1/, () => [{ id: "life-1" }]],
      [
        /FROM account_lifecycles l\s+LEFT JOIN LATERAL/,
        () => [
          {
            scope: "EVALUATION",
            challenge_id: "chal-1",
            funded_account_id: null,
            trading_account_id: "acct-1",
            instance_id: null,
            user_id: "user-1",
          },
        ],
      ],
      [/FROM account_lifecycles WHERE id=\$1 FOR UPDATE/, () => [lifecycleRow()]],
      [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-1", ordinal: 1 }]],
      [
        /FROM weekly_subscriptions s\s+WHERE s\.evaluation_challenge_id = \$1\s+FOR UPDATE/,
        () => [
          { id: "sub-OTHER", shared: false, paid_through_text: null, unpaid_deadline_text: null },
        ],
      ],
      [/^SELECT s\.\*, COALESCE/, () => [authority()]],
    ]);
    await expect(lockRollingBillingAuthority(tx, "sub-1")).rejects.toMatchObject({
      message: "SUBSCRIPTION_AUTHORITY_CHANGED",
      code: "40001",
    });
  });
});

describe("module boundary", () => {
  it("imports no Redis, queue, HTTP, Nest or shared-package code", () => {
    const source = readFileSync(new URL("./subscription-authority.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
    expect(imports.sort()).toEqual(
      ["./account-lifecycle-authority.js", "../transactions/index.js", "node:crypto", "pg"].sort(),
    );
  });

  it("has a single paid_through writer and never opens a savepoint", () => {
    const source = readFileSync(new URL("./subscription-authority.ts", import.meta.url), "utf8");
    expect(source.match(/SET paid_through=/g)?.length).toBe(1);
    expect(source).not.toMatch(/SAVEPOINT/);
  });
});
