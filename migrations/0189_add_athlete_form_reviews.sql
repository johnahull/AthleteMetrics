-- Migration 0189: athlete_form_reviews + form review notification preferences (AM-FEAT-028, sprint form reviews)
--
-- One row per YouTube video per athlete, posted by a coach. Visible to the athlete and to writers (coach / org_admin /
-- site admin) of the row's organization. Must match packages/shared/schema/tables/athlete-form-reviews.ts exactly
-- (CI builds its DB with db:push), including the ON DELETE behavior:
--   athlete_id       -> users.id          ON DELETE CASCADE (deleteAthlete / hardDeleteUser hard-delete the user)
--   organization_id  -> organizations.id  ON DELETE CASCADE (deleteOrganization hard-deletes the organization)
--   author_id        -> users.id          ON DELETE SET NULL (the review outlives its author)
--   event_id         -> events.id         ON DELETE SET NULL
-- reviewed_on has no default: the client sends the coach's local date. video_id is derived on the server from the URL.
-- Notification type 'form_review' is stored as text in notification_history.type (no enum change; see 0098).
--
-- The number is provisional: renumber at merge if another branch lands 0189 first (file, `_down`, test
-- `migration-0189-athlete-form-reviews`, tracking row, the line in docs/MIGRATION_SYSTEM_REMEDIATION.md).
--
-- IDEMPOTENT: safe to run multiple times.

CREATE TABLE IF NOT EXISTS athlete_form_reviews (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  author_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  event_id VARCHAR(36) REFERENCES events(id) ON DELETE SET NULL,
  video_id TEXT NOT NULL,
  video_url TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  title TEXT NOT NULL,
  sprint_phase TEXT,
  cue TEXT,
  drill TEXT,
  summary TEXT,
  media_release_confirmed BOOLEAN NOT NULL,
  reviewed_on DATE NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS athlete_form_reviews_org_athlete_video_uniq
  ON athlete_form_reviews (organization_id, athlete_id, video_id);

CREATE INDEX IF NOT EXISTS athlete_form_reviews_athlete_org_reviewed_idx
  ON athlete_form_reviews (athlete_id, organization_id, reviewed_on);

ALTER TABLE notification_preferences
ADD COLUMN IF NOT EXISTS push_form_reviews boolean DEFAULT true NOT NULL;

ALTER TABLE notification_preferences
ADD COLUMN IF NOT EXISTS email_form_reviews boolean DEFAULT true NOT NULL;
