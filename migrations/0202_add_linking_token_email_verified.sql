-- Migration 0202: what the provider said about the address of an account being linked (AM-FEAT-038 PR 8)
--
-- Confirming a link used to mark the address verified whatever Google said. Links waiting for confirmation (1 hour)
-- count as not verified. Must match packages/shared/schema/tables/auth.ts (CI builds its DB with db:push).

ALTER TABLE account_linking_tokens ADD COLUMN IF NOT EXISTS provider_email_verified BOOLEAN NOT NULL DEFAULT FALSE;
