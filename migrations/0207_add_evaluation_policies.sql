-- Migration 0207: evaluation settings of an organization, and what is kept for a refund (AM-FEAT-038)
--
-- 1. session_settings.evaluation_hold_hours: how long an approved request keeps its place while the family pays.
-- 2. session_settings.evaluation_asks_injury: off, the form does not ask, so injury_answer can be NULL for any request.
-- 3. evaluation_refund_checks: the payment of a request that was deleted with its account, without parental consent.
-- Must match packages/shared/schema/tables/training-sessions.ts and session-settings.ts (CI builds its DB with db:push).
-- Needs 0205. The contact_kept rule also fits the invitations of 0206. IDEMPOTENT: safe to run multiple times.

ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS evaluation_hold_hours INTEGER NOT NULL DEFAULT 72;
ALTER TABLE session_settings ADD COLUMN IF NOT EXISTS evaluation_asks_injury BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE session_settings DROP CONSTRAINT IF EXISTS session_settings_evaluation_hold_hours_valid;
ALTER TABLE session_settings ADD CONSTRAINT session_settings_evaluation_hold_hours_valid CHECK (evaluation_hold_hours BETWEEN 24 AND 168);

ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_contact_kept;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_contact_kept CHECK (status = 'booked' OR (contact_email IS NOT NULL AND (num_nonnulls(contact_phone, sport) = 2 OR num_nonnulls(contact_phone, sport, injury_answer) = 0)));

CREATE TABLE IF NOT EXISTS evaluation_refund_checks (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(36) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_email TEXT NOT NULL,
  payment TEXT NOT NULL,
  marked_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT evaluation_refund_checks_payment_valid CHECK (payment IN ('paid', 'waived'))
);
CREATE INDEX IF NOT EXISTS evaluation_refund_checks_org_idx ON evaluation_refund_checks (organization_id);
