-- Migration 0206: a coach invites a family to an evaluation slot (AM-FEAT-038, Q10)
--
-- 1. Status 'invited': the family has not accepted yet, so nothing is confirmed. 2. invited_by: the coach. 3. The phone,
-- sport and injury answer are all NULL for an invitation, because the coach does not enter them.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0205.
-- IDEMPOTENT: safe to run multiple times.

ALTER TABLE evaluation_requests ADD COLUMN IF NOT EXISTS invited_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE evaluation_requests ALTER COLUMN sport DROP NOT NULL;

ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_status_valid;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_status_valid CHECK (status IN ('unconfirmed', 'invited', 'requested', 'awaiting_payment', 'awaiting_consent', 'booked', 'declined', 'expired'));
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_confirmed_at;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_confirmed_at CHECK ((status IN ('unconfirmed', 'invited')) = (confirmed_at IS NULL));
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_contact_kept;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_contact_kept CHECK (status = 'booked' OR (contact_email IS NOT NULL AND num_nonnulls(contact_phone, sport, injury_answer) IN (0, 3)));
