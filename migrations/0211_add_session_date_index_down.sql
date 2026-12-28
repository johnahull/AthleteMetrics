-- Down migration 0211. Drops the index only. Forgets the manual_migrations row so db:migrate:manual re-applies 0211.

DROP INDEX IF EXISTS training_sessions_org_date_idx;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0211_add_session_date_index';
  END IF;
END $$;
