-- Migration 0193: session and run link, and the report opt-in, on athlete_form_reviews (AM-FEAT-035, run media)
--
-- session_date: the training day the clip shows. run_id: calculationMetadata.runId of a device run on that day (the
-- service checks a verified measurement of this athlete and organization carries it; no foreign key, measurements keep
-- no FK to users either). include_on_reports: the coach opts the item into the individual report (default false).
-- CHECK: a run link only makes sense inside a session. Must match packages/shared/schema/tables/athlete-form-reviews.ts
-- (CI builds its DB with db:push), including the CHECK name.
--
-- The number is provisional: renumber at merge if another branch lands 0193 first (file, `_down`, test
-- `migration-0193-form-review-run-link`, tracking row, the line in docs/MIGRATION_SYSTEM_REMEDIATION.md).
--
-- IDEMPOTENT: safe to run multiple times.

ALTER TABLE athlete_form_reviews ADD COLUMN IF NOT EXISTS session_date DATE;
ALTER TABLE athlete_form_reviews ADD COLUMN IF NOT EXISTS run_id TEXT;
ALTER TABLE athlete_form_reviews ADD COLUMN IF NOT EXISTS include_on_reports BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'athlete_form_reviews_run_needs_session') THEN
    ALTER TABLE athlete_form_reviews
      ADD CONSTRAINT athlete_form_reviews_run_needs_session CHECK (run_id IS NULL OR session_date IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS athlete_form_reviews_athlete_org_session_idx
  ON athlete_form_reviews (athlete_id, organization_id, session_date);
