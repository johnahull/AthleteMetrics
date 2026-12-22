-- Down migration 0198: drop session_settings
--
-- Every organization's session settings are lost, waiver versions included. Forgets the manual_migrations row so
-- db:migrate:manual re-applies 0198.

DROP TABLE IF EXISTS session_settings;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0198_add_session_settings';
  END IF;
END $$;
