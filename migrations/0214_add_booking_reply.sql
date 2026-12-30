-- Migration 0214: the family's answer, Yes or No, for each booked session (AM-FEAT-038)
--
-- reply_starts_at: the start time the answer was given for. When the session moves, the answer does not count any more.
-- Existing bookings have no answer. The three columns are set together.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0199.
-- IDEMPOTENT: safe to run multiple times.

ALTER TABLE session_bookings ADD COLUMN IF NOT EXISTS reply TEXT;
ALTER TABLE session_bookings ADD COLUMN IF NOT EXISTS reply_starts_at TIMESTAMPTZ;
ALTER TABLE session_bookings ADD COLUMN IF NOT EXISTS replied_at TIMESTAMPTZ;

ALTER TABLE session_bookings DROP CONSTRAINT IF EXISTS session_bookings_reply_valid;
ALTER TABLE session_bookings ADD CONSTRAINT session_bookings_reply_valid CHECK (reply IN ('yes', 'no'));
ALTER TABLE session_bookings DROP CONSTRAINT IF EXISTS session_bookings_reply_complete;
ALTER TABLE session_bookings ADD CONSTRAINT session_bookings_reply_complete CHECK (num_nonnulls(reply, reply_starts_at, replied_at) IN (0, 3));
