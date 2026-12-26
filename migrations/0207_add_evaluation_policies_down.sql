-- Down migration 0207: drops the two settings and the refund notes that nobody dismissed. A request without an injury
-- answer gets 'not_sure', so the coach calls first. Run it before the 0206 and 0205 down migrations. Forgets the
-- manual_migrations row so db:migrate:manual re-applies 0207.

DROP TABLE IF EXISTS evaluation_refund_checks;
UPDATE evaluation_requests SET injury_answer = 'not_sure' WHERE injury_answer IS NULL AND status <> 'booked' AND contact_phone IS NOT NULL;
ALTER TABLE evaluation_requests DROP CONSTRAINT IF EXISTS evaluation_requests_contact_kept;
ALTER TABLE evaluation_requests ADD CONSTRAINT evaluation_requests_contact_kept CHECK (status = 'booked' OR (contact_email IS NOT NULL AND num_nonnulls(contact_phone, sport, injury_answer) IN (0, 3)));

ALTER TABLE session_settings DROP CONSTRAINT IF EXISTS session_settings_evaluation_hold_hours_valid;
ALTER TABLE session_settings DROP COLUMN IF EXISTS evaluation_hold_hours;
ALTER TABLE session_settings DROP COLUMN IF EXISTS evaluation_asks_injury;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0207_add_evaluation_policies';
  END IF;
END $$;
