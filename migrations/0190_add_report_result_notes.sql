-- Migration 0190: reports.result_notes
--
-- AM-FEAT-033 PR 2: coach overrides of the automatic result notes on an individual report.
-- jsonb Record<metricCode, { text, status, hidden?, editedBy, editedAt }>, validated by resultNotesSchema in
-- packages/shared/result-notes.ts and written only by PATCH /api/reports/:id/result-notes. Nullable, no backfill.
-- Written by hand: only 0000 has a drizzle snapshot, so `db:generate` would diff against a stale baseline.

ALTER TABLE reports
  ADD COLUMN IF NOT EXISTS result_notes jsonb;
