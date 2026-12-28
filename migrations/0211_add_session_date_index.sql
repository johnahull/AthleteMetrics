-- Migration 0211: index for the coach week and month reads of training_sessions (AM-FEAT-038)
--
-- Those reads filter one organization by the local session_date; (organization_id, starts_at) does not serve the range.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0199.
-- IDEMPOTENT: safe to run multiple times.

CREATE INDEX IF NOT EXISTS training_sessions_org_date_idx ON training_sessions (organization_id, session_date);
