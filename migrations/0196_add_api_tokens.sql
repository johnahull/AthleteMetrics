-- Migration 0196: personal API tokens + organization MCP switch (AM-FEAT-036, PR 1)
--
-- api_tokens: bearer tokens a coach / org admin creates for an AI agent. Only the SHA-256 hash is stored (token_hash);
-- token_prefix is the 8 characters after "am_pat_" for display. CASCADE on user delete. organizations gains the MCP switch
-- (off by default) and who accepted the notice, and when (no FK on mcp_notice_accepted_by: historical reference).
-- Must match packages/shared/schema/tables/api-tokens.ts and core.ts (CI builds its DB with db:push).
--
-- The number is provisional: renumber at merge if another branch lands 0196 first (file, `_down`, tracking row, the
-- line in docs/MIGRATION_SYSTEM_REMEDIATION.md).
--
-- IDEMPOTENT: safe to run multiple times.

CREATE TABLE IF NOT EXISTS api_tokens (
  id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  token_hash VARCHAR(64) NOT NULL,
  token_prefix VARCHAR(8) NOT NULL,
  scope TEXT NOT NULL DEFAULT 'read',
  last_used_at TIMESTAMP,
  expires_at TIMESTAMP NOT NULL,
  revoked_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT api_tokens_token_hash_unique UNIQUE (token_hash)
);

CREATE INDEX IF NOT EXISTS api_tokens_user_idx ON api_tokens (user_id);

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS mcp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS mcp_notice_accepted_by VARCHAR(36);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS mcp_notice_accepted_at TIMESTAMP;
