-- Down migration 0208. Every session stays, but the dates of a repeat are no longer linked. Forgets the
-- manual_migrations row so db:migrate:manual re-applies 0208. Run it before the 0199 down.

DROP INDEX IF EXISTS training_sessions_repeat_idx;
ALTER TABLE IF EXISTS training_sessions DROP CONSTRAINT IF EXISTS training_sessions_repeat_pair;
ALTER TABLE IF EXISTS training_sessions DROP CONSTRAINT IF EXISTS training_sessions_repeat_slot_valid;
ALTER TABLE IF EXISTS training_sessions DROP CONSTRAINT IF EXISTS training_sessions_repeat_no_program;
ALTER TABLE IF EXISTS training_sessions DROP COLUMN IF EXISTS repeat_slot;
ALTER TABLE IF EXISTS training_sessions DROP COLUMN IF EXISTS repeat_id;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0208_add_session_repeats';
  END IF;
END $$;
