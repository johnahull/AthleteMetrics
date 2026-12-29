-- Migration 0213: indexes that migrations 0000-0013 declare and no runner applies
--
-- A database built with db:push plus the manual migrations (0014+) has no index serving these lookups. Names match
-- 0003, 0007 and 0008, so a database that already has one keeps it. Indexes another index already serves are left out,
-- as are the 0002 / 0003 CHECK constraints (see docs/MIGRATION_SYSTEM_REMEDIATION.md).
-- IDEMPOTENT: safe to run multiple times.

-- Each CREATE INDEX holds a SHARE lock until COMMIT: tables in the app's lock order, and fail rather than queue.
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_measurements_submitted_by ON measurements (submitted_by);
CREATE INDEX IF NOT EXISTS idx_measurements_verified_by ON measurements (verified_by) WHERE verified_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_measurements_team_id ON measurements (team_id) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_user_teams_user_team ON user_teams (user_id, team_id);
CREATE INDEX IF NOT EXISTS idx_user_teams_team_user ON user_teams (team_id, user_id);
CREATE INDEX IF NOT EXISTS idx_user_organizations_org_user ON user_organizations (organization_id, user_id);
CREATE INDEX IF NOT EXISTS audit_logs_user_time_idx ON audit_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON audit_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_resource_idx ON audit_logs (resource_type, resource_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_created_at_idx ON audit_logs (created_at DESC);
