-- Migration 0201: cancel links in session emails (AM-FEAT-038 PR 8, requirement F3)
--
-- One row per link sent. Only the SHA-256 hash of the token is stored. The rows go with their booking or email.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0199.

CREATE TABLE IF NOT EXISTS session_cancel_tokens (
  token_hash VARCHAR(64) PRIMARY KEY,
  booking_id VARCHAR(36) NOT NULL REFERENCES session_bookings(id) ON DELETE CASCADE,
  email_id VARCHAR(36) NOT NULL REFERENCES session_email_outbox(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS session_cancel_tokens_booking_idx ON session_cancel_tokens (booking_id);
CREATE INDEX IF NOT EXISTS session_cancel_tokens_email_idx ON session_cancel_tokens (email_id);
