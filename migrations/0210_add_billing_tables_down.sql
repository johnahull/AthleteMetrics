-- Down migration 0210: drops the billing tables and the enrollment agreement settings. NEVER run it once real rows
-- exist: it deletes which athlete a subscription belongs to and the proof of what each payer agreed to, while Stripe
-- keeps charging. Forgets the manual_migrations row so db:migrate:manual re-applies 0210. Run it before the 0198 down.

DROP TABLE IF EXISTS billing_subscriptions;
DROP TABLE IF EXISTS billing_offers;
DROP TABLE IF EXISTS billing_customers;

ALTER TABLE IF EXISTS session_settings DROP COLUMN IF EXISTS enrollment_agreement_version;
ALTER TABLE IF EXISTS session_settings DROP COLUMN IF EXISTS enrollment_agreement_url;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0210_add_billing_tables';
  END IF;
END $$;
