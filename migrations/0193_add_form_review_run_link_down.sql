-- Down migration 0193: drop the session / run link and the report opt-in (the links and opt-ins are lost; the reviews stay)
--
-- Forgets the manual_migrations row so db:migrate:manual re-applies 0193.

DROP INDEX IF EXISTS athlete_form_reviews_athlete_org_session_idx;
ALTER TABLE athlete_form_reviews DROP CONSTRAINT IF EXISTS athlete_form_reviews_run_needs_session;
ALTER TABLE athlete_form_reviews DROP COLUMN IF EXISTS session_date;
ALTER TABLE athlete_form_reviews DROP COLUMN IF EXISTS run_id;
ALTER TABLE athlete_form_reviews DROP COLUMN IF EXISTS include_on_reports;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0193_add_form_review_run_link';
  END IF;
END $$;
