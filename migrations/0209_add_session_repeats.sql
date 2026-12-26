-- Migration 0209: the dates of a repeating session are linked (AM-FEAT-038)
--
-- repeat_id: the same on every date of one repeat; there is no parent row. repeat_slot: which weekly time of the
-- repeat (0-13), so a date that was moved still belongs to it. Sessions made as weekly copies before this stay unlinked.
-- Must match packages/shared/schema/tables/training-sessions.ts (CI builds its DB with db:push). Needs 0199.
-- IDEMPOTENT: safe to run multiple times.

ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS repeat_id VARCHAR(36);
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS repeat_slot INTEGER;

ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_repeat_pair;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_repeat_pair CHECK ((repeat_id IS NULL) = (repeat_slot IS NULL));
ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_repeat_slot_valid;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_repeat_slot_valid CHECK (repeat_slot BETWEEN 0 AND 13);
ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_repeat_no_program;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_repeat_no_program CHECK (repeat_id IS NULL OR program_id IS NULL);

CREATE INDEX IF NOT EXISTS training_sessions_repeat_idx ON training_sessions (repeat_id);
