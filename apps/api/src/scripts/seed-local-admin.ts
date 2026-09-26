import { randomUUID } from "node:crypto";
import { loadApiConfig } from "@propfirm/config/server";
import { createDatabaseClient } from "@propfirm/database";
import { encryptTotpSecret, hashPassword } from "../modules/auth/shared/index.js";

const config = loadApiConfig();
if (config.appEnv !== "local")
  throw new Error("Local Admin seeding is allowed only in APP_ENV=local");

const email = process.env["LOCAL_ADMIN_EMAIL"]?.trim();
const password = process.env["LOCAL_ADMIN_PASSWORD"];
const totpSecret = process.env["LOCAL_ADMIN_TOTP_SECRET"]?.trim();
if (!email || !password || !totpSecret) {
  throw new Error(
    "LOCAL_ADMIN_EMAIL, LOCAL_ADMIN_PASSWORD, and LOCAL_ADMIN_TOTP_SECRET are required",
  );
}
if (password.length < 12)
  throw new Error("LOCAL_ADMIN_PASSWORD must contain at least 12 characters");
if (!/^[A-Z2-7]{16,128}$/.test(totpSecret)) {
  throw new Error("LOCAL_ADMIN_TOTP_SECRET must be an uppercase Base32 value");
}

const database = createDatabaseClient({ databaseUrl: config.database.url });
try {
  const now = new Date();
  const id = randomUUID();
  const normalized = email.toLowerCase();
  const passwordHash = await hashPassword(password, config.auth.argon2);
  const encryptedTotp = encryptTotpSecret(totpSecret, config.auth.admin.totpEncryptionKey);
  const existing = await database.query<{ id: string } & Record<string, unknown>>(
    "SELECT id FROM admin_identities WHERE email_normalized=$1",
    [normalized],
  );
  const adminId = existing.rows[0]?.id ?? id;
  if (existing.rowCount === 0) {
    await database.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
       VALUES ($1,$2,$3,'Local QA Admin','SUPER_ADMIN','ACTIVE',1,true,$4,$5,$5,0)`,
      [adminId, normalized, email, encryptedTotp, now],
    );
    await database.query(
      `INSERT INTO admin_credentials
         (admin_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [adminId, passwordHash, now],
    );
  } else {
    await database.query(
      `UPDATE admin_identities SET role='SUPER_ADMIN',status='ACTIVE',two_factor_enabled=true,
              totp_secret_encrypted=$2,token_version=token_version+1,updated_at=$3,version=version+1
        WHERE id=$1`,
      [adminId, encryptedTotp, now],
    );
    await database.query(
      `UPDATE admin_credentials SET password_hash=$2,password_changed_at=$3,updated_at=$3
        WHERE admin_id=$1`,
      [adminId, passwordHash, now],
    );
    await database.query(
      `UPDATE admin_sessions SET revoked_at=COALESCE(revoked_at,$2),
              revoke_reason='LOCAL_QA_RESEEDED',version=version+1
        WHERE admin_id=$1 AND revoked_at IS NULL`,
      [adminId, now],
    );
  }
  process.stdout.write(`Local QA Admin ready: ${email} (${adminId})\n`);
} finally {
  await database.close();
}
