-- Down migration 0199: drop the session and program tables (every session, booking, attendance record, enrollment,
-- waiver mark, emergency contact and medical note is lost)
--
-- btree_gist stays installed: something else may use it. Forgets the manual_migrations row so db:migrate:manual
-- re-applies 0199.

DROP TABLE IF EXISTS session_email_outbox;
DROP TABLE IF EXISTS waiver_records;
DROP TABLE IF EXISTS athlete_safety_info;
DROP TABLE IF EXISTS session_athlete_settings;
DROP TABLE IF EXISTS session_history;
DROP TABLE IF EXISTS session_bookings;
DROP TABLE IF EXISTS training_sessions;
DROP TABLE IF EXISTS session_standing_spots;
DROP TABLE IF EXISTS session_series;
DROP TABLE IF EXISTS program_enrollments;
DROP TABLE IF EXISTS training_programs;
DROP TABLE IF EXISTS session_locations;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0199_add_session_tables';
  END IF;
END $$;
