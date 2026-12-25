-- Migration 0200: void a waiver record, and who signed it (AM-FEAT-038 PR 6)
--
-- signed_by_guardian: a parent or guardian signed. False means the athlete did, which counts only for an adult.
-- A record marked by mistake is voided, never edited or deleted, so who marked and who voided it stays on record.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0199.

ALTER TABLE waiver_records ADD COLUMN IF NOT EXISTS signed_by_guardian BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE waiver_records ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
ALTER TABLE waiver_records ADD COLUMN IF NOT EXISTS voided_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL;
