-- Down migration 0208: back to youth or adult. LOSSY: only a session or program for adults alone becomes adult again;
-- every other one becomes youth. Bookings stay, but no longer say that the coach added the athlete past the level.
-- Run it before the code is rolled back, and before the 0199 down migration. Forgets the manual_migrations row so
-- db:migrate:manual re-applies 0208.

UPDATE session_bookings SET overrides = array_remove(overrides, 'wrong_level') WHERE 'wrong_level' = ANY (overrides);
UPDATE program_enrollments SET overrides = array_remove(overrides, 'wrong_level') WHERE 'wrong_level' = ANY (overrides);
ALTER TABLE session_bookings DROP CONSTRAINT IF EXISTS session_bookings_overrides_valid;
ALTER TABLE session_bookings ADD CONSTRAINT session_bookings_overrides_valid CHECK (overrides <@ ARRAY['over_capacity', 'paused', 'no_parent_email']::text[]);
ALTER TABLE program_enrollments DROP CONSTRAINT IF EXISTS program_enrollments_overrides_valid;
ALTER TABLE program_enrollments ADD CONSTRAINT program_enrollments_overrides_valid CHECK (overrides <@ ARRAY['over_capacity', 'paused', 'no_parent_email']::text[]);

ALTER TABLE training_programs ADD COLUMN IF NOT EXISTS age_group TEXT;
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS age_group TEXT;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['training_programs', 'training_sessions'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = t AND column_name = 'levels') THEN
      EXECUTE format($sql$UPDATE %I SET age_group = CASE WHEN levels <@ ARRAY['adult'] THEN 'adult' ELSE 'youth' END WHERE age_group IS NULL$sql$, t);
    END IF;
  END LOOP;
END $$;

ALTER TABLE training_programs ALTER COLUMN age_group SET NOT NULL;
ALTER TABLE training_sessions ALTER COLUMN age_group SET NOT NULL;
ALTER TABLE training_programs DROP CONSTRAINT IF EXISTS training_programs_age_group_valid;
ALTER TABLE training_programs ADD CONSTRAINT training_programs_age_group_valid CHECK (age_group IN ('youth', 'adult'));
ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_age_group_valid;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_age_group_valid CHECK (age_group IN ('youth', 'adult'));
ALTER TABLE training_programs DROP COLUMN IF EXISTS levels;
ALTER TABLE training_sessions DROP COLUMN IF EXISTS levels;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0208_session_levels';
  END IF;
END $$;
