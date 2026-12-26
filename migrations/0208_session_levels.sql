-- Migration 0208: session levels instead of youth or adult (AM-FEAT-038)
--
-- 1. training_programs.levels and training_sessions.levels: one or more of middle_school, high_school and adult. They
--    replace age_group: youth becomes middle and high school, adult stays adult.
-- 2. The override wrong_level: a coach added an athlete who fits none of the levels.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0199.
-- The code before this migration cannot read these tables after it. IDEMPOTENT: safe to run multiple times.

ALTER TABLE training_programs ADD COLUMN IF NOT EXISTS levels TEXT[];
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS levels TEXT[];

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['training_programs', 'training_sessions'] LOOP
    -- Gone on a second run
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = t AND column_name = 'age_group') THEN
      EXECUTE format($sql$UPDATE %I SET levels = CASE age_group WHEN 'adult' THEN ARRAY['adult'] ELSE ARRAY['middle_school', 'high_school'] END WHERE levels IS NULL$sql$, t);
    END IF;
  END LOOP;
END $$;

ALTER TABLE training_programs ALTER COLUMN levels SET NOT NULL;
ALTER TABLE training_sessions ALTER COLUMN levels SET NOT NULL;
ALTER TABLE training_programs DROP CONSTRAINT IF EXISTS training_programs_levels_valid;
ALTER TABLE training_programs ADD CONSTRAINT training_programs_levels_valid CHECK (cardinality(levels) > 0 AND levels <@ ARRAY['middle_school', 'high_school', 'adult']::text[]);
ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_levels_valid;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_levels_valid CHECK (cardinality(levels) > 0 AND levels <@ ARRAY['middle_school', 'high_school', 'adult']::text[]);

-- With their CHECKs
ALTER TABLE training_programs DROP COLUMN IF EXISTS age_group;
ALTER TABLE training_sessions DROP COLUMN IF EXISTS age_group;

ALTER TABLE program_enrollments DROP CONSTRAINT IF EXISTS program_enrollments_overrides_valid;
ALTER TABLE program_enrollments ADD CONSTRAINT program_enrollments_overrides_valid CHECK (overrides <@ ARRAY['over_capacity', 'paused', 'no_parent_email', 'wrong_level']::text[]);
ALTER TABLE session_bookings DROP CONSTRAINT IF EXISTS session_bookings_overrides_valid;
ALTER TABLE session_bookings ADD CONSTRAINT session_bookings_overrides_valid CHECK (overrides <@ ARRAY['over_capacity', 'paused', 'no_parent_email', 'wrong_level']::text[]);
