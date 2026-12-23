-- Migration 0203: a session location can have a map link; with one, the address is optional (AM-FEAT-038)
--
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0199.
-- IDEMPOTENT: safe to run multiple times.

ALTER TABLE session_locations ADD COLUMN IF NOT EXISTS map_url TEXT;
ALTER TABLE session_locations ALTER COLUMN address DROP NOT NULL;
ALTER TABLE session_locations DROP CONSTRAINT IF EXISTS session_locations_address_or_map;
ALTER TABLE session_locations ADD CONSTRAINT session_locations_address_or_map CHECK (address IS NOT NULL OR map_url IS NOT NULL);
