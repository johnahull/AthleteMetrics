-- Down Migration 0190: drop reports.result_notes (the coach's result-note edits are lost)
--
-- Forgets the manual_migrations row so db:migrate:manual re-applies 0190.

ALTER TABLE reports DROP COLUMN IF EXISTS result_notes;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0190_add_report_result_notes';
  END IF;
END $$;
