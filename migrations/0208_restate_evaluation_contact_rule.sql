-- Migration 0208: the contact_kept rule of 0207 again (AM-FEAT-038)
--
-- 0206 has an older rule, without 0207's requests that have no injury answer. A database that got 0207 first, because its
-- branch was deployed first, gets 0206 after it and would keep the older rule. After 0206 and 0207 in order: no change.
-- Must match packages/shared/schema/tables/training-sessions.ts. IDEMPOTENT: safe to run multiple times.

ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_contact_kept;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_contact_kept CHECK (status = 'booked' OR (contact_email IS NOT NULL AND (num_nonnulls(contact_phone, sport) = 2 OR num_nonnulls(contact_phone, sport, injury_answer) = 0)));
