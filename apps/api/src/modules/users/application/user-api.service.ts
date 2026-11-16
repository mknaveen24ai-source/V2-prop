import { randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { withTransaction, type QueryResultRow } from "@propfirm/database";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { RealtimeRevocationService } from "../../../platform/security/realtime-revocation.service.js";
import { assertCountriesAllowed } from "../../compliance/domain/index.js";
import {
  lazyProfileNameCodec,
  profileName,
  type NameDecryptor,
  type ProfileNameCodec,
} from "./profile-name.js";

interface UserRow extends QueryResultRow {
  readonly id: string;
  readonly display_number: string | bigint;
  readonly email_normalized: string;
  readonly email_original: string;
  readonly email_verified_at: Date | null;
  readonly status: string;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly version: string | bigint;
  readonly first_name: string | null;
  readonly last_name: string | null;
  readonly first_name_encrypted: string | null;
  readonly last_name_encrypted: string | null;
  readonly country_code: string | null;
  readonly marketing_consent: boolean | null;
}

interface StoredProfileNameRow extends QueryResultRow {
  readonly first_name: string;
  readonly last_name: string;
  readonly first_name_encrypted: string | null;
  readonly last_name_encrypted: string | null;
  readonly first_name_search_hmac: string | null;
  readonly last_name_search_hmac: string | null;
}

interface SecurityEventRow extends QueryResultRow {
  readonly event_type: string;
  readonly success: boolean;
  readonly created_at: Date;
}

interface AdminUserCountsRow extends QueryResultRow {
  readonly accounts: string;
  readonly challenges: string;
  readonly funded: string;
  readonly payments: string;
  readonly payouts: string;
  readonly support_tickets: string;
  readonly active_sessions: string;
}

interface AdminUserSessionRow extends QueryResultRow {
  readonly id: string;
  readonly device_id: string | null;
  readonly created_ip: string | null;
  readonly last_ip: string | null;
  readonly user_agent: string | null;
  readonly approx_country: string | null;
  readonly approx_region: string | null;
  readonly created_at: Date;
  readonly last_active_at: Date;
  readonly last_refresh_at: Date | null;
  readonly expires_at: Date;
  readonly idle_expires_at: Date | null;
  readonly revoked_at: Date | null;
  readonly revoke_reason: string | null;
}

export class UserApiError extends Error {
  override readonly name = "UserApiError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * DB-02: names come from `profileName`. A name that cannot be decrypted gives `profile: null` (the
 * contract already allows it, and every client renders it), so `firstName` stays a non-empty string.
 */
function userDto(row: UserRow, names: NameDecryptor | (() => NameDecryptor)) {
  const name = profileName(row, names);
  return Object.freeze({
    id: row.id,
    displayNumber: row.display_number.toString(),
    email: row.email_original,
    emailVerifiedAt: row.email_verified_at?.toISOString() ?? null,
    status: row.status,
    profile:
      name.firstName === null
        ? null
        : Object.freeze({
            firstName: name.firstName,
            lastName: name.lastName,
            countryCode: row.country_code,
            marketingConsent: row.marketing_consent,
          }),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version.toString(),
  });
}

function securityEventDto(row: SecurityEventRow) {
  return Object.freeze({
    eventType: row.event_type,
    success: row.success,
    createdAt: row.created_at.toISOString(),
  });
}

function adminUserCountsDto(row: AdminUserCountsRow | undefined) {
  return Object.freeze({
    accounts: Number(row?.accounts ?? 0),
    challenges: Number(row?.challenges ?? 0),
    funded: Number(row?.funded ?? 0),
    payments: Number(row?.payments ?? 0),
    payouts: Number(row?.payouts ?? 0),
    supportTickets: Number(row?.support_tickets ?? 0),
    activeSessions: Number(row?.active_sessions ?? 0),
  });
}

function adminUserSessionDto(row: AdminUserSessionRow) {
  return Object.freeze({
    id: row.id,
    deviceId: row.device_id,
    createdIp: row.created_ip,
    lastIp: row.last_ip,
    userAgent: row.user_agent,
    approxCountry: row.approx_country,
    approxRegion: row.approx_region,
    createdAt: row.created_at.toISOString(),
    lastActiveAt: row.last_active_at.toISOString(),
    lastRefreshAt: row.last_refresh_at?.toISOString() ?? null,
    expiresAt: row.expires_at.toISOString(),
    idleExpiresAt: row.idle_expires_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
    revokeReason: row.revoke_reason,
  });
}

const USER_SELECT = `SELECT users.id,users.display_number,users.email_normalized,users.email_original,
  users.email_verified_at,users.status,users.created_at,users.updated_at,users.version,
  profile.first_name,profile.last_name,profile.first_name_encrypted,profile.last_name_encrypted,
  profile.country_code,profile.marketing_consent
 FROM users LEFT JOIN trader_profiles profile ON profile.user_id=users.id`;

@Injectable()
export class UserApiService {
  readonly #names: () => ProfileNameCodec = lazyProfileNameCodec();

  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Optional()
    @Inject(RealtimeRevocationService)
    private readonly realtimeRevocation?: RealtimeRevocationService,
  ) {}

  async me(userId: string) {
    const user = await this.user(userId);
    const counts = await this.clients.database.query<
      {
        trading_accounts: string;
        active_challenges: string;
        funded_accounts: string;
        open_support_tickets: string;
      } & QueryResultRow
    >(
      `SELECT
        (SELECT COUNT(*) FROM trading_accounts WHERE user_id=$1)::text AS trading_accounts,
        (SELECT COUNT(*) FROM challenges WHERE user_id=$1 AND status='ACTIVE')::text AS active_challenges,
        (SELECT COUNT(*) FROM funded_accounts WHERE user_id=$1)::text AS funded_accounts,
        (SELECT COUNT(*) FROM support_tickets WHERE user_id=$1 AND status NOT IN ('RESOLVED','CLOSED'))::text AS open_support_tickets`,
      [userId],
    );
    const summary = counts.rows[0];
    return Object.freeze({
      ...userDto(user, this.#names),
      accountSummary: Object.freeze({
        tradingAccounts: Number(summary?.trading_accounts ?? 0),
        activeChallenges: Number(summary?.active_challenges ?? 0),
        fundedAccounts: Number(summary?.funded_accounts ?? 0),
        openSupportTickets: Number(summary?.open_support_tickets ?? 0),
      }),
    });
  }

  async profile(userId: string) {
    return userDto(await this.user(userId), this.#names);
  }

  async updateProfile(
    userId: string,
    input: {
      readonly firstName?: string;
      readonly lastName?: string;
      readonly countryCode?: string;
      readonly marketingConsent?: boolean;
    },
  ) {
    // F-03: a trader cannot move the profile country into a restricted jurisdiction.
    assertCountriesAllowed([["PROFILE", input.countryCode]]);
    const row = await withTransaction(this.clients.database.pool, async (transaction) => {
      const current = (
        await transaction.query<StoredProfileNameRow>(
          `SELECT first_name,last_name,first_name_encrypted,last_name_encrypted,
                  first_name_search_hmac,last_name_search_hmac
             FROM trader_profiles WHERE user_id=$1 FOR UPDATE`,
          [userId],
        )
      ).rows[0];
      if (current === undefined) return undefined;
      // DB-02: a given name is encrypted and hashed; an unchanged name keeps its stored ciphertext
      // and hash, or is encrypted from the plaintext when the row predates the backfill. Both
      // names are therefore always written as a pair (CHECK trader_profiles_name_encrypted_pair_check).
      const side = (
        given: string | undefined,
        plaintext: string,
        encrypted: string | null,
        searchHmac: string | null,
      ) =>
        given === undefined && encrypted !== null
          ? { encrypted, searchHmac }
          : {
              encrypted: this.#names().encrypt(given ?? plaintext),
              searchHmac: this.#names().searchHash(given ?? plaintext),
            };
      const first = side(
        input.firstName,
        current.first_name,
        current.first_name_encrypted,
        current.first_name_search_hmac,
      );
      const last = side(
        input.lastName,
        current.last_name,
        current.last_name_encrypted,
        current.last_name_search_hmac,
      );
      const updated = await transaction.query<UserRow>(
        `UPDATE trader_profiles profile SET
            first_name=COALESCE($2,first_name),
            last_name=COALESCE($3,last_name),
            country_code=COALESCE($4,country_code),
            marketing_consent=COALESCE($5,marketing_consent),
            updated_at=$6,
            first_name_encrypted=$7,
            last_name_encrypted=$8,
            first_name_search_hmac=$9,
            last_name_search_hmac=$10
          FROM users
         WHERE profile.user_id=$1 AND users.id=profile.user_id
         RETURNING users.id,users.display_number,users.email_normalized,users.email_original,
                   users.email_verified_at,users.status,users.created_at,users.updated_at,users.version,
                   profile.first_name,profile.last_name,profile.first_name_encrypted,
                   profile.last_name_encrypted,profile.country_code,profile.marketing_consent`,
        [
          userId,
          input.firstName ?? null,
          input.lastName ?? null,
          input.countryCode ?? null,
          input.marketingConsent ?? null,
          new Date(),
          first.encrypted,
          last.encrypted,
          first.searchHmac,
          last.searchHmac,
        ],
      );
      return updated.rows[0];
    });
    if (row === undefined) throw new UserApiError("USER_NOT_FOUND", "User was not found");
    return userDto(row, this.#names);
  }

  async security(userId: string) {
    const [sessions, events] = await Promise.all([
      this.clients.database.query<{ count: string } & QueryResultRow>(
        `SELECT COUNT(*)::text AS count FROM trader_sessions
          WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP`,
        [userId],
      ),
      this.clients.database.query<SecurityEventRow>(
        `SELECT event_type,success,created_at FROM security_events
          WHERE principal_type='TRADER' AND principal_id=$1
          ORDER BY created_at DESC LIMIT 20`,
        [userId],
      ),
    ]);
    return Object.freeze({
      activeSessionCount: Number(sessions.rows[0]?.count ?? 0),
      recentSecurityEvents: Object.freeze(events.rows.map(securityEventDto)),
    });
  }

  async listAdminUsers(input: {
    readonly statuses?: readonly string[];
    readonly country?: string;
    readonly createdFrom?: Date;
    readonly createdTo?: Date;
    readonly funded?: boolean;
    readonly affiliate?: boolean;
    readonly openSupportTicket?: boolean;
    readonly query?: string;
    readonly limit: number;
  }) {
    const result = await this.clients.database.query<UserRow>(
      `${USER_SELECT}
       WHERE ($1::text[] IS NULL OR users.status=ANY($1))
         AND ($2::text IS NULL OR profile.country_code=$2)
         AND ($3::timestamptz IS NULL OR users.created_at >= $3)
         AND ($4::timestamptz IS NULL OR users.created_at <= $4)
         AND ($5::boolean IS NULL OR EXISTS (SELECT 1 FROM funded_accounts funded WHERE funded.user_id=users.id)=$5)
         AND ($6::boolean IS NULL OR EXISTS (SELECT 1 FROM affiliate_profiles affiliate WHERE affiliate.user_id=users.id)=$6)
         AND ($7::boolean IS NULL OR EXISTS (
           SELECT 1 FROM support_tickets ticket WHERE ticket.user_id=users.id
            AND ticket.status NOT IN ('RESOLVED','CLOSED'))=$7)
         AND ($8::text IS NULL OR users.email_normalized ILIKE '%' || $8 || '%'
              OR users.display_number::text=$8
              OR profile.first_name_search_hmac=$10
              OR profile.last_name_search_hmac=$10)
       ORDER BY users.created_at DESC,users.id DESC LIMIT $9`,
      [
        input.statuses ?? null,
        input.country ?? null,
        input.createdFrom ?? null,
        input.createdTo ?? null,
        input.funded ?? null,
        input.affiliate ?? null,
        input.openSupportTicket ?? null,
        input.query ?? null,
        input.limit,
        // D-84: exact full first or last name through the keyed hash; partial-name search ended.
        input.query === undefined ? null : this.#names().searchHash(input.query),
      ],
    );
    return Object.freeze(result.rows.map((row) => userDto(row, this.#names)));
  }

  async adminUser(userId: string) {
    const base = userDto(await this.user(userId), this.#names);
    const counts = await this.clients.database.query<AdminUserCountsRow>(
      `SELECT
        (SELECT COUNT(*) FROM trading_accounts WHERE user_id=$1)::text AS accounts,
        (SELECT COUNT(*) FROM challenges WHERE user_id=$1)::text AS challenges,
        (SELECT COUNT(*) FROM funded_accounts WHERE user_id=$1)::text AS funded,
        (SELECT COUNT(*) FROM payments WHERE user_id=$1)::text AS payments,
        (SELECT COUNT(*) FROM payout_requests WHERE user_id=$1)::text AS payouts,
        (SELECT COUNT(*) FROM support_tickets WHERE user_id=$1)::text AS support_tickets,
        (SELECT COUNT(*) FROM trader_sessions WHERE user_id=$1 AND revoked_at IS NULL
          AND expires_at>CURRENT_TIMESTAMP)::text AS active_sessions`,
      [userId],
    );
    return Object.freeze({ ...base, counts: adminUserCountsDto(counts.rows[0]) });
  }

  async adminUserSessions(userId: string) {
    await this.user(userId);
    const result = await this.clients.database.query<AdminUserSessionRow>(
      `SELECT id,device_id,created_ip::text,last_ip::text,user_agent,approx_country,approx_region,
              created_at,last_active_at,last_refresh_at,expires_at,idle_expires_at,revoked_at,revoke_reason
         FROM trader_sessions WHERE user_id=$1 ORDER BY last_active_at DESC,id DESC`,
      [userId],
    );
    return Object.freeze(result.rows.map(adminUserSessionDto));
  }

  async suspend(adminId: string, userId: string, reason: string) {
    return this.changeStatus(adminId, userId, "SUSPENDED", reason);
  }

  async reactivate(adminId: string, userId: string, reason: string) {
    return this.changeStatus(adminId, userId, "ACTIVE", reason);
  }

  async logoutAll(adminId: string, userId: string, reason: string) {
    const result = await withTransaction(this.clients.database.pool, async (transaction) => {
      const locked = await transaction.query<{ token_version: string | bigint } & QueryResultRow>(
        "SELECT token_version FROM users WHERE id=$1 FOR UPDATE",
        [userId],
      );
      if (locked.rows[0] === undefined)
        throw new UserApiError("USER_NOT_FOUND", "User was not found");
      const now = new Date();
      await transaction.query(
        "UPDATE users SET token_version=token_version+1,updated_at=$2,version=version+1 WHERE id=$1",
        [userId, now],
      );
      await transaction.query(
        `UPDATE trader_sessions SET revoked_at=COALESCE(revoked_at,$2),
                revoke_reason='ADMIN_LOGOUT_ALL',version=version+1
          WHERE user_id=$1 AND revoked_at IS NULL`,
        [userId, now],
      );
      await this.adminSecurityEvent(
        transaction,
        adminId,
        userId,
        "ADMIN_USER_LOGOUT_ALL",
        reason,
        now,
        { before: null, after: { sessionsRevoked: true } },
      );
      return Object.freeze({ userId, loggedOut: true });
    });
    await this.realtimeRevocation?.revoke({ userId });
    return result;
  }

  private async user(userId: string): Promise<UserRow> {
    const result = await this.clients.database.query<UserRow>(`${USER_SELECT} WHERE users.id=$1`, [
      userId,
    ]);
    const row = result.rows[0];
    if (row === undefined) throw new UserApiError("USER_NOT_FOUND", "User was not found");
    return row;
  }

  private async changeStatus(
    adminId: string,
    userId: string,
    status: "ACTIVE" | "SUSPENDED",
    reason: string,
  ) {
    await withTransaction(this.clients.database.pool, async (transaction) => {
      const locked = await transaction.query<{ status: string } & QueryResultRow>(
        "SELECT status FROM users WHERE id=$1 FOR UPDATE",
        [userId],
      );
      const user = locked.rows[0];
      if (user === undefined) throw new UserApiError("USER_NOT_FOUND", "User was not found");
      // L-02: an erased (pseudonymised) account is closed for good; nothing changes its status.
      if (user.status === "ERASED") {
        throw new UserApiError("USER_STATE_INVALID", "An erased account cannot be changed");
      }
      if (status === "ACTIVE" && user.status !== "SUSPENDED") {
        throw new UserApiError("USER_STATE_INVALID", "Only suspended users can be reactivated");
      }
      const now = new Date();
      await transaction.query(
        `UPDATE users SET status=$2,token_version=token_version+1,updated_at=$3,version=version+1
          WHERE id=$1`,
        [userId, status, now],
      );
      if (status === "SUSPENDED") {
        await transaction.query(
          `UPDATE trader_sessions SET revoked_at=COALESCE(revoked_at,$2),
                  revoke_reason='USER_SUSPENDED',version=version+1
            WHERE user_id=$1 AND revoked_at IS NULL`,
          [userId, now],
        );
      }
      await this.adminSecurityEvent(
        transaction,
        adminId,
        userId,
        status === "SUSPENDED" ? "ADMIN_USER_SUSPENDED" : "ADMIN_USER_REACTIVATED",
        reason,
        now,
        { before: { status: user.status }, after: { status } },
      );
    });
    await this.realtimeRevocation?.revoke({ userId });
    return this.adminUser(userId);
  }

  private async adminSecurityEvent(
    transaction: Parameters<Parameters<typeof withTransaction>[1]>[0],
    adminId: string,
    userId: string,
    eventType: string,
    reason: string,
    occurredAt: Date,
    change: { readonly before: unknown; readonly after: Record<string, unknown> },
  ): Promise<void> {
    await transaction.query(
      `INSERT INTO security_events
         (id,principal_type,principal_id,event_type,success,metadata,created_at)
       VALUES ($1,'TRADER',$2,$3,true,$4::jsonb,$5)`,
      [
        randomUUID(),
        userId,
        eventType,
        JSON.stringify({ actorAdminId: adminId, reason }),
        occurredAt,
      ],
    );
    // O-02: the single append-only admin audit trail, in the same transaction.
    await recordAdminAuditEvent(transaction, {
      before: change.before,
      after: { ...change.after, eventType, reason },
    });
  }
}
