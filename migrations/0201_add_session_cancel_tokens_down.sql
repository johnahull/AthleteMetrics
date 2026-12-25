-- Down migration 0201: drop the cancel links. Every link in an email already sent stops working.
-- Run it before the 0199 down migration. Forgets the manual_migrations row so db:migrate:manual re-applies 0201.

DROP TABLE IF EXISTS session_cancel_tokens;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0201_add_session_cancel_tokens';
  END IF;
END $$;
