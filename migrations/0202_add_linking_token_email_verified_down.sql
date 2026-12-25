-- Down migration 0202. Forgets the manual_migrations row so db:migrate:manual re-applies 0202.

ALTER TABLE account_linking_tokens DROP COLUMN IF EXISTS provider_email_verified;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0202_add_linking_token_email_verified';
  END IF;
END $$;
