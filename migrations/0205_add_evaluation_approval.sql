-- Migration 0205: the coach answers evaluation requests (AM-FEAT-038)
--
-- 1. hold_until: an approved request keeps its place until then. 2. payment: how the coach marked it. 3. The contact
-- fields and the injury answer can be cleared once a request is booked (30 days after the session).
-- 4. The contact_kept rule is the one of 0207, so this file can run again after 0206 and 0207.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0204.
-- IDEMPOTENT: safe to run multiple times.

ALTER TABLE evaluation_requests ADD COLUMN IF NOT EXISTS hold_until TIMESTAMPTZ;
ALTER TABLE evaluation_requests ADD COLUMN IF NOT EXISTS payment TEXT;
ALTER TABLE evaluation_requests ALTER COLUMN contact_email DROP NOT NULL;
ALTER TABLE evaluation_requests ALTER COLUMN contact_phone DROP NOT NULL;
ALTER TABLE evaluation_requests ALTER COLUMN injury_answer DROP NOT NULL;

ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_payment_valid;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_payment_valid CHECK (payment IN ('paid', 'waived'));
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_hold_until;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_hold_until CHECK ((status IN ('awaiting_payment', 'awaiting_consent')) = (hold_until IS NOT NULL));
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_contact_kept;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_contact_kept CHECK (status = 'booked' OR (contact_email IS NOT NULL AND (num_nonnulls(contact_phone, sport) = 2 OR num_nonnulls(contact_phone, sport, injury_answer) = 0)));
