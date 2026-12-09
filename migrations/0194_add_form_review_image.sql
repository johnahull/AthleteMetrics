-- Migration 0194: kinogram image on athlete_form_reviews (AM-FEAT-035, run media)
--
-- has_image: the review has a kinogram in the private bucket, key form-reviews/<organization_id>/<id>.jpg (the object
-- lives outside the database; every row-delete path removes it). video_id / video_url become nullable: a review is now
-- video-only, image-only or both. No CHECK that one of them is set: a review is created first and the image uploaded
-- after, so a briefly empty row is allowed (and deletable). Must match packages/shared/schema/tables/athlete-form-reviews.ts
-- (CI builds its DB with db:push).
--
-- The number is provisional: renumber at merge if another branch lands 0194 first (file, `_down`, test
-- `migration-0194-form-review-image`, tracking row, the line in docs/MIGRATION_SYSTEM_REMEDIATION.md).
--
-- IDEMPOTENT: safe to run multiple times.

ALTER TABLE athlete_form_reviews ADD COLUMN IF NOT EXISTS has_image BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE athlete_form_reviews ALTER COLUMN video_id DROP NOT NULL;
ALTER TABLE athlete_form_reviews ALTER COLUMN video_url DROP NOT NULL;
