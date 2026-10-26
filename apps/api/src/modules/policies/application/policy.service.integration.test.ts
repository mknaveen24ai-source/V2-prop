import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LEGACY_POLICY_VERSION, type PolicyDocumentType } from "../domain/index.js";
import { recordCurrentAcceptances } from "../infrastructure/policy-store.js";
import { PolicyService } from "./policy.service.js";

const ADMIN_ID = "57000000-0000-4000-8000-000000000001";
const T0 = new Date("2026-10-01T10:00:00.000Z");
const DAY = 86_400_000;
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** L-03 / L-01 / D-09 / D-49 against a real database: versions, acceptances and re-acceptance. */
describe("policy documents and acceptances", () => {
  let database: IsolatedTestDatabase;
  let service: PolicyService;
  let clock = T0;
  const context = { ip: "203.0.113.5", userAgent: "policy-test-agent" };

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new PolicyService(database.client, () => clock);
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  beforeEach(async () => {
    clock = T0;
    await resetDatabaseTables(database);
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'policy-admin@example.test','policy-admin@example.test','Policy Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, T0],
    );
  });

  /** Inserts a document directly. A published one defaults to effective at publication. */
  async function insertDocument(input: {
    readonly type: PolicyDocumentType;
    readonly version: string;
    readonly content?: string;
    readonly publishedAt?: Date | null;
    readonly effectiveAt?: Date | null;
    readonly createdAt?: Date;
  }): Promise<string> {
    const id = randomUUID();
    const content = input.content ?? `Draft wording for ${input.type} ${input.version}`;
    const publishedAt = input.publishedAt === undefined ? null : input.publishedAt;
    await database.client.query(
      `INSERT INTO policy_documents
         (id,document_type,version,title,content,content_sha256,published_at,effective_at,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        id,
        input.type,
        input.version,
        `${input.type} ${input.version}`,
        content,
        sha256(content),
        publishedAt,
        input.effectiveAt === undefined ? publishedAt : input.effectiveAt,
        input.createdAt ?? T0,
      ],
    );
    return id;
  }

  const publishedAgo = (days: number) => new Date(T0.getTime() - days * DAY);

  /** The migration's placeholders, which a reset removes. */
  async function insertLegacyPlaceholders(): Promise<void> {
    for (const type of ["TERMS", "PRIVACY", "RISK_DISCLOSURE"] as const) {
      await insertDocument({
        type,
        version: LEGACY_POLICY_VERSION,
        content: `Placeholder for ${type} acceptances recorded before versioning.`,
        publishedAt: publishedAgo(400),
      });
    }
  }

  async function newTrader(options: { readonly legacyProfile?: boolean } = {}): Promise<string> {
    const userId = randomUUID();
    await database.client
      .query(
        `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,nextval(pg_get_serial_sequence('users','display_number')),$2,$2,'ACTIVE',$3,$3)`,
        [userId, `${userId}@example.test`, T0],
      )
      .catch(async () => {
        await database.client.query(
          `INSERT INTO users
           (id,display_number,email_normalized,email_original,status,created_at,updated_at)
         VALUES ($1,(SELECT COALESCE(max(display_number),570000)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
          [userId, `${userId}@example.test`, T0],
        );
      });
    await database.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Pol','Icy','CH',false,$2,$2,$2,$2,$2)`,
      [userId, options.legacyProfile === false ? publishedAgo(0) : publishedAgo(300)],
    );
    return userId;
  }

  const acceptanceRows = async (userId: string) =>
    (
      await database.client.query<{
        document_type: string;
        version: string;
        content_sha256: string;
        context: string;
        ip: string | null;
        user_agent: string | null;
      }>(
        `SELECT document_type,version,content_sha256,context,host(ip) AS ip,user_agent
           FROM policy_acceptances WHERE user_id=$1 ORDER BY accepted_at,document_type,context`,
        [userId],
      )
    ).rows;

  describe("public page view (L-01)", () => {
    it("shows nothing but the DRAFT banner when no document exists", async () => {
      const view = await service.pageView("TERMS");
      expect(view.display).toEqual({
        kind: "NONE",
        draftBanner: "DRAFT — REQUIRES LEGAL REVIEW",
        document: null,
      });
      expect(view.history).toEqual([]);
      expect(view.upcoming).toBeNull();
    });

    it("shows the latest draft, flagged, while only the legacy placeholder is published", async () => {
      await insertLegacyPlaceholders();
      await insertDocument({ type: "TERMS", version: "2026-draft-1", content: "Older draft" });
      const newer = await insertDocument({
        type: "TERMS",
        version: "2026-draft-2",
        content: "Newer draft",
        createdAt: new Date(T0.getTime() + 1_000),
      });
      const view = await service.pageView("TERMS");
      expect(view.display.kind).toBe("DRAFT");
      expect(view.display.draftBanner).toBe("DRAFT — REQUIRES LEGAL REVIEW");
      expect(view.display.document).toMatchObject({
        id: newer,
        version: "2026-draft-2",
        content: "Newer draft",
        publishedAt: null,
      });
      // The placeholder is history ("accepted before versioning"), never the page text.
      expect(view.history.map((entry) => entry.version)).toEqual([LEGACY_POLICY_VERSION]);
      expect(view.history[0]?.legacy).toBe(true);
    });

    it("drops the banner once the founder has published a version, and ignores later drafts", async () => {
      await insertLegacyPlaceholders();
      const published = await insertDocument({
        type: "TERMS",
        version: "2026-10",
        content: "Published wording",
        publishedAt: publishedAgo(2),
      });
      await insertDocument({ type: "TERMS", version: "2026-11-draft", content: "Next draft" });
      const view = await service.pageView("TERMS");
      expect(view.display.kind).toBe("PUBLISHED");
      expect(view.display.draftBanner).toBeNull();
      expect(view.display.document).toMatchObject({ id: published, content: "Published wording" });
      expect(view.history.map((entry) => entry.version)).toEqual([
        "2026-10",
        LEGACY_POLICY_VERSION,
      ]);
    });

    it("keeps a scheduled version out of the page until it takes effect, and announces it", async () => {
      await insertLegacyPlaceholders();
      await insertDocument({
        type: "TERMS",
        version: "2026-10",
        publishedAt: publishedAgo(10),
        content: "Current wording",
      });
      const scheduled = await insertDocument({
        type: "TERMS",
        version: "2026-12",
        publishedAt: publishedAgo(1),
        effectiveAt: new Date(T0.getTime() + 7 * DAY),
        content: "Future wording",
      });
      const before = await service.pageView("TERMS");
      expect(before.display.document?.version).toBe("2026-10");
      expect(before.upcoming).toMatchObject({ id: scheduled, version: "2026-12" });
      expect(await service.version("TERMS", "2026-12")).toBeNull();
      clock = new Date(T0.getTime() + 8 * DAY);
      const after = await service.pageView("TERMS");
      expect(after.display.document?.version).toBe("2026-12");
      expect(after.upcoming).toBeNull();
      expect(await service.version("TERMS", "2026-12")).toMatchObject({
        content: "Future wording",
      });
    });

    it("serves a historical effective version, never a draft", async () => {
      await insertDocument({
        type: "REFUND",
        version: "r1",
        publishedAt: publishedAgo(30),
        content: "First refund wording",
      });
      await insertDocument({ type: "REFUND", version: "r2-draft", content: "Draft" });
      expect(await service.version("REFUND", "r1")).toMatchObject({
        version: "r1",
        content: "First refund wording",
        contentSha256: sha256("First refund wording"),
      });
      expect(await service.version("REFUND", "r2-draft")).toBeNull();
      expect(await service.version("REFUND", "unknown")).toBeNull();
      expect(await service.version("PAYOUT", "r1")).toBeNull();
    });
  });

  describe("Admin lifecycle (draft, publish once, history)", () => {
    const draft = (overrides: Partial<Parameters<PolicyService["createDraft"]>[0]> = {}) => ({
      documentType: "TERMS" as const,
      version: "2026-10",
      title: "Terms of Service",
      content: "Draft terms wording.",
      adminId: ADMIN_ID,
      ...overrides,
    });

    it("stores the draft with the SHA-256 of its exact content", async () => {
      const created = await service.createDraft(draft({ content: "Exact wording é ✓" }));
      expect(created).toMatchObject({
        documentType: "TERMS",
        version: "2026-10",
        publishedAt: null,
        effectiveAt: null,
        contentSha256: sha256("Exact wording é ✓"),
      });
    });

    it("refuses the reserved legacy label and a repeated version", async () => {
      await expect(
        service.createDraft(draft({ version: LEGACY_POLICY_VERSION })),
      ).rejects.toMatchObject({
        code: "POLICY_VERSION_RESERVED",
      });
      await service.createDraft(draft());
      await expect(service.createDraft(draft())).rejects.toMatchObject({
        code: "POLICY_VERSION_EXISTS",
      });
      // The same label for another document type is a different document.
      await expect(service.createDraft(draft({ documentType: "PRIVACY" }))).resolves.toMatchObject({
        documentType: "PRIVACY",
      });
    });

    it("publishes exactly once, effective now by default", async () => {
      const created = await service.createDraft(draft());
      const published = await service.publish({ id: created.id });
      expect(published).toMatchObject({
        id: created.id,
        publishedAt: T0.toISOString(),
        effectiveAt: T0.toISOString(),
      });
      await expect(service.publish({ id: created.id })).rejects.toMatchObject({
        code: "POLICY_ALREADY_PUBLISHED",
      });
      await expect(service.publish({ id: randomUUID() })).rejects.toMatchObject({
        code: "POLICY_DOCUMENT_NOT_FOUND",
      });
    });

    it("refuses an effective date before publication and accepts a notice period", async () => {
      const created = await service.createDraft(draft());
      await expect(
        service.publish({ id: created.id, effectiveAt: new Date(T0.getTime() - 1) }),
      ).rejects.toMatchObject({ code: "POLICY_EFFECTIVE_DATE_INVALID" });
      const later = new Date(T0.getTime() + 14 * DAY);
      await expect(service.publish({ id: created.id, effectiveAt: later })).resolves.toMatchObject({
        effectiveAt: later.toISOString(),
      });
    });

    it("keeps a published version final in the database, and a draft discardable", async () => {
      const created = await service.createDraft(draft());
      const discardable = await service.createDraft(draft({ version: "2026-11" }));
      await service.publish({ id: created.id });
      await expect(
        database.client.query("UPDATE policy_documents SET content='changed' WHERE id=$1", [
          created.id,
        ]),
      ).rejects.toThrow(/POLICY_DOCUMENT_IMMUTABLE/);
      await expect(
        database.client.query("UPDATE policy_documents SET effective_at=now() WHERE id=$1", [
          created.id,
        ]),
      ).rejects.toThrow(/POLICY_DOCUMENT_PUBLISHED/);
      await expect(service.discardDraft(created.id)).rejects.toMatchObject({
        code: "POLICY_ALREADY_PUBLISHED",
      });
      await expect(service.discardDraft(discardable.id)).resolves.toEqual({
        id: discardable.id,
        discarded: true,
      });
      await expect(service.adminGet(discardable.id)).rejects.toMatchObject({
        code: "POLICY_DOCUMENT_NOT_FOUND",
      });
    });

    it("lists drafts, scheduled and published versions with their acceptance counts", async () => {
      const current = await insertDocument({
        type: "TERMS",
        version: "t1",
        publishedAt: publishedAgo(5),
      });
      await insertDocument({
        type: "TERMS",
        version: "t2",
        publishedAt: publishedAgo(1),
        effectiveAt: new Date(T0.getTime() + DAY),
      });
      await insertDocument({ type: "TERMS", version: "t3-draft" });
      const userId = await newTrader();
      await database.client.query(
        `INSERT INTO policy_acceptances
           (id,user_id,document_id,document_type,version,content_sha256,accepted_at,context)
         SELECT gen_random_uuid(),$1,id,document_type,version,content_sha256,$2,'REGISTER'
           FROM policy_documents WHERE id=$3`,
        [userId, T0, current],
      );
      const rows = await service.adminList("TERMS");
      expect(Object.fromEntries(rows.map((row) => [row.version, row.status]))).toEqual({
        t1: "PUBLISHED",
        t2: "SCHEDULED",
        "t3-draft": "DRAFT",
      });
      expect(rows.find((row) => row.version === "t1")?.acceptanceCount).toBe("1");
      expect(await service.adminList("PRIVACY")).toEqual([]);
    });
  });

  describe("acceptances at registration and checkout", () => {
    it("records the version, hash, IP and user agent of each current document at registration", async () => {
      const terms = await insertDocument({
        type: "TERMS",
        version: "t1",
        publishedAt: publishedAgo(3),
        content: "Terms t1",
      });
      await insertDocument({ type: "PRIVACY", version: "p1", publishedAt: publishedAgo(3) });
      await insertDocument({
        type: "RISK_DISCLOSURE",
        version: "d1",
        publishedAt: publishedAgo(3),
      });
      const userId = await newTrader({ legacyProfile: false });
      const recorded = await recordCurrentAcceptances(database.client, {
        userId,
        types: ["TERMS", "PRIVACY", "RISK_DISCLOSURE"],
        context: "REGISTER",
        acceptedAt: T0,
        ip: context.ip,
        userAgent: context.userAgent,
      });
      expect(recorded.map((document) => document.id)).toContain(terms);
      expect(await acceptanceRows(userId)).toEqual([
        {
          document_type: "PRIVACY",
          version: "p1",
          content_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
          context: "REGISTER",
          ip: "203.0.113.5",
          user_agent: "policy-test-agent",
        },
        expect.objectContaining({ document_type: "RISK_DISCLOSURE", version: "d1" }),
        expect.objectContaining({
          document_type: "TERMS",
          version: "t1",
          content_sha256: sha256("Terms t1"),
        }),
      ]);
    });

    it("skips a type with no published version and stores no IP for an unusable address", async () => {
      await insertDocument({ type: "TERMS", version: "t1", publishedAt: publishedAgo(3) });
      await insertDocument({ type: "PRIVACY", version: "p-draft" });
      const userId = await newTrader({ legacyProfile: false });
      await recordCurrentAcceptances(database.client, {
        userId,
        types: ["TERMS", "PRIVACY", "RISK_DISCLOSURE"],
        context: "REGISTER",
        acceptedAt: T0,
        ip: "not-an-ip",
        userAgent: "x".repeat(2000),
      });
      const rows = await acceptanceRows(userId);
      expect(rows.map((row) => row.document_type)).toEqual(["TERMS"]);
      expect(rows[0]?.ip).toBeNull();
      expect(rows[0]?.user_agent).toHaveLength(512);
    });

    it("never records a draft or a not-yet-effective version as accepted", async () => {
      await insertDocument({ type: "TERMS", version: "t-draft" });
      await insertDocument({
        type: "TERMS",
        version: "t-later",
        publishedAt: publishedAgo(1),
        effectiveAt: new Date(T0.getTime() + DAY),
      });
      const userId = await newTrader({ legacyProfile: false });
      await recordCurrentAcceptances(database.client, {
        userId,
        types: ["TERMS"],
        context: "REGISTER",
        acceptedAt: T0,
        ip: context.ip,
        userAgent: context.userAgent,
      });
      expect(await acceptanceRows(userId)).toEqual([]);
    });

    it("D-49: the checkout confirmation records Terms, Refund and Risk Disclosure, skipping Privacy and unpublished Refund", async () => {
      await insertDocument({ type: "TERMS", version: "t1", publishedAt: publishedAgo(3) });
      await insertDocument({ type: "PRIVACY", version: "p1", publishedAt: publishedAgo(3) });
      await insertDocument({
        type: "RISK_DISCLOSURE",
        version: "d1",
        publishedAt: publishedAgo(3),
      });
      await insertDocument({ type: "REFUND", version: "r-draft" });
      const userId = await newTrader({ legacyProfile: false });
      await service.recordCheckoutAcceptances(userId, true, context);
      expect((await acceptanceRows(userId)).map((row) => [row.document_type, row.context])).toEqual(
        [
          ["RISK_DISCLOSURE", "CHECKOUT"],
          ["TERMS", "CHECKOUT"],
        ],
      );
      // Once Refund is published, the next checkout records it too.
      await insertDocument({ type: "REFUND", version: "r1", publishedAt: publishedAgo(0) });
      await service.recordCheckoutAcceptances(userId, true, context);
      const types = (await acceptanceRows(userId)).map((row) => row.document_type).sort();
      expect(types).toEqual(["REFUND", "RISK_DISCLOSURE", "RISK_DISCLOSURE", "TERMS", "TERMS"]);
    });

    it("D-49: every purchase appends evidence and each row names the version current at that time", async () => {
      const first = await insertDocument({
        type: "TERMS",
        version: "t1",
        publishedAt: publishedAgo(5),
        content: "Terms one",
      });
      const userId = await newTrader({ legacyProfile: false });
      await service.recordCheckoutAcceptances(userId, true, context);
      await service.recordCheckoutAcceptances(userId, true, context);
      await insertDocument({
        type: "TERMS",
        version: "t2",
        publishedAt: publishedAgo(1),
        content: "Terms two",
      });
      await service.recordCheckoutAcceptances(userId, true, context);
      const rows = (await acceptanceRows(userId)).filter((row) => row.document_type === "TERMS");
      expect(rows.map((row) => row.version)).toEqual(["t1", "t1", "t2"]);
      expect(rows[2]?.content_sha256).toBe(sha256("Terms two"));
      expect(first).toBeDefined();
    });

    it.each([undefined, false])(
      "D-49: refuses to record anything unless confirmed is true (%s)",
      async (confirmed) => {
        await insertDocument({ type: "TERMS", version: "t1", publishedAt: publishedAgo(1) });
        const userId = await newTrader({ legacyProfile: false });
        await expect(
          service.recordCheckoutAcceptances(userId, confirmed, context),
        ).rejects.toMatchObject({ code: "POLICY_CHECKOUT_ACCEPTANCE_REQUIRED" });
        expect(await acceptanceRows(userId)).toEqual([]);
      },
    );

    it("keeps acceptance evidence append-only", async () => {
      await insertDocument({ type: "TERMS", version: "t1", publishedAt: publishedAgo(1) });
      const userId = await newTrader({ legacyProfile: false });
      await service.recordCheckoutAcceptances(userId, true, context);
      await expect(
        database.client.query("UPDATE policy_acceptances SET accepted_at=now() WHERE user_id=$1", [
          userId,
        ]),
      ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
      await expect(
        database.client.query("DELETE FROM policy_acceptances WHERE user_id=$1", [userId]),
      ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
    });
  });

  describe("re-acceptance after a new version (D-09)", () => {
    it("does not block anyone while the current version is the legacy placeholder", async () => {
      await insertLegacyPlaceholders();
      const userId = await newTrader();
      const status = await service.traderStatus(userId);
      expect(status.blocked).toBe(false);
      expect(status.required.map((document) => document.documentType)).toEqual([
        "PRIVACY",
        "RISK_DISCLOSURE",
        "TERMS",
      ]);
      await expect(service.assertNothingOutstanding(userId)).resolves.toBeUndefined();
    });

    it("blocks until the trader accepts a newly effective Terms version, then records the acceptance", async () => {
      await insertLegacyPlaceholders();
      const userId = await newTrader();
      const draft = await service.createDraft({
        documentType: "TERMS",
        version: "2026-10",
        title: "Terms of Service",
        content: "New terms wording.",
        adminId: ADMIN_ID,
      });
      await service.publish({ id: draft.id });
      const status = await service.traderStatus(userId);
      expect(status.blocked).toBe(true);
      expect(
        status.outstanding.map((document) => [document.documentType, document.version]),
      ).toEqual([["TERMS", "2026-10"]]);
      await expect(service.assertNothingOutstanding(userId)).rejects.toMatchObject({
        code: "POLICY_ACCEPTANCE_REQUIRED",
      });
      const cleared = await service.acceptCurrent(userId, [draft.id], context);
      expect(cleared.blocked).toBe(false);
      expect(await acceptanceRows(userId)).toEqual([
        {
          document_type: "TERMS",
          version: "2026-10",
          content_sha256: sha256("New terms wording."),
          context: "REACCEPTANCE",
          ip: "203.0.113.5",
          user_agent: "policy-test-agent",
        },
      ]);
      // Accepting again is harmless: one row per version.
      await service.acceptCurrent(userId, [draft.id], context);
      expect(await acceptanceRows(userId)).toHaveLength(1);
    });

    it("needs every changed document accepted, and only the ones that changed", async () => {
      await insertLegacyPlaceholders();
      const userId = await newTrader();
      const terms = await insertDocument({
        type: "TERMS",
        version: "t2",
        publishedAt: publishedAgo(0),
      });
      const risk = await insertDocument({
        type: "RISK_DISCLOSURE",
        version: "d2",
        publishedAt: publishedAgo(0),
      });
      const status = await service.traderStatus(userId);
      expect(status.outstanding.map((document) => document.documentType)).toEqual([
        "RISK_DISCLOSURE",
        "TERMS",
      ]);
      expect((await service.acceptCurrent(userId, [terms], context)).outstanding).toHaveLength(1);
      expect((await service.acceptCurrent(userId, [risk], context)).blocked).toBe(false);
    });

    it("does not block for Refund or Payout terms, which are presented where they apply", async () => {
      await insertLegacyPlaceholders();
      const userId = await newTrader();
      await insertDocument({ type: "REFUND", version: "r1", publishedAt: publishedAgo(0) });
      await insertDocument({ type: "PAYOUT", version: "o1", publishedAt: publishedAgo(0) });
      expect((await service.traderStatus(userId)).blocked).toBe(false);
    });

    it("does not enforce a scheduled version before it takes effect", async () => {
      await insertLegacyPlaceholders();
      const userId = await newTrader();
      const scheduled = await insertDocument({
        type: "TERMS",
        version: "2026-12",
        publishedAt: publishedAgo(0),
        effectiveAt: new Date(T0.getTime() + 7 * DAY),
      });
      expect((await service.traderStatus(userId)).blocked).toBe(false);
      await expect(service.acceptCurrent(userId, [scheduled], context)).rejects.toMatchObject({
        code: "POLICY_DOCUMENT_NOT_CURRENT",
      });
      clock = new Date(T0.getTime() + 7 * DAY);
      const status = await service.traderStatus(userId);
      expect(status.blocked).toBe(true);
      expect(status.outstanding[0]).toMatchObject({ id: scheduled, version: "2026-12" });
    });

    it("only lets a trader accept the current effective version", async () => {
      await insertLegacyPlaceholders();
      const userId = await newTrader();
      const old = await insertDocument({
        type: "TERMS",
        version: "t1",
        publishedAt: publishedAgo(5),
      });
      const current = await insertDocument({
        type: "TERMS",
        version: "t2",
        publishedAt: publishedAgo(1),
      });
      const draft = await insertDocument({ type: "TERMS", version: "t3-draft" });
      for (const ids of [[old], [draft], [randomUUID()], [] as string[], [current, old]]) {
        await expect(service.acceptCurrent(userId, ids, context)).rejects.toMatchObject({
          code: "POLICY_DOCUMENT_NOT_CURRENT",
        });
      }
      expect(await acceptanceRows(userId)).toEqual([]);
      await expect(service.acceptCurrent(userId, [current], context)).resolves.toMatchObject({
        blocked: false,
      });
    });

    it("keeps a trader who accepted the current version at registration unblocked until the next one", async () => {
      await insertLegacyPlaceholders();
      const t1 = await insertDocument({
        type: "TERMS",
        version: "t1",
        publishedAt: publishedAgo(5),
      });
      const userId = await newTrader({ legacyProfile: false });
      await recordCurrentAcceptances(database.client, {
        userId,
        types: ["TERMS", "PRIVACY", "RISK_DISCLOSURE"],
        context: "REGISTER",
        acceptedAt: T0,
        ip: context.ip,
        userAgent: context.userAgent,
      });
      expect((await service.traderStatus(userId)).blocked).toBe(false);
      const t2 = await insertDocument({
        type: "TERMS",
        version: "t2",
        publishedAt: publishedAgo(0),
      });
      expect(
        (await service.traderStatus(userId)).outstanding.map((document) => document.id),
      ).toEqual([t2]);
      expect(t1).not.toBe(t2);
    });
  });
});
