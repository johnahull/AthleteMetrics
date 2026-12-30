-- Down migration 0214. Every booking stays; the answers of the families are lost. Forgets the manual_migrations row so
-- db:migrate:manual re-applies 0214. Run it before the 0199 down.

ALTER TABLE IF EXISTS session_bookings DROP CONSTRAINT IF EXISTS session_bookings_reply_complete;
ALTER TABLE IF EXISTS session_bookings DROP CONSTRAINT IF EXISTS session_bookings_reply_valid;
ALTER TABLE IF EXISTS session_bookings DROP COLUMN IF EXISTS replied_at;
ALTER TABLE IF EXISTS session_bookings DROP COLUMN IF EXISTS reply_starts_at;
ALTER TABLE IF EXISTS session_bookings DROP COLUMN IF EXISTS reply;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0214_add_booking_reply';
  END IF;
END $$;
