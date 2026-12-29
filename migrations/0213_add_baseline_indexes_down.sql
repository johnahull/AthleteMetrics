-- Down migration 0213. Drops the indexes and forgets the manual_migrations row so db:migrate:manual re-applies 0213.
-- A database that had one of these from 0003 / 0007 / 0008 by hand loses it too.

DROP INDEX IF EXISTS audit_logs_user_time_idx;
DROP INDEX IF EXISTS audit_logs_action_idx;
DROP INDEX IF EXISTS audit_logs_resource_idx;
DROP INDEX IF EXISTS audit_logs_created_at_idx;
DROP INDEX IF EXISTS idx_measurements_submitted_by;
DROP INDEX IF EXISTS idx_measurements_verified_by;
DROP INDEX IF EXISTS idx_measurements_team_id;
DROP INDEX IF EXISTS idx_user_organizations_org_user;
DROP INDEX IF EXISTS idx_user_teams_user_team;
DROP INDEX IF EXISTS idx_user_teams_team_user;
DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0213_add_baseline_indexes';
  END IF;
END $$;
