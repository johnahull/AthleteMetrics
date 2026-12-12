-- Down migration 0196: drop api_tokens and the organization MCP switch columns
--
-- Every API token is lost (agents using them get 401). Forgets the manual_migrations row so db:migrate:manual
-- re-applies 0196.

DROP TABLE IF EXISTS api_tokens;
ALTER TABLE organizations DROP COLUMN IF EXISTS mcp_notice_accepted_at;
ALTER TABLE organizations DROP COLUMN IF EXISTS mcp_notice_accepted_by;
ALTER TABLE organizations DROP COLUMN IF EXISTS mcp_enabled;

DO $$
BEGIN
  IF to_regclass('manual_migrations') IS NOT NULL THEN
    DELETE FROM manual_migrations WHERE migration_name = '0196_add_api_tokens';
  END IF;
END $$;
