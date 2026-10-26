import { withTransaction, type DatabaseClient } from "@propfirm/database";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import {
  CHECKOUT_ACCEPTANCE_TYPES,
  LEGACY_POLICY_VERSION,
  REQUIRED_ACCEPTANCE_TYPES,
  acceptanceRequired,
  checkoutAcceptanceRequired,
  policyError,
  type PolicyDocumentType,
  type PolicyPageView,
  type PolicyVersionContent,
} from "../domain/index.js";
import {
  acceptanceStatus,
  adminGetPolicy,
  adminListPolicies,
  insertDraft,
  policyPageView,
  publishedVersion,
  recordAcceptances,
  recordCurrentAcceptances,
  type AdminPolicyRow,
  type PolicyAcceptanceStatus,
} from "../infrastructure/policy-store.js";

export interface AcceptanceContext {
  readonly ip: string | undefined;
  readonly userAgent: string | undefined;
}

export interface TraderPolicyStatus {
  readonly required: readonly PolicyAcceptanceStatus[];
  readonly outstanding: readonly PolicyAcceptanceStatus[];
  readonly blocked: boolean;
}

function status(required: readonly PolicyAcceptanceStatus[]): TraderPolicyStatus {
  const outstanding = required.filter((document) => !document.accepted);
  return Object.freeze({ required, outstanding, blocked: outstanding.length > 0 });
}

/**
 * L-03 / L-01: versioned policy documents and the acceptance evidence for them. Reads are public;
 * acceptance is per trader; drafting and publishing are Admin (`POLICIES_MANAGE`) and audited.
 */
export class PolicyService {
  constructor(
    private readonly database: DatabaseClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  pageView(documentType: PolicyDocumentType): Promise<PolicyPageView> {
    return policyPageView(this.database, documentType, this.now());
  }

  version(documentType: PolicyDocumentType, version: string): Promise<PolicyVersionContent | null> {
    return publishedVersion(this.database, documentType, version, this.now());
  }

  async traderStatus(userId: string): Promise<TraderPolicyStatus> {
    return status(
      await acceptanceStatus(this.database, userId, REQUIRED_ACCEPTANCE_TYPES, this.now()),
    );
  }

  /** Re-acceptance gate (D-09). Throws POLICY_ACCEPTANCE_REQUIRED while a current version is unaccepted. */
  async assertNothingOutstanding(userId: string): Promise<void> {
    if ((await this.traderStatus(userId)).blocked) throw acceptanceRequired();
  }

  /** The trader accepts the current effective versions the dialog showed. */
  async acceptCurrent(
    userId: string,
    documentIds: readonly string[],
    context: AcceptanceContext,
  ): Promise<TraderPolicyStatus> {
    const acceptedAt = this.now();
    const wanted = [...new Set(documentIds)];
    return withTransaction(this.database.pool, async (transaction) => {
      const current = await acceptanceStatus(
        transaction,
        userId,
        REQUIRED_ACCEPTANCE_TYPES,
        acceptedAt,
      );
      const currentIds = new Set(current.map((document) => document.id));
      if (wanted.length === 0 || wanted.some((id) => !currentIds.has(id))) {
        throw policyError(
          "POLICY_DOCUMENT_NOT_CURRENT",
          "Only the current version of each document can be accepted.",
        );
      }
      await recordAcceptances(transaction, {
        userId,
        documentIds: wanted,
        context: "REACCEPTANCE",
        acceptedAt,
        ip: context.ip,
        userAgent: context.userAgent,
      });
      return status(
        await acceptanceStatus(transaction, userId, REQUIRED_ACCEPTANCE_TYPES, acceptedAt),
      );
    });
  }

  /**
   * D-49: the single checkout confirmation covers the Terms, the Refund Policy and the Risk
   * Disclosure. It records the current published version of each (a type with no published version
   * yet is skipped). `confirmed` must be exactly `true`.
   */
  async recordCheckoutAcceptances(
    userId: string,
    confirmed: boolean | undefined,
    context: AcceptanceContext,
  ): Promise<void> {
    if (confirmed !== true) throw checkoutAcceptanceRequired();
    await recordCurrentAcceptances(this.database, {
      userId,
      types: CHECKOUT_ACCEPTANCE_TYPES,
      context: "CHECKOUT",
      acceptedAt: this.now(),
      ip: context.ip,
      userAgent: context.userAgent,
    });
  }

  adminList(documentType?: PolicyDocumentType): Promise<readonly AdminPolicyRow[]> {
    return adminListPolicies(this.database, this.now(), documentType);
  }

  async adminGet(id: string): Promise<PolicyVersionContent> {
    const document = await adminGetPolicy(this.database, id);
    if (document === null) throw policyError("POLICY_DOCUMENT_NOT_FOUND", "Policy was not found");
    return document;
  }

  async createDraft(input: {
    readonly documentType: PolicyDocumentType;
    readonly version: string;
    readonly title: string;
    readonly content: string;
    readonly adminId: string;
  }) {
    if (input.version === LEGACY_POLICY_VERSION) {
      throw policyError("POLICY_VERSION_RESERVED", "That version label is reserved.");
    }
    return withTransaction(this.database.pool, async (transaction) => {
      try {
        const draft = await insertDraft(transaction, { ...input, createdAt: this.now() });
        await recordAdminAuditEvent(transaction, {
          targetId: draft.id,
          after: {
            documentType: draft.documentType,
            version: draft.version,
            contentSha256: draft.contentSha256,
          },
        });
        return draft;
      } catch (error: unknown) {
        if (
          typeof error === "object" &&
          error !== null &&
          "constraint" in error &&
          error.constraint === "policy_documents_type_version_unique"
        ) {
          throw policyError("POLICY_VERSION_EXISTS", "That version already exists.");
        }
        throw error;
      }
    });
  }

  discardDraft(id: string): Promise<{ readonly id: string; readonly discarded: true }> {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<{
        document_type: string;
        version: string;
        published_at: Date | null;
      }>("SELECT document_type,version,published_at FROM policy_documents WHERE id=$1 FOR UPDATE", [
        id,
      ]);
      const row = selected.rows[0];
      if (row === undefined) throw policyError("POLICY_DOCUMENT_NOT_FOUND", "Policy was not found");
      if (row.published_at !== null) {
        throw policyError("POLICY_ALREADY_PUBLISHED", "A published version cannot be discarded.");
      }
      await transaction.query("DELETE FROM policy_documents WHERE id=$1", [id]);
      await recordAdminAuditEvent(transaction, {
        before: { documentType: row.document_type, version: row.version, status: "DRAFT" },
      });
      return Object.freeze({ id, discarded: true as const });
    });
  }

  /**
   * Publishes a draft exactly once. `effectiveAt` defaults to now and may be later (notice period).
   * Publishing a TERMS, PRIVACY or RISK_DISCLOSURE version makes every trader accept it (D-09).
   */
  async publish(input: { readonly id: string; readonly effectiveAt?: Date | undefined }) {
    const publishedAt = this.now();
    const effectiveAt = input.effectiveAt ?? publishedAt;
    if (effectiveAt.getTime() < publishedAt.getTime()) {
      throw policyError(
        "POLICY_EFFECTIVE_DATE_INVALID",
        "The effective date cannot be before publication.",
      );
    }
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<{
        document_type: string;
        version: string;
        content_sha256: string;
        published_at: Date | null;
      }>(
        `SELECT document_type,version,content_sha256,published_at FROM policy_documents
          WHERE id=$1 FOR UPDATE`,
        [input.id],
      );
      const row = selected.rows[0];
      if (row === undefined) throw policyError("POLICY_DOCUMENT_NOT_FOUND", "Policy was not found");
      if (row.published_at !== null) {
        throw policyError("POLICY_ALREADY_PUBLISHED", "This version is already published.");
      }
      await transaction.query(
        "UPDATE policy_documents SET published_at=$2,effective_at=$3 WHERE id=$1",
        [input.id, publishedAt, effectiveAt],
      );
      await recordAdminAuditEvent(transaction, {
        before: { documentType: row.document_type, version: row.version, status: "DRAFT" },
        after: {
          documentType: row.document_type,
          version: row.version,
          contentSha256: row.content_sha256,
          publishedAt: publishedAt.toISOString(),
          effectiveAt: effectiveAt.toISOString(),
        },
      });
      return Object.freeze({
        id: input.id,
        documentType: row.document_type,
        version: row.version,
        publishedAt: publishedAt.toISOString(),
        effectiveAt: effectiveAt.toISOString(),
      });
    });
  }
}
