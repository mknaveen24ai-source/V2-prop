-- DB-02 (D-84): trader first and last names at rest as AES-256-GCM ciphertext under the KYC keyring,
-- plus keyed search hashes (HMAC-SHA-256, 64 lowercase hex) for the exact Admin name search.
-- Forward-only and additive: four nullable columns, their shape CHECKs, two partial indexes and one
-- BEFORE UPDATE trigger. No DML, no DROP, no edit of an applied migration; erase_data_subject (0056)
-- is not re-created. The plaintext first_name / last_name columns stay and are still written, so an
-- older image keeps working; the application backfills existing rows (apps/api backfill script).
-- A plaintext-only rename by an older image clears the stale ciphertext (trigger below); run the
-- backfill again after rolling forward.
-- Apply on a populated database with a session lock_timeout (for example 5s) and retry: ALTER TABLE,
-- the CHECK validation and CREATE INDEX hold a lock on trader_profiles briefly.
ALTER TABLE "trader_profiles"
  ADD COLUMN "first_name_encrypted" text,
  ADD COLUMN "last_name_encrypted" text,
  ADD COLUMN "first_name_search_hmac" text,
  ADD COLUMN "last_name_search_hmac" text;
--> statement-breakpoint
-- Stored form of the KYC field cipher: v1:<key id>:<nonce>.<tag>.<ciphertext>, parts in base64.
ALTER TABLE "trader_profiles" ADD CONSTRAINT "trader_profiles_first_name_encrypted_shape_check"
  CHECK ("first_name_encrypted" IS NULL
         OR "first_name_encrypted" ~ '^v1:[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]*$');
--> statement-breakpoint
ALTER TABLE "trader_profiles" ADD CONSTRAINT "trader_profiles_last_name_encrypted_shape_check"
  CHECK ("last_name_encrypted" IS NULL
         OR "last_name_encrypted" ~ '^v1:[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]*$');
--> statement-breakpoint
ALTER TABLE "trader_profiles" ADD CONSTRAINT "trader_profiles_first_name_search_hmac_shape_check"
  CHECK ("first_name_search_hmac" IS NULL OR "first_name_search_hmac" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE "trader_profiles" ADD CONSTRAINT "trader_profiles_last_name_search_hmac_shape_check"
  CHECK ("last_name_search_hmac" IS NULL OR "last_name_search_hmac" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
-- Both names are encrypted together or not at all.
ALTER TABLE "trader_profiles" ADD CONSTRAINT "trader_profiles_name_encrypted_pair_check"
  CHECK (("first_name_encrypted" IS NULL) = ("last_name_encrypted" IS NULL));
--> statement-breakpoint
CREATE INDEX "trader_profiles_first_name_search_hmac_idx" ON "trader_profiles" ("first_name_search_hmac")
  WHERE "first_name_search_hmac" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "trader_profiles_last_name_search_hmac_idx" ON "trader_profiles" ("last_name_search_hmac")
  WHERE "last_name_search_hmac" IS NOT NULL;
--> statement-breakpoint
-- One BEFORE UPDATE trigger clears the ciphertext and both search hashes in two cases only:
-- 1. Erasure: erase_data_subject (0056) writes '[erased]' into the plaintext names inside an approved
--    erasure of this row's own user; in that same statement the four new columns are cleared.
--    Outside an approved erasure an '[erased]' write changes none of them.
-- 2. Stale ciphertext after a code-only rollback: an older image renames in plaintext only. When
--    first_name or last_name changes while both ciphertexts stay as they were, and neither new name
--    is '[erased]' (case 1 alone decides those), the four new columns are cleared, so readers use
--    the plaintext and the backfill encrypts the row again. The current image always writes fresh
--    ciphertext with a new name, and the backfill and --rehash never change a name, so case 2 never
--    fires for them.
CREATE FUNCTION public.blank_trader_profile_names_on_erasure() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.first_name = '[erased]' AND public.subject_erasure_allows(NEW.user_id) THEN
    NEW.first_name_encrypted := NULL;
    NEW.last_name_encrypted := NULL;
    NEW.first_name_search_hmac := NULL;
    NEW.last_name_search_hmac := NULL;
  ELSIF (NEW.first_name IS DISTINCT FROM OLD.first_name OR NEW.last_name IS DISTINCT FROM OLD.last_name)
        AND NEW.first_name_encrypted IS NOT DISTINCT FROM OLD.first_name_encrypted
        AND NEW.last_name_encrypted IS NOT DISTINCT FROM OLD.last_name_encrypted
        AND NEW.first_name <> '[erased]' AND NEW.last_name <> '[erased]' THEN
    NEW.first_name_encrypted := NULL;
    NEW.last_name_encrypted := NULL;
    NEW.first_name_search_hmac := NULL;
    NEW.last_name_search_hmac := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "trader_profiles_erasure_blank" BEFORE UPDATE ON "trader_profiles"
  FOR EACH ROW EXECUTE FUNCTION public.blank_trader_profile_names_on_erasure();
