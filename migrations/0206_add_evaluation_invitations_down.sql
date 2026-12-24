-- Down migration 0206: deletes the invitations that are not booked (accepted ones that wait for a payment or consent
-- lose their place, unless the family had sent a request of their own); booked ones stay, with the sport 'Other'. Run
-- it before the 0205 down migration. Forgets the manual_migrations row so db:migrate:manual re-applies 0206.

DELETE FROM evaluation_requests WHERE sport IS NULL AND status <> 'booked';
UPDATE evaluation_requests SET sport = 'Other' WHERE sport IS NULL;
ALTER TABLE evaluation_requests ALTER COLUMN sport SET NOT NULL;

ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_status_valid;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_status_valid CHECK (status IN ('unconfirmed', 'requested', 'awaiting_payment', 'awaiting_consent', 'booked', 'declined', 'expired'));
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_confirmed_at;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_confirmed_at CHECK ((status = 'unconfirmed') = (confirmed_at IS NULL));
ALTER TABLE evaluation_requests DROP COLUMN IF EXISTS invited_by;
ALTER TABLE evaluation_requests DROP COLUMN IF EXISTS invitation;
ALTER TABLE evaluation_requests DROP COLUMN IF EXISTS known_matches;
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_contact_kept;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_contact_kept CHECK (status = 'booked' OR num_nonnulls(contact_email, contact_phone, injury_answer) = 3);

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0206_add_evaluation_invitations';
  END IF;
END $$;
