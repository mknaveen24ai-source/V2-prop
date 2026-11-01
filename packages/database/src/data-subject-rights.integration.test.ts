import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantExecutions,
  plantTraderSession,
  plantTradingAccounts,
  plantUsers,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { recordRiskFlag } from "./operations/risk-flags.js";
import { withTransaction } from "./transactions/index.js";

/**
 * L-02 / G-02 (D-11, D-33): migration 0056 against a real database. The erasure function is the
 * only way the append-only, personally identifiable evidence tables change, and the guards bind
 * the transaction setting to an APPROVED erasure request of the row's own user.
 */

const folder = fileURLToPath(new URL("./migrations", import.meta.url));
const AT = new Date("2026-10-20T10:00:00.000Z");
const REASON = "Approved after the identity of the requester was confirmed by support.";
const BLANK = "[erased]";
const tokenHash = () => `${randomUUID()}${randomUUID()}`.replaceAll("-", "");

describe("L-02 / G-02 migration 0056", () => {
  let database: IsolatedTestDatabase;
  let adminId: string;
  let otherAdminId: string;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(database);
    adminId = randomUUID();
    otherAdminId = randomUUID();
    for (const [id, label] of [
      [adminId, "approver"],
      [otherAdminId, "executor"],
    ] as const) {
      await database.client.query(
        `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
         VALUES($1,$2,$2,$3,'SUPER_ADMIN','ACTIVE',$4,$4)`,
        [id, `${label}-${id}@privacy.test`, `Admin ${label}`, AT],
      );
    }
  }, 30_000);

  afterAll(async () => {
    await database.close();
    await database.destroy();
  });

  async function query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[] = [],
  ) {
    return database.client.query<Row>(text, parameters);
  }

  interface Person {
    userId: string;
    email: string;
    accountId: string;
    ticketId: string;
    caseId: string;
    acceptanceId: string;
    securityEventId: string;
    reviewId: string;
    auditTargetUser: string;
    auditTargetCase: string;
    auditNamesUser: string;
  }

  /** One trader with a row in every table the erasure touches, plus identifying values to look for. */
  async function seedPerson(label: string): Promise<Person> {
    const userId = randomUUID();
    const email = `${label}.person@example.test`;
    await plantUsers(database.client, [{ id: userId, email }], AT);
    await query(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,phone_encrypted,
         marketing_consent,terms_accepted_at,privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES($1,$2,$3,'IN','v1:k1:phone-ciphertext',true,$4,$4,$4,$4,$4)`,
      [userId, `${label}-First`, `${label}-Last`, AT],
    );
    await query(
      `INSERT INTO trader_credentials(user_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES($1,'$argon2id$v=19$hash',$2,$2,$2)`,
      [userId, AT],
    );
    await plantTraderSession(database.client, {
      userId,
      deviceId: `device-${label}`,
      ip: "203.0.113.7",
      at: AT,
    });
    await query(
      `UPDATE trader_sessions SET user_agent='Mozilla/5.0 (X11) Browser',approx_country='IN',approx_region='KA'
        WHERE user_id=$1`,
      [userId],
    );
    await query(
      `INSERT INTO email_verification_tokens(id,user_id,token_hash,created_at,expires_at)
       VALUES($1,$2,$3,$4,$4)`,
      [randomUUID(), userId, tokenHash(), AT],
    );
    await query(
      `INSERT INTO password_reset_tokens(id,user_id,token_hash,created_at,expires_at)
       VALUES($1,$2,$3,$4,$4)`,
      [randomUUID(), userId, tokenHash(), AT],
    );
    await query(
      `INSERT INTO identity_signals(id,user_id,signal_type,signal_hash,source,first_seen_at,last_seen_at)
       VALUES($1,$2,'EMAIL',$3,'REGISTRATION',$4,$4)`,
      [randomUUID(), userId, tokenHash(), AT],
    );
    await query(
      `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at)
       VALUES($1,'TraderEmailVerificationRequested','User',$2,$3::jsonb,$4,$4,$4)`,
      [
        randomUUID(),
        userId,
        JSON.stringify({ userId, encryptedMessage: "ciphertext-of-the-email" }),
        AT,
      ],
    );
    const securityEventId = randomUUID();
    await query(
      `INSERT INTO security_events(id,principal_type,principal_id,event_type,ip,device_id,user_agent,success,metadata,created_at)
       VALUES($1,'TRADER',$2,'TRADER_LOGIN_SUCCEEDED','203.0.113.7',$3,'Mozilla/5.0 (X11) Browser',true,$4::jsonb,$5)`,
      [securityEventId, userId, `device-${label}`, JSON.stringify({ attemptedEmail: email }), AT],
    );

    const [accountId] = [randomUUID()];
    await plantTradingAccounts(database.client, [{ id: accountId, userId }], AT);
    await plantExecutions(database.client, [
      { accountId, symbol: "EURUSD", side: "BUY", volume: "1.00000000", executedAt: AT },
      { accountId, symbol: "GBPUSD", side: "SELL", volume: "2.00000000", executedAt: AT },
    ]);

    const caseId = randomUUID();
    const submissionId = randomUUID();
    const reviewId = randomUUID();
    await query(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,status,created_at)
       VALUES($1,$2,'COMPETITION','REJECTED',$3)`,
      [caseId, userId, AT],
    );
    await query(
      `INSERT INTO kyc_submissions(id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
         date_of_birth_encrypted,residential_address_encrypted,country_code,phone_encrypted,submitted_at)
       VALUES($1,$2,1,'enc','enc','enc','enc','IN','enc',$3)`,
      [submissionId, caseId, AT],
    );
    await query(
      `INSERT INTO kyc_reviews(id,kyc_case_id,submission_id,admin_id,decision,reason,customer_safe_reason,required_corrections,created_at)
       VALUES($1,$2,$3,$4,'REJECT',$5,$6,$7::jsonb,$8)`,
      [
        reviewId,
        caseId,
        submissionId,
        adminId,
        `Name on passport differs from ${label}-First ${label}-Last`,
        "Please resubmit a clearer photo",
        JSON.stringify(["Upload a sharper passport scan"]),
        AT,
      ],
    );

    const ticketId = randomUUID();
    const agentId = randomUUID();
    await query(
      `INSERT INTO support_agents(id,email_normalized,email_original,display_name,status,created_at,updated_at)
       VALUES($1,$2,$2,'Agent','ACTIVE',$3,$3)`,
      [agentId, `agent-${agentId}@privacy.test`, AT],
    );
    await query(
      `INSERT INTO support_tickets(id,public_ticket_id,user_id,category,priority,status,subject,created_at,updated_at)
       VALUES($1,$2,$3,'GENERAL','NORMAL','OPEN',$4,$5,$5)`,
      [ticketId, `T-${label}`, userId, `Help for ${label}-First`, AT],
    );
    await query(
      `INSERT INTO support_messages(id,ticket_id,author_type,visibility,body,created_at)
       VALUES($1,$2,'TRADER','CUSTOMER_VISIBLE',$3,$4),($5,$2,'SUPPORT','INTERNAL_NOTE',$6,$4)`,
      [
        randomUUID(),
        ticketId,
        `My phone is 555-0100 (${label})`,
        AT,
        randomUUID(),
        "Verified by phone",
      ],
    );
    await query(
      `INSERT INTO support_escalations(id,ticket_id,target_type,target_key,reason,summary,status,created_by_agent_id,created_at)
       VALUES($1,$2,'SUPER_ADMIN','ops',$3,$4,'OPEN',$5,$6)`,
      [
        randomUUID(),
        ticketId,
        `Needs review for ${label}`,
        `Customer ${label}-Last wrote in`,
        agentId,
        AT,
      ],
    );
    await query(
      `INSERT INTO ticket_status_events(id,ticket_id,to_status,actor_type,reason,created_at)
       VALUES($1,$2,'OPEN','SUPPORT',$3,$4)`,
      [randomUUID(), ticketId, `Opened for ${label}-First`, AT],
    );
    await query(
      `INSERT INTO ticket_assignments(id,ticket_id,action,reason,created_at)
       VALUES($1,$2,'CLAIM',$3,$4)`,
      [randomUUID(), ticketId, `Claimed for ${label}`, AT],
    );

    const documentId = randomUUID();
    const content = `Terms ${label}. DRAFT - REQUIRES LEGAL REVIEW`;
    await query(
      `INSERT INTO policy_documents(id,document_type,version,title,content,content_sha256,published_at,effective_at,created_at)
       VALUES($1,'TERMS',$2,'Terms',$3,encode(sha256(convert_to($3::text,'UTF8')),'hex'),$4,$4,$4)`,
      [documentId, `v-${label}`, content, AT],
    );
    const acceptanceId = randomUUID();
    await query(
      `INSERT INTO policy_acceptances(id,user_id,document_id,document_type,version,content_sha256,accepted_at,ip,user_agent,context)
       SELECT $1,$2,id,document_type,version,content_sha256,$3,'203.0.113.7','Mozilla/5.0 (X11) Browser','REGISTER'
         FROM policy_documents WHERE id=$4`,
      [acceptanceId, userId, AT, documentId],
    );

    const audit = async (targetType: string, targetId: string, after: unknown, before: unknown) => {
      const id = randomUUID();
      await query(
        `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,target_id,"before","after",ip,user_agent,request_id,recorded_in_transaction)
         VALUES($1,'ADMIN',$2,'SUPER_ADMIN','TEST_ACTION',$3,$4,$5::jsonb,$6::jsonb,'198.51.100.5','Admin Browser',$7,true)`,
        [
          id,
          adminId,
          targetType,
          targetId,
          JSON.stringify(before),
          JSON.stringify(after),
          `req-${id}`,
        ],
      );
      return id;
    };
    const auditTargetUser = await audit(
      "USER",
      userId,
      {
        status: "SUSPENDED",
        reason: `Suspended ${label}-First for chargebacks`,
        requestedAmount: "10.5",
      },
      { status: "ACTIVE" },
    );
    const auditTargetCase = await audit(
      "KYC_CASE",
      caseId,
      {
        decision: "REJECT",
        reason: "Passport photo is blurry",
        nested: { note: "call them", id: caseId },
      },
      { status: "UNDER_REVIEW" },
    );
    const auditNamesUser = await audit(
      "COUPON",
      randomUUID(),
      { granted: true, userId, summary: "gift for a friend" },
      { granted: false },
    );
    return {
      userId,
      email,
      accountId,
      ticketId,
      caseId,
      acceptanceId,
      securityEventId,
      reviewId,
      auditTargetUser,
      auditTargetCase,
      auditNamesUser,
    };
  }

  async function requestErasure(
    userId: string,
    options: { status?: "REQUESTED" | "APPROVED" | "REJECTED"; requestedByAdmin?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const status = options.status ?? "APPROVED";
    await query(
      `INSERT INTO data_erasure_requests(id,user_id,requested_by,requested_by_admin_id,request_note,status,requested_at,
         reviewed_by_admin_id,review_reason,reviewed_at,updated_at)
       VALUES($1,$2,$3,$4,'Please delete my data (my name is in here)',$5,$6,$7,$8,$9,$6)`,
      [
        id,
        userId,
        options.requestedByAdmin === undefined ? "TRADER" : "ADMIN",
        options.requestedByAdmin ?? null,
        "REQUESTED",
        AT,
        null,
        null,
        null,
      ],
    );
    if (status !== "REQUESTED") {
      await query(
        `UPDATE data_erasure_requests SET status=$2,reviewed_by_admin_id=$3,review_reason=$4,reviewed_at=$5,version=version+1
          WHERE id=$1`,
        [id, status, adminId, REASON, new Date(AT.getTime() + 60_000)],
      );
    }
    return id;
  }

  async function underErasure<Result>(
    setting: string,
    run: (sql: typeof query) => Promise<Result>,
  ) {
    return withTransaction(database.client.pool, async (transaction) => {
      await transaction.query("SELECT set_config('prop_venturas.subject_erasure_id', $1, true)", [
        setting,
      ]);
      return run((text, parameters = []) => transaction.query(text, parameters) as never);
    });
  }

  async function erase(userId: string, requestId: string, executor = otherAdminId) {
    const result = await query<{ counts: Record<string, number> }>(
      "SELECT public.erase_data_subject($1,$2,$3) AS counts",
      [userId, requestId, executor],
    );
    return result.rows[0]?.counts ?? {};
  }

  describe("schema", () => {
    it("adds ERASED to the user statuses and lets only the erasure path set or leave it", async () => {
      const { userId } = await seedPerson("status");
      await query("UPDATE users SET status='DEACTIVATED' WHERE id=$1", [userId]);
      await query("UPDATE users SET status='ACTIVE' WHERE id=$1", [userId]);
      await expect(query("UPDATE users SET status='ERASED' WHERE id=$1", [userId])).rejects.toThrow(
        /PRIVACY_USER_ERASED/,
      );
      // A well-formed setting that names no approved request does not unlock it either.
      await expect(
        underErasure(randomUUID(), (sql) =>
          sql("UPDATE users SET status='ERASED' WHERE id=$1", [userId]),
        ),
      ).rejects.toThrow(/PRIVACY_USER_ERASED/);
      await expect(
        query("UPDATE users SET status='BANNED' WHERE id=$1", [userId]),
      ).rejects.toMatchObject({ constraint: "users_status_check" });
      const requestId = await requestErasure(userId);
      await erase(userId, requestId);
      await expect(query("UPDATE users SET status='ACTIVE' WHERE id=$1", [userId])).rejects.toThrow(
        /PRIVACY_USER_ERASED/,
      );
    });

    it("keeps export requests to one in flight per trader, a 7 day lifetime and complete ready rows", async () => {
      const { userId } = await seedPerson("export");
      const insert = (id: string, status: string, extra = "") =>
        query(
          `INSERT INTO data_export_requests(id,user_id,status,requested_at,updated_at${extra === "" ? "" : ",ready_at,expires_at,storage_file_name,encrypted_size_bytes,encrypted_sha256,encryption_key_id"})
           VALUES($1,$2,$3,$4,$4${extra})`,
          [id, userId, status, AT],
        );
      await insert(randomUUID(), "REQUESTED");
      await expect(insert(randomUUID(), "REQUESTED")).rejects.toMatchObject({
        constraint: "data_export_requests_one_in_flight_unique",
      });
      await expect(insert(randomUUID(), "PROCESSING")).rejects.toMatchObject({
        constraint: "data_export_requests_one_in_flight_unique",
      });
      const ready = (hours: number) =>
        `,'2026-10-20T10:00:00Z'::timestamptz,'2026-10-20T10:00:00Z'::timestamptz + interval '${hours} hours','${"a".repeat(32)}.zip.enc',1000,'${"b".repeat(64)}','k1'`;
      await expect(insert(randomUUID(), "READY", ready(24 * 7 + 1))).rejects.toMatchObject({
        constraint: "data_export_requests_lifetime_check",
      });
      await insert(randomUUID(), "READY", ready(24 * 7));
      // Several finished exports may coexist; a ready row must be complete.
      await insert(randomUUID(), "EXPIRED", ready(24));
      await expect(insert(randomUUID(), "READY")).rejects.toMatchObject({
        constraint: "data_export_requests_ready_check",
      });
      await expect(
        query(
          `INSERT INTO data_export_requests(id,user_id,status,requested_at,updated_at,failure_code)
           VALUES($1,$2,'EXPIRED',$3,$3,'X')`,
          [randomUUID(), userId, AT],
        ),
      ).rejects.toThrow();
      await expect(
        query(
          `UPDATE data_export_requests SET storage_file_name='../../etc/passwd' WHERE user_id=$1 AND status='READY'`,
          [userId],
        ),
      ).rejects.toMatchObject({ constraint: "data_export_requests_file_name_check" });
    });

    it("requires a reason, a different approver, one open request per user and a forward-only status path", async () => {
      const { userId } = await seedPerson("requests");
      const id = await requestErasure(userId, { status: "REQUESTED" });
      await expect(requestErasure(userId, { status: "REQUESTED" })).rejects.toMatchObject({
        constraint: "data_erasure_requests_one_open_unique",
      });
      await expect(
        query(
          `UPDATE data_erasure_requests SET status='APPROVED',reviewed_by_admin_id=$2,review_reason='too short',reviewed_at=$3 WHERE id=$1`,
          [id, adminId, AT],
        ),
      ).rejects.toMatchObject({ constraint: "data_erasure_requests_review_check" });
      // An admin who filed the request cannot approve it.
      const { userId: otherUser } = await seedPerson("filed");
      const filed = await requestErasure(otherUser, {
        status: "REQUESTED",
        requestedByAdmin: adminId,
      });
      await expect(
        query(
          `UPDATE data_erasure_requests SET status='APPROVED',reviewed_by_admin_id=$2,review_reason=$3,reviewed_at=$4 WHERE id=$1`,
          [filed, adminId, REASON, AT],
        ),
      ).rejects.toMatchObject({ constraint: "data_erasure_requests_separation_check" });
      await expect(
        query(
          `UPDATE data_erasure_requests SET status='COMPLETED',reviewed_by_admin_id=$2,review_reason=$3,reviewed_at=$4,
                  executed_by_admin_id=$2,completed_at=$4,financial_retention_until='2033-10-20',kyc_retention_until='2031-10-20' WHERE id=$1`,
          [id, adminId, REASON, AT],
        ),
      ).rejects.toThrow(/PRIVACY_ERASURE_IMMUTABLE/);
      await query(
        `UPDATE data_erasure_requests SET status='REJECTED',reviewed_by_admin_id=$2,review_reason=$3,reviewed_at=$4 WHERE id=$1`,
        [id, adminId, REASON, AT],
      );
      await expect(
        query(`UPDATE data_erasure_requests SET status='APPROVED' WHERE id=$1`, [id]),
      ).rejects.toThrow(/PRIVACY_ERASURE_IMMUTABLE/);
      await expect(query(`DELETE FROM data_erasure_requests WHERE id=$1`, [id])).rejects.toThrow(
        /PRIVACY_ERASURE_IMMUTABLE/,
      );
      await expect(
        query(`UPDATE data_erasure_requests SET user_id=$2 WHERE id=$1`, [id, otherUser]),
      ).rejects.toThrow(/PRIVACY_ERASURE_IMMUTABLE/);
      // A rejected request frees the user to ask again.
      await requestErasure(userId, { status: "REQUESTED" });
    });

    it("does not grant EXECUTE on the erasure function to PUBLIC", async () => {
      const privileges = await query<{ public_execute: boolean }>(
        `SELECT COALESCE(bool_or(acl.grantee = 0), false) AS public_execute
           FROM pg_proc proc, LATERAL aclexplode(proc.proacl) acl
          WHERE proc.oid = 'public.erase_data_subject(uuid,uuid,uuid)'::regprocedure`,
      );
      expect(privileges.rows[0]?.public_execute).toBe(false);
    });
  });

  describe("immutable evidence stays immutable outside an approved erasure", () => {
    const relaxed: [string, string, string][] = [
      ["security_events", "UPDATE security_events SET ip=NULL", "id"],
      ["kyc_reviews", "UPDATE kyc_reviews SET reason='x'", "id"],
      ["ticket_status_events", "UPDATE ticket_status_events SET reason='x'", "id"],
      ["ticket_assignments", "UPDATE ticket_assignments SET reason='x'", "id"],
      ["admin_audit_events", "UPDATE admin_audit_events SET \"after\"='{}'::jsonb", "id"],
      ["policy_acceptances", "UPDATE policy_acceptances SET ip=NULL", "id"],
    ];

    it.each(relaxed)(
      "%s refuses UPDATE and DELETE with the original message",
      async (table, update) => {
        await seedPerson("guarded");
        for (const statement of [update, `DELETE FROM ${table}`]) {
          await expect(query(statement)).rejects.toMatchObject({
            code: "23514",
            message: expect.stringMatching(
              table === "policy_acceptances"
                ? /POLICY_ACCEPTANCE_IMMUTABLE/
                : new RegExp(`AUDIT_EVIDENCE_IMMUTABLE: ${table} is append-only`),
            ) as string,
          });
        }
      },
    );

    it("refuses a well-formed setting that names no request, an unapproved request and another user's request", async () => {
      const person = await seedPerson("bound");
      const stranger = await seedPerson("stranger");
      const unapproved = await requestErasure(person.userId, { status: "REQUESTED" });
      const strangersApproved = await requestErasure(stranger.userId);
      const statements = [
        `UPDATE security_events SET ip=NULL,device_id=NULL,user_agent=NULL,metadata='{"erased": true}'::jsonb WHERE id='${person.securityEventId}'`,
        `UPDATE kyc_reviews SET reason='${BLANK}',customer_safe_reason='${BLANK}',required_corrections='[]'::jsonb WHERE id='${person.reviewId}'`,
        `UPDATE policy_acceptances SET ip=NULL,user_agent=NULL WHERE id='${person.acceptanceId}'`,
        `UPDATE ticket_status_events SET reason='${BLANK}' WHERE ticket_id='${person.ticketId}'`,
        `UPDATE admin_audit_events SET "after"=public.erasure_scrub_json("after") WHERE id='${person.auditTargetUser}'`,
        `UPDATE users SET status='ERASED' WHERE id='${person.userId}'`,
      ];
      for (const setting of [randomUUID(), unapproved, strangersApproved, "not-a-uuid", ""]) {
        for (const statement of statements) {
          await expect(
            underErasure(setting, (sql) => sql(statement)),
            `${setting}: ${statement}`,
          ).rejects.toMatchObject({ code: "23514" });
        }
      }
      // Nothing changed.
      const untouched = await query<{ ip: string | null }>(
        "SELECT host(ip) AS ip FROM security_events WHERE id=$1",
        [person.securityEventId],
      );
      expect(untouched.rows[0]?.ip).toBe("203.0.113.7");
    });

    it("lets an approved erasure blank only the whitelisted columns, only to blank values, never delete", async () => {
      const person = await seedPerson("whitelist");
      const approved = await requestErasure(person.userId);
      const refused = async (statement: string) =>
        expect(
          underErasure(approved, (sql) => sql(statement)),
          statement,
        ).rejects.toMatchObject({
          code: "23514",
        });
      await refused(
        `UPDATE security_events SET event_type='FORGED' WHERE id='${person.securityEventId}'`,
      );
      await refused(
        `UPDATE security_events SET created_at=now() WHERE id='${person.securityEventId}'`,
      );
      await refused(
        `UPDATE security_events SET ip='198.51.100.1' WHERE id='${person.securityEventId}'`,
      );
      await refused(
        `UPDATE security_events SET device_id='other' WHERE id='${person.securityEventId}'`,
      );
      await refused(
        `UPDATE security_events SET principal_id=NULL WHERE id='${person.securityEventId}'`,
      );
      await refused(`DELETE FROM security_events WHERE id='${person.securityEventId}'`);
      await refused(`UPDATE kyc_reviews SET decision='APPROVE' WHERE id='${person.reviewId}'`);
      await refused(`UPDATE kyc_reviews SET reason='anything else' WHERE id='${person.reviewId}'`);
      await refused(
        `UPDATE kyc_reviews SET admin_id='${otherAdminId}' WHERE id='${person.reviewId}'`,
      );
      await refused(`DELETE FROM kyc_reviews WHERE id='${person.reviewId}'`);
      await refused(
        `UPDATE admin_audit_events SET action='TAMPERED' WHERE id='${person.auditTargetUser}'`,
      );
      await refused(
        `UPDATE admin_audit_events SET "after"='{}'::jsonb WHERE id='${person.auditTargetUser}'`,
      );
      await refused(
        `UPDATE admin_audit_events SET actor_id=NULL WHERE id='${person.auditTargetUser}'`,
      );
      await refused(`UPDATE admin_audit_events SET ip=NULL WHERE id='${person.auditTargetUser}'`);
      await refused(`DELETE FROM admin_audit_events WHERE id='${person.auditTargetUser}'`);
      await refused(
        `UPDATE policy_acceptances SET accepted_at=now() WHERE id='${person.acceptanceId}'`,
      );
      await refused(`DELETE FROM policy_acceptances WHERE id='${person.acceptanceId}'`);
      // A row of another person is out of scope even under this person's approved request.
      const other = await seedPerson("bystander");
      await refused(`UPDATE security_events SET ip=NULL WHERE id='${other.securityEventId}'`);
      await refused(`UPDATE kyc_reviews SET reason='${BLANK}' WHERE id='${other.reviewId}'`);
      await refused(
        `UPDATE admin_audit_events SET "after"=public.erasure_scrub_json("after") WHERE id='${other.auditTargetUser}'`,
      );
      await refused(`UPDATE policy_acceptances SET ip=NULL WHERE id='${other.acceptanceId}'`);
      // An event with no known principal belongs to nobody (a NULL ownership test must refuse,
      // not pass): for example a failed sign-in from an address that matched no account.
      const anonymous = randomUUID();
      await query(
        `INSERT INTO security_events(id,principal_type,principal_id,event_type,ip,success,metadata,created_at)
         VALUES($1,'TRADER',NULL,'TRADER_LOGIN_FAILED','203.0.113.99',false,'{}'::jsonb,$2)`,
        [anonymous, AT],
      );
      await refused(`UPDATE security_events SET ip=NULL WHERE id='${anonymous}'`);
      // The permitted blanking itself.
      await underErasure(approved, (sql) =>
        sql(
          `UPDATE security_events SET ip=NULL,device_id=NULL,user_agent=NULL,metadata='{"erased": true}'::jsonb WHERE id=$1`,
          [person.securityEventId],
        ),
      );
    });
  });

  describe("erase_data_subject", () => {
    it("anonymises the person everywhere, keeps the pseudonymous record, and records itself", async () => {
      const person = await seedPerson("erased");
      const bystander = await seedPerson("bystander");
      const requestId = await requestErasure(person.userId);
      const bystanderBefore = await bystanderDigest(bystander);

      const counts = await erase(person.userId, requestId);

      expect(counts).toMatchObject({
        users: 1,
        trader_profiles: 1,
        trader_credentials: 1,
        trader_sessions: 1,
        email_verification_tokens: 1,
        password_reset_tokens: 1,
        identity_signals: 1,
        outbox_messages: 1,
        support_tickets: 1,
        support_messages: 2,
        support_escalations: 1,
        ticket_status_events: 1,
        ticket_assignments: 1,
        kyc_reviews: 1,
        security_events: 1,
        policy_acceptances: 1,
        admin_audit_events: 3,
      });

      const user = await query<Record<string, unknown>>(
        "SELECT email_normalized,email_original,email_verified_at,status,token_version::int AS tv,display_number FROM users WHERE id=$1",
        [person.userId],
      );
      expect(user.rows[0]).toMatchObject({
        email_normalized: `erased-${person.userId.replaceAll("-", "")}@erased.invalid`,
        status: "ERASED",
        email_verified_at: null,
      });
      expect(user.rows[0]?.["email_original"]).toBe(user.rows[0]?.["email_normalized"]);
      expect(user.rows[0]?.["tv"]).toBe(2);

      const profile = await query<Record<string, unknown>>(
        "SELECT first_name,last_name,country_code,phone_encrypted,marketing_consent FROM trader_profiles WHERE user_id=$1",
        [person.userId],
      );
      expect(profile.rows[0]).toEqual({
        first_name: BLANK,
        last_name: BLANK,
        country_code: "ZZ",
        phone_encrypted: null,
        marketing_consent: false,
      });
      expect(
        (await query("SELECT 1 FROM trader_credentials WHERE user_id=$1", [person.userId]))
          .rowCount,
      ).toBe(0);
      for (const table of [
        "email_verification_tokens",
        "password_reset_tokens",
        "identity_signals",
      ]) {
        expect(
          (await query(`SELECT 1 FROM ${table} WHERE user_id=$1`, [person.userId])).rowCount,
          table,
        ).toBe(0);
      }
      // Sessions are revoked and lose every network identifier (lead note: created_ip/last_ip/user_agent/device_id).
      const session = await query<Record<string, unknown>>(
        `SELECT revoked_at IS NOT NULL AS revoked,revoke_reason,device_id,created_ip,last_ip,user_agent,approx_country,approx_region
           FROM trader_sessions WHERE user_id=$1`,
        [person.userId],
      );
      expect(session.rows).toEqual([
        {
          revoked: true,
          revoke_reason: "ACCOUNT_ERASED",
          device_id: null,
          created_ip: null,
          last_ip: null,
          user_agent: null,
          approx_country: null,
          approx_region: null,
        },
      ]);
      const outbox = await query<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM outbox_messages WHERE aggregate_id=$1",
        [person.userId],
      );
      expect(outbox.rows[0]?.payload).toEqual({ userId: person.userId });

      // Support text.
      expect(
        (await query("SELECT subject FROM support_tickets WHERE id=$1", [person.ticketId])).rows,
      ).toEqual([{ subject: BLANK }]);
      expect(
        (
          await query("SELECT DISTINCT body FROM support_messages WHERE ticket_id=$1", [
            person.ticketId,
          ])
        ).rows,
      ).toEqual([{ body: BLANK }]);
      expect(
        (
          await query("SELECT reason,summary FROM support_escalations WHERE ticket_id=$1", [
            person.ticketId,
          ])
        ).rows,
      ).toEqual([{ reason: BLANK, summary: BLANK }]);
      expect(
        (
          await query("SELECT reason FROM ticket_status_events WHERE ticket_id=$1", [
            person.ticketId,
          ])
        ).rows,
      ).toEqual([{ reason: BLANK }]);
      expect(
        (await query("SELECT reason FROM ticket_assignments WHERE ticket_id=$1", [person.ticketId]))
          .rows,
      ).toEqual([{ reason: BLANK }]);

      // KYC decision rows keep decision/actor/time; the free text goes.
      expect(
        (
          await query(
            "SELECT decision,admin_id,reason,customer_safe_reason,required_corrections FROM kyc_reviews WHERE id=$1",
            [person.reviewId],
          )
        ).rows,
      ).toEqual([
        {
          decision: "REJECT",
          admin_id: adminId,
          reason: BLANK,
          customer_safe_reason: BLANK,
          required_corrections: [],
        },
      ]);
      // The KYC case and its (encrypted) submission stay until the KYC retention period ends.
      expect(
        (await query("SELECT status FROM kyc_cases WHERE id=$1", [person.caseId])).rows,
      ).toEqual([{ status: "REJECTED" }]);
      expect(
        (await query("SELECT 1 FROM kyc_submissions WHERE kyc_case_id=$1", [person.caseId]))
          .rowCount,
      ).toBe(1);

      const event = await query<Record<string, unknown>>(
        "SELECT principal_id,event_type,success,ip,device_id,user_agent,metadata FROM security_events WHERE id=$1",
        [person.securityEventId],
      );
      expect(event.rows[0]).toEqual({
        principal_id: person.userId,
        event_type: "TRADER_LOGIN_SUCCEEDED",
        success: true,
        ip: null,
        device_id: null,
        user_agent: null,
        metadata: { erased: true },
      });
      expect(
        (
          await query(
            "SELECT ip,user_agent,version,document_type FROM policy_acceptances WHERE id=$1",
            [person.acceptanceId],
          )
        ).rows,
      ).toEqual([{ ip: null, user_agent: null, version: "v-erased", document_type: "TERMS" }]);

      // Admin audit: free text and the subject's identifying keys are replaced, structure stays.
      const audits = await query<{
        id: string;
        action: string;
        target_id: string;
        after: unknown;
        before: unknown;
        ip: string;
      }>(
        `SELECT id,action,target_id,"after","before",host(ip) AS ip FROM admin_audit_events WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[person.auditTargetUser, person.auditTargetCase, person.auditNamesUser].sort()],
      );
      const byId = new Map(audits.rows.map((row) => [row.id, row]));
      expect(byId.get(person.auditTargetUser)?.after).toEqual({
        status: "SUSPENDED",
        reason: BLANK,
        requestedAmount: "10.5",
      });
      expect(byId.get(person.auditTargetCase)?.after).toEqual({
        decision: "REJECT",
        reason: BLANK,
        nested: { note: BLANK, id: person.caseId },
      });
      expect(byId.get(person.auditNamesUser)?.after).toEqual({
        granted: true,
        userId: person.userId,
        summary: BLANK,
      });
      for (const row of audits.rows) {
        expect(row.action).toBe("TEST_ACTION");
        expect(row.ip).toBe("198.51.100.5");
      }

      // The function's own audit event: counts, never values.
      const erasureAudit = await query<{
        actor_id: string;
        actor_role: string;
        target_id: string;
        after: Record<string, unknown>;
      }>(
        `SELECT actor_id,actor_role,target_id,"after" FROM admin_audit_events
          WHERE action='DATA_SUBJECT_ERASURE' AND target_id=$1`,
        [person.userId],
      );
      expect(erasureAudit.rows).toHaveLength(1);
      expect(erasureAudit.rows[0]).toMatchObject({
        actor_id: otherAdminId,
        actor_role: "SUPER_ADMIN",
        target_id: person.userId,
        after: { erasureRequestId: requestId },
      });
      expect(JSON.stringify(erasureAudit.rows[0]?.after)).not.toContain(person.email);

      const completed = await query<Record<string, unknown>>(
        `SELECT status,executed_by_admin_id,request_note,completed_at IS NOT NULL AS done,summary,
                financial_retention_until::text AS financial,kyc_retention_until::text AS kyc,kyc_files_deleted_at
           FROM data_erasure_requests WHERE id=$1`,
        [requestId],
      );
      const row = completed.rows[0];
      expect(row).toMatchObject({
        status: "COMPLETED",
        executed_by_admin_id: otherAdminId,
        request_note: null,
        done: true,
        kyc_files_deleted_at: null,
      });
      expect((row?.["summary"] as Record<string, number>)["users"]).toBe(1);
      const dateOnly = await query<{ financial_ok: boolean; kyc_ok: boolean }>(
        `SELECT financial_retention_until = (completed_at::date + interval '7 years')::date AS financial_ok,
                kyc_retention_until = (completed_at::date + interval '5 years')::date AS kyc_ok
           FROM data_erasure_requests WHERE id=$1`,
        [requestId],
      );
      expect(dateOnly.rows[0]).toEqual({ financial_ok: true, kyc_ok: true });

      // Nothing that identifies the person is left in any text column of the touched tables.
      const leftovers = await query<{ table_name: string }>(
        `SELECT 'users' AS table_name FROM users WHERE id=$1 AND email_original ILIKE '%erased.person%'
         UNION ALL SELECT 'support_messages' FROM support_messages WHERE ticket_id=$2 AND body ILIKE '%555%'
         UNION ALL SELECT 'admin_audit_events' FROM admin_audit_events
            WHERE id = ANY($3::uuid[])
              AND ("after"::text ILIKE '%erased-First%' OR "after"::text ILIKE '%chargebacks%')`,
        [
          person.userId,
          person.ticketId,
          [person.auditTargetUser, person.auditTargetCase, person.auditNamesUser],
        ],
      );
      expect(leftovers.rows).toEqual([]);

      // Trades, balances and account rows are exactly as they were, and the bystander is untouched.
      expect(await bystanderDigest(bystander)).toBe(bystanderBefore);
    });

    it("review L-3: leaves audit rows that only mention the erased person untouched", async () => {
      const person = await seedPerson("mentioned");
      const other = await seedPerson("other");
      // A flag about `other` that lists the erased person as related, with the reason that cleared it.
      const flag = await recordRiskFlag(database.client, {
        flagType: "IDENTITY_LINK",
        detector: "IDENTITY_LINKAGE",
        dedupeKey: `l3:${randomUUID()}`,
        subjectUserId: other.userId,
        relatedUserIds: [person.userId],
        score: 90,
        holdsPayouts: true,
        evidence: { signalTypes: ["PAYOUT_WALLET"] },
        detectedAt: AT,
      });
      const insertAudit = async (
        targetType: string,
        targetId: string,
        before: unknown,
        after: unknown,
      ) => {
        const id = randomUUID();
        await query(
          `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,target_id,"before","after",request_id,recorded_in_transaction)
           VALUES($1,'ADMIN',$2,'SUPER_ADMIN','TEST_ACTION',$3,$4,$5::jsonb,$6::jsonb,$7,true)`,
          [
            id,
            adminId,
            targetType,
            targetId,
            JSON.stringify(before),
            JSON.stringify(after),
            `req-${id}`,
          ],
        );
        return id;
      };
      const clearing = await insertAudit(
        "RISK_FLAG",
        flag.id,
        { status: "OPEN" },
        {
          status: "CLEARED",
          reason:
            "Cleared: the other trader is verified as a separate person from the KYC documents",
          relatedUserIds: [person.userId],
        },
      );
      const aboutOther = await insertAudit(
        "USER",
        other.userId,
        { relatedUserIds: [person.userId] },
        { reason: `Kept active; shares a device with ${person.userId}`, note: "second look" },
      );
      const mentionedInList = await insertAudit(
        "COUPON",
        randomUUID(),
        { granted: false },
        { userId: other.userId, reason: "gift", linkedUsers: [person.userId] },
      );
      // And one that really is the person's, so the scope is not simply "nothing".
      const theirs = await insertAudit(
        "COUPON",
        randomUUID(),
        { granted: false },
        { userId: person.userId, reason: "gift to the erased person" },
      );
      const ids = [clearing, aboutOther, mentionedInList];
      const snapshot = async (rows: readonly string[]) =>
        (
          await query<{ row: string }>(
            `SELECT to_jsonb(a)::text AS row FROM admin_audit_events a WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [rows],
          )
        ).rows.map((row) => row.row);
      const before = await snapshot(ids);
      const otherBefore = await bystanderDigest(other);

      // The flag was cleared (that is what the audit row records); D-54 only blocks an open one.
      await query(
        `UPDATE risk_flags SET status='CLEARED',reviewed_by_admin_id=$2,review_reason=$3,reviewed_at=$4,version=version+1
          WHERE id=$1`,
        [flag.id, adminId, REASON, new Date(AT.getTime() + 60_000)],
      );
      const requestId = await requestErasure(person.userId);
      await erase(person.userId, requestId);

      expect(await snapshot(ids)).toEqual(before);
      expect(before.join("")).toContain("Cleared: the other trader is verified");
      expect(await bystanderDigest(other)).toBe(otherBefore);
      expect(
        (await query('SELECT "after" FROM admin_audit_events WHERE id=$1', [theirs])).rows,
      ).toEqual([{ after: { userId: person.userId, reason: BLANK } }]);

      // The guard uses the same ownership rule: even under the person's approved request, the
      // other trader's rows cannot be rewritten.
      const secondPerson = await seedPerson("second");
      const secondRequest = await requestErasure(secondPerson.userId);
      await expect(
        underErasure(secondRequest, (sql) =>
          sql(
            `UPDATE admin_audit_events SET "after"=public.erasure_scrub_json("after") WHERE id='${clearing}'`,
          ),
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("D-54: refuses while an OPEN risk flag names the person as subject or related user, allows once reviewed", async () => {
      const person = await seedPerson("flagged");
      const other = await seedPerson("flagged-other");
      const requestId = await requestErasure(person.userId);
      const flag = (subject: string, related: string[]) =>
        recordRiskFlag(database.client, {
          flagType: "IDENTITY_LINK",
          detector: "IDENTITY_LINKAGE",
          dedupeKey: `d54:${randomUUID()}`,
          subjectUserId: subject,
          relatedUserIds: related,
          score: 90,
          holdsPayouts: true,
          evidence: { signalTypes: ["DEVICE"] },
          detectedAt: AT,
        });
      const review = (flagId: string, status: "CLEARED" | "CONFIRMED") =>
        query(
          `UPDATE risk_flags SET status=$2,reviewed_by_admin_id=$3,review_reason=$4,reviewed_at=$5,version=version+1
            WHERE id=$1`,
          [flagId, status, adminId, REASON, new Date(AT.getTime() + 60_000)],
        );
      const asSubject = await flag(person.userId, []);
      await expect(erase(person.userId, requestId)).rejects.toThrow(
        /PRIVACY_ERASURE_RISK_FLAG_OPEN/,
      );
      const asRelated = await flag(other.userId, [person.userId]);
      await review(asSubject.id, "CLEARED");
      // Still blocked: the flag that lists the person as a related user is open.
      await expect(erase(person.userId, requestId)).rejects.toThrow(
        /PRIVACY_ERASURE_RISK_FLAG_OPEN/,
      );
      expect(
        (await query("SELECT status FROM users WHERE id=$1", [person.userId])).rows[0]?.["status"],
      ).toBe("ACTIVE");
      // A flag about two other people does not block this person.
      const third = await seedPerson("flagged-third");
      await flag(other.userId, [third.userId]);
      await review(asRelated.id, "CONFIRMED");
      await expect(erase(person.userId, requestId)).resolves.toMatchObject({ users: 1 });
    });

    it("keeps trade executions and trading accounts byte-identical", async () => {
      const person = await seedPerson("checksum");
      const requestId = await requestErasure(person.userId);
      const digest = async () =>
        (
          await query<{ digest: string }>(
            `SELECT md5(concat_ws('|',
               (SELECT COALESCE(string_agg(e::text,',' ORDER BY e.id),'') FROM trade_executions e),
               (SELECT COALESCE(string_agg(a::text,',' ORDER BY a.id),'') FROM trading_accounts a))) AS digest`,
          )
        ).rows[0]?.digest;
      const before = await digest();
      expect(before).toBeTruthy();
      await erase(person.userId, requestId);
      expect(await digest()).toBe(before);
    });

    it("refuses without an approved request of that user, twice, or with an unknown admin", async () => {
      const person = await seedPerson("refuse");
      const stranger = await seedPerson("stranger");
      const unapproved = await requestErasure(person.userId, { status: "REQUESTED" });
      await expect(erase(person.userId, unapproved)).rejects.toThrow(
        /PRIVACY_ERASURE_NOT_APPROVED/,
      );
      await expect(erase(person.userId, randomUUID())).rejects.toThrow(/PRIVACY_ERASURE_NOT_FOUND/);
      const strangersRequest = await requestErasure(stranger.userId);
      await expect(erase(person.userId, strangersRequest)).rejects.toThrow(
        /PRIVACY_ERASURE_NOT_FOUND/,
      );
      await query(
        `UPDATE data_erasure_requests SET status='REJECTED',reviewed_by_admin_id=$2,review_reason=$3,reviewed_at=$4 WHERE id=$1`,
        [unapproved, adminId, REASON, AT],
      );
      const approved = await requestErasure(person.userId);
      await expect(erase(person.userId, approved, randomUUID())).rejects.toThrow(
        /PRIVACY_ERASURE_ADMIN_UNKNOWN/,
      );
      // A refusal leaves everything as it was (one transaction).
      expect(
        (await query("SELECT status FROM users WHERE id=$1", [person.userId])).rows[0]?.["status"],
      ).toBe("ACTIVE");
      await erase(person.userId, approved);
      await expect(erase(person.userId, approved)).rejects.toThrow(/PRIVACY_ERASURE_NOT_APPROVED/);
    });

    it("refuses while the trader has an open working order or position", async () => {
      const person = await seedPerson("trading");
      await query(
        `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,status,created_at)
         VALUES($1,$2,'privacy-order','MARKET','BUY','EURUSD','1.00000000','PENDING',$3)`,
        [randomUUID(), person.accountId, AT],
      );
      const requestId = await requestErasure(person.userId);
      await expect(erase(person.userId, requestId)).rejects.toThrow(/PRIVACY_ERASURE_OPEN_TRADING/);
      expect(
        (await query("SELECT status FROM data_erasure_requests WHERE id=$1", [requestId]))
          .rows[0]?.["status"],
      ).toBe("APPROVED");
    });

    it("scrubs nested free text by key and leaves everything else alone", async () => {
      const result = await query<{ scrubbed: unknown }>(
        `SELECT public.erasure_scrub_json($1::jsonb) AS scrubbed`,
        [
          JSON.stringify({
            Reason: "a",
            amount: "10.5",
            list: [{ note: "n", n: 1 }, "keep", 2, null],
            deep: { email: "x@y.z", ok: true, name: null },
          }),
        ],
      );
      expect(result.rows[0]?.scrubbed).toEqual({
        Reason: BLANK,
        amount: "10.5",
        list: [{ note: BLANK, n: 1 }, "keep", 2, null],
        deep: { email: BLANK, ok: true, name: null },
      });
    });
  });

  /** The control person's rows across every table the erasure touches, as one digest. */
  async function bystanderDigest(person: Person): Promise<string> {
    const result = await query<{ digest: string }>(
      `SELECT md5(concat_ws('|',
         (SELECT to_jsonb(u)::text FROM users u WHERE id=$1),
         (SELECT to_jsonb(p)::text FROM trader_profiles p WHERE user_id=$1),
         (SELECT string_agg(to_jsonb(s)::text,',' ORDER BY s.id) FROM trader_sessions s WHERE user_id=$1),
         (SELECT string_agg(to_jsonb(e)::text,',' ORDER BY e.id) FROM security_events e WHERE principal_id=$1),
         (SELECT string_agg(to_jsonb(r)::text,',' ORDER BY r.id) FROM kyc_reviews r WHERE kyc_case_id=$2),
         (SELECT string_agg(to_jsonb(m)::text,',' ORDER BY m.id) FROM support_messages m WHERE ticket_id=$3),
         (SELECT string_agg(to_jsonb(a)::text,',' ORDER BY a.id) FROM policy_acceptances a WHERE user_id=$1),
         (SELECT string_agg(to_jsonb(l)::text,',' ORDER BY l.id) FROM admin_audit_events l WHERE id = ANY($4::uuid[])),
         (SELECT string_agg(to_jsonb(i)::text,',' ORDER BY i.id) FROM identity_signals i WHERE user_id=$1))) AS digest`,
      [
        person.userId,
        person.caseId,
        person.ticketId,
        [person.auditTargetUser, person.auditTargetCase, person.auditNamesUser],
      ],
    );
    return result.rows[0]?.digest ?? "";
  }
});
