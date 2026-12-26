-- Down migration 0205: approved requests lose their place and wait for an answer again, and booked requests whose contact
-- fields were already cleared are deleted (the bookings stay). Run it before the 0204 down migration. Forgets the
-- manual_migrations row so db:migrate:manual re-applies 0205.

ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_contact_kept;
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_hold_until;
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_payment_valid;
UPDATE evaluation_requests SET status = 'requested' WHERE status IN ('awaiting_payment', 'awaiting_consent');
DELETE FROM evaluation_requests WHERE num_nonnulls(contact_email, contact_phone, injury_answer) < 3;
ALTER TABLE evaluation_requests ALTER COLUMN contact_email SET NOT NULL;
ALTER TABLE evaluation_requests ALTER COLUMN contact_phone SET NOT NULL;
ALTER TABLE evaluation_requests ALTER COLUMN injury_answer SET NOT NULL;
ALTER TABLE evaluation_requests DROP COLUMN IF EXISTS hold_until;
ALTER TABLE evaluation_requests DROP COLUMN IF EXISTS payment;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0205_add_evaluation_approval';
  END IF;
END $$;
