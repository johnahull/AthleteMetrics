-- Down migration 0204: deletes every evaluation request and the messages and links in the settings. Sessions booked by
-- request become coach-assigned, so nobody can book them. Run it before the 0199 down migration. Forgets the
-- manual_migrations row so db:migrate:manual re-applies 0204.

DROP TABLE IF EXISTS evaluation_requests;

UPDATE training_sessions SET booking_mode = 'coach_assigned' WHERE booking_mode = 'request';
ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_booking_mode_valid;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_booking_mode_valid CHECK (booking_mode IN ('open', 'coach_assigned'));

ALTER TABLE session_settings DROP COLUMN IF EXISTS message_after_request;
ALTER TABLE session_settings DROP COLUMN IF EXISTS after_request_url;
ALTER TABLE session_settings DROP COLUMN IF EXISTS message_after_approval;
ALTER TABLE session_settings DROP COLUMN IF EXISTS payment_url;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0204_add_evaluation_requests';
  END IF;
END $$;
