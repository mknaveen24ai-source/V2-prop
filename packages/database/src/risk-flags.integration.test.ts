import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  assertNoPayoutRiskHold,
  listPayoutHoldingRiskFlagIds,
  PayoutRiskHoldError,
  recordRiskFlag,
  type RiskFlagInput,
} from "./operations/risk-flags.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));
const DETECTED_AT = new Date("2026-10-25T10:00:00.000Z");
const REASON = "Reviewed linked evidence: shared household, separate funded capital.";

describe("F-01/F-02/P-02 risk flags (migration 0052)", () => {
  let database: IsolatedTestDatabase;
  let adminId: string;

  async function insertUser(): Promise<string> {
    const userId = randomUUID();
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,$2,$3,$3,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
      [userId, String(800000 + Math.floor(Math.random() * 100000)), `${userId}@flag.test`],
    );
    return userId;
  }

  function linkFlag(subjectUserId: string, relatedUserId: string, holds: boolean): RiskFlagInput {
    return {
      flagType: holds ? "LINKED_CAPITAL_LIMIT" : "IDENTITY_LINK",
      detector: "IDENTITY_LINKAGE",
      dedupeKey: `${holds ? "cap" : "link"}:${subjectUserId}:${relatedUserId}`,
      subjectUserId,
      relatedUserIds: [relatedUserId, subjectUserId],
      score: 90,
      holdsPayouts: holds,
      evidence: { signalTypes: ["PAYOUT_WALLET"], memberCount: 2 },
      detectedAt: DETECTED_AT,
    };
  }

  async function review(flagId: string, status: "CLEARED" | "CONFIRMED", version = 0) {
    return database.client.query(
      `UPDATE risk_flags SET status=$2,reviewed_by_admin_id=$3,review_reason=$4,
              reviewed_at=$5,version=version+1
        WHERE id=$1 AND version=$6`,
      [flagId, status, adminId, REASON, new Date("2026-10-25T11:00:00.000Z"), version],
    );
  }

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
  }, 30_000);
  beforeEach(async () => {
    await resetDatabaseTables(database);
    adminId = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES($1,$2,$2,'Risk reviewer','SUPER_ADMIN','ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
      [adminId, `${adminId}@admin.test`],
    );
  });
  afterAll(async () => {
    await database?.close();
    await database?.destroy();
  });

  it("records a flag once per dedupe key with a database-computed evidence digest", async () => {
    const [subject, related] = [await insertUser(), await insertUser()];
    const first = await recordRiskFlag(database.client, linkFlag(subject, related, false));
    const replay = await recordRiskFlag(database.client, {
      ...linkFlag(subject, related, false),
      evidence: { different: true },
    });
    expect(first.created).toBe(true);
    expect(replay).toEqual({ id: first.id, created: false });
    const stored = await database.client.query<{
      related_user_ids: string[];
      evidence: unknown;
      status: string;
      version: string;
    }>("SELECT related_user_ids,evidence,status,version::text FROM risk_flags", []);
    expect(stored.rows).toEqual([
      {
        // The subject is never repeated among the related users.
        related_user_ids: [related],
        evidence: { signalTypes: ["PAYOUT_WALLET"], memberCount: 2 },
        status: "OPEN",
        version: "0",
      },
    ]);
  });

  it("holds the payouts of the subject and of every related user until an admin clears it", async () => {
    const [subject, related, unrelated] = [
      await insertUser(),
      await insertUser(),
      await insertUser(),
    ];
    const flag = await recordRiskFlag(database.client, linkFlag(subject, related, true));
    for (const userId of [subject, related]) {
      expect(await listPayoutHoldingRiskFlagIds(database.client, userId)).toEqual([flag.id]);
      const refused = await assertNoPayoutRiskHold(database.client, userId).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(PayoutRiskHoldError);
      expect(refused).toMatchObject({ code: "PAYOUT_RISK_FLAG_HOLD", flagIds: [flag.id] });
    }
    await expect(assertNoPayoutRiskHold(database.client, unrelated)).resolves.toBeUndefined();
    expect((await review(flag.id, "CLEARED")).rowCount).toBe(1);
    await expect(assertNoPayoutRiskHold(database.client, subject)).resolves.toBeUndefined();
    await expect(assertNoPayoutRiskHold(database.client, related)).resolves.toBeUndefined();
  });

  it("keeps holding after CONFIRMED and never holds for a non-holding flag", async () => {
    const [a, b, c, d] = [
      await insertUser(),
      await insertUser(),
      await insertUser(),
      await insertUser(),
    ];
    const confirmed = await recordRiskFlag(database.client, linkFlag(a, b, true));
    await recordRiskFlag(database.client, linkFlag(c, d, false));
    expect((await review(confirmed.id, "CONFIRMED")).rowCount).toBe(1);
    await expect(assertNoPayoutRiskHold(database.client, b)).rejects.toBeInstanceOf(
      PayoutRiskHoldError,
    );
    await expect(assertNoPayoutRiskHold(database.client, c)).resolves.toBeUndefined();
    await expect(assertNoPayoutRiskHold(database.client, d)).resolves.toBeUndefined();
  });

  it("makes a review final and the detection evidence immutable", async () => {
    const [subject, related] = [await insertUser(), await insertUser()];
    const flag = await recordRiskFlag(database.client, linkFlag(subject, related, true));
    await expect(
      database.client.query("UPDATE risk_flags SET score=1,version=version+1 WHERE id=$1", [
        flag.id,
      ]),
    ).rejects.toThrow(/RISK_FLAG_IMMUTABLE/);
    await expect(
      database.client.query(
        `UPDATE risk_flags SET evidence='{"forged":true}'::jsonb,
                evidence_sha256=encode(sha256(convert_to('{"forged": true}','UTF8')),'hex'),
                version=version+1 WHERE id=$1`,
        [flag.id],
      ),
    ).rejects.toThrow(/RISK_FLAG_IMMUTABLE/);
    await expect(
      database.client.query(
        "UPDATE risk_flags SET holds_payouts=false,version=version+1 WHERE id=$1",
        [flag.id],
      ),
    ).rejects.toThrow(/RISK_FLAG_IMMUTABLE/);
    await expect(
      database.client.query(
        "UPDATE risk_flags SET status='CLEARED',version=version+1 WHERE id=$1",
        [flag.id],
      ),
    ).rejects.toThrow(/risk_flags_review_check/);
    await expect(
      database.client.query(
        `UPDATE risk_flags SET status='CLEARED',reviewed_by_admin_id=$2,review_reason='too short',
                reviewed_at=$3,version=version+1 WHERE id=$1`,
        [flag.id, adminId, new Date("2026-10-25T11:00:00.000Z")],
      ),
    ).rejects.toThrow(/risk_flags_review_reason_check/);
    expect((await review(flag.id, "CLEARED", 0)).rowCount).toBe(1);
    await expect(review(flag.id, "CONFIRMED", 1)).rejects.toThrow(/RISK_FLAG_FINAL/);
    await expect(
      database.client.query("DELETE FROM risk_flags WHERE id=$1", [flag.id]),
    ).rejects.toThrow(/RISK_FLAG_IMMUTABLE/);
  });

  it("refuses inserts that are not open at version 0 or carry a forged digest", async () => {
    const [subject, related] = [await insertUser(), await insertUser()];
    const insert = (status: string, version: number, digest: string | null) =>
      database.client.query(
        `INSERT INTO risk_flags(id,flag_type,detector,dedupe_key,subject_user_id,related_user_ids,
           score,holds_payouts,evidence,evidence_sha256,status,detected_at,reviewed_by_admin_id,
           review_reason,reviewed_at,version)
         VALUES($1,'IDENTITY_LINK','IDENTITY_LINKAGE',$2,$3,ARRAY[$4]::uuid[],50,false,'{"a":1}'::jsonb,
           COALESCE($5,encode(sha256(convert_to('{"a": 1}','UTF8')),'hex')),$6,$7,
           CASE WHEN $6='OPEN' THEN NULL ELSE $8::uuid END,
           CASE WHEN $6='OPEN' THEN NULL ELSE $9 END,
           CASE WHEN $6='OPEN' THEN NULL ELSE $7::timestamptz END,$10)`,
        [
          randomUUID(),
          randomUUID(),
          subject,
          related,
          digest,
          status,
          DETECTED_AT,
          adminId,
          REASON,
          version,
        ],
      );
    await expect(insert("CLEARED", 0, null)).rejects.toThrow(/RISK_FLAG_INSERT/);
    await expect(insert("OPEN", 1, null)).rejects.toThrow(/RISK_FLAG_INSERT/);
    await expect(insert("OPEN", 0, "0".repeat(64))).rejects.toThrow(
      /risk_flags_evidence_sha256_check/,
    );
    await expect(insert("OPEN", 0, null)).resolves.toMatchObject({ rowCount: 1 });
  });

  it("requires a payout exactly for reconciliation-mismatch flags", async () => {
    const subject = await insertUser();
    await expect(
      recordRiskFlag(database.client, {
        flagType: "PAYOUT_RECONCILIATION_MISMATCH",
        detector: "PAYOUT_RECONCILIATION",
        dedupeKey: `mismatch:${subject}`,
        subjectUserId: subject,
        score: 100,
        holdsPayouts: true,
        evidence: { outcome: "AMOUNT_MISMATCH" },
        detectedAt: DETECTED_AT,
      }),
    ).rejects.toThrow(/risk_flags_payout_type_check/);
  });
});
