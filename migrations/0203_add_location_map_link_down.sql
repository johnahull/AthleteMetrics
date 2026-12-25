-- Down migration 0203. A location without an address gets its map link as the address, so the place is not lost; the
-- link of a location that has both is lost. Forgets the manual_migrations row so db:migrate:manual re-applies 0203.

UPDATE session_locations SET address = map_url WHERE address IS NULL;
ALTER TABLE session_locations ALTER COLUMN address SET NOT NULL;
ALTER TABLE session_locations DROP CONSTRAINT IF EXISTS session_locations_address_or_map;
ALTER TABLE session_locations DROP COLUMN IF EXISTS map_url;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0203_add_location_map_link';
  END IF;
END $$;
