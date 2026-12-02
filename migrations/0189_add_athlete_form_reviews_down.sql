-- Down migration 0189: drop athlete_form_reviews (every form review is lost) and the two notification preference columns
--
-- Forgets the manual_migrations row so db:migrate:manual re-applies 0189.

DROP TABLE IF EXISTS athlete_form_reviews;

ALTER TABLE notification_preferences DROP COLUMN IF EXISTS push_form_reviews;
ALTER TABLE notification_preferences DROP COLUMN IF EXISTS email_form_reviews;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0189_add_athlete_form_reviews';
  END IF;
END $$;
