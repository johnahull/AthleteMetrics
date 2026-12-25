-- Migration 0204: evaluation requests from families without an account (AM-FEAT-038)
--
-- 1. training_sessions.booking_mode can be 'request'. 2. evaluation_requests, one row per request. 3. What a family is
-- shown after a request and after its approval, in session_settings.
-- Must match packages/shared/schema/tables/training-sessions.ts and session-settings.ts (CI builds its DB with db:push).
-- Needs 0198 and 0199. IDEMPOTENT: safe to run multiple times.

ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_booking_mode_valid;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_booking_mode_valid CHECK (booking_mode IN ('open', 'coach_assigned', 'request'));

ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS message_after_request TEXT;
ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS after_request_url TEXT;
ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS message_after_approval TEXT;
ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS payment_url TEXT;

CREATE TABLE IF NOT EXISTS evaluation_requests (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  session_id VARCHAR(36) NOT NULL,
  athlete_id VARCHAR(36) REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'unconfirmed',
  parent_first_name TEXT,
  parent_last_name TEXT,
  contact_email TEXT NOT NULL,
  contact_phone VARCHAR(30) NOT NULL,
  athlete_first_name TEXT NOT NULL,
  athlete_last_name TEXT NOT NULL,
  birth_date DATE NOT NULL,
  sport TEXT NOT NULL,
  injury_answer TEXT NOT NULL,
  confirm_token_hash VARCHAR(64) NOT NULL,
  confirmed_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT evaluation_requests_session_org_fk FOREIGN KEY (session_id, organization_id) REFERENCES training_sessions(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT evaluation_requests_confirm_token_hash_unique UNIQUE (confirm_token_hash),
  CONSTRAINT evaluation_requests_status_valid CHECK (status IN ('unconfirmed', 'requested', 'awaiting_payment', 'awaiting_consent', 'booked', 'declined', 'expired')),
  CONSTRAINT evaluation_requests_injury_valid CHECK (injury_answer IN ('yes', 'no', 'not_sure')),
  CONSTRAINT evaluation_requests_parent_name CHECK ((parent_first_name IS NULL) = (parent_last_name IS NULL)),
  CONSTRAINT evaluation_requests_confirmed_at CHECK ((status = 'unconfirmed') = (confirmed_at IS NULL)),
  CONSTRAINT evaluation_requests_closed_at CHECK ((status IN ('declined', 'expired')) = (closed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS evaluation_requests_session_idx ON evaluation_requests (session_id);
CREATE INDEX IF NOT EXISTS evaluation_requests_athlete_idx ON evaluation_requests (athlete_id);
CREATE INDEX IF NOT EXISTS evaluation_requests_org_email_idx ON evaluation_requests (organization_id, contact_email);
