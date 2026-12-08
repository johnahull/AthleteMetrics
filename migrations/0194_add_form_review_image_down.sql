-- Down migration 0194: drop has_image and make video_id / video_url NOT NULL again
--
-- Refuses while any review has no video (an image-only review): delete those rows (and their bucket objects) first.
-- Kinogram objects of the remaining rows are NOT deleted by this script; run `npm run media:sweep-orphans -- --apply`
-- afterwards. Forgets the manual_migrations row so db:migrate:manual re-applies 0194.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM athlete_form_reviews WHERE video_id IS NULL OR video_url IS NULL) THEN
    RAISE EXCEPTION '0194 down: athlete_form_reviews has rows with no video (image-only reviews); delete them first';
  END IF;
END $$;

ALTER TABLE athlete_form_reviews ALTER COLUMN video_id SET NOT NULL;
ALTER TABLE athlete_form_reviews ALTER COLUMN video_url SET NOT NULL;
ALTER TABLE athlete_form_reviews DROP COLUMN IF EXISTS has_image;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0194_add_form_review_image';
  END IF;
END $$;
