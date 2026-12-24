-- Down migration 0208: the rule stays, because it is the one of 0207. Only forgets the manual_migrations row so
-- db:migrate:manual re-applies 0208.

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0208_restate_evaluation_contact_rule';
  END IF;
END $$;
