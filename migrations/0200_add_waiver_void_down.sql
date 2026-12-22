-- Down migration 0200: drop the void columns and signed_by_guardian. WARNING: every voided waiver counts as on file
-- again, and who signed is lost.
-- Forgets the manual_migrations row so db:migrate:manual re-applies 0200.

ALTER TABLE IF EXISTS waiver_records DROP COLUMN IF EXISTS voided_by;
ALTER TABLE IF EXISTS waiver_records DROP COLUMN IF EXISTS voided_at;
ALTER TABLE IF EXISTS waiver_records DROP COLUMN IF EXISTS signed_by_guardian;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0200_add_waiver_void';
  END IF;
END $$;
