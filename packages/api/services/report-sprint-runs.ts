// packages/api/services/report-sprint-runs.ts
import type { Measurement } from '@shared/schema';
import { DIRECT_IMPORT_SPLIT_FORMULA } from '@shared/device-import-formulas';
import { classifyFlyRunSource, type FlyRunMeasurement, type SprintRunMeasurement } from '@shared/report-sprint-runs-types';

/**
 * Most dash rows one report carries. The payload is frozen into public snapshots, so it is bounded here, not only
 * by the card's 48-newest-runs-per-unit display limit. Rows are taken newest first; a run has a handful of gate
 * rows, so this covers both units' displayed runs with room to spare.
 */
export const REPORT_SPRINT_RUN_ROW_CAP = 2000;

// The marker the oldest device imports left in notes (see groupSprintRuns); the rest of the note holds the file name
const SPLIT_NOTE = /^Split from DASH_\d+(?:YD|M)\b/;

/**
 * Slim a stored dash row to what the sprint runs display needs. The result is frozen verbatim into public report
 * snapshots, so import file names, the coach's user id and free-text notes are dropped here.
 */
export function toReportSprintRunRow(
  row: Pick<Measurement, 'metric' | 'value' | 'date' | 'isVerified' | 'organizationId' | 'importBatchId' | 'notes' | 'calculationMetadata'>,
): SprintRunMeasurement {
  const meta = row.calculationMetadata;
  return {
    metric: row.metric,
    value: row.value,
    date: row.date,
    isVerified: row.isVerified,
    organizationId: row.organizationId,
    importBatchId: row.importBatchId,
    notes: row.notes ? (SPLIT_NOTE.exec(row.notes)?.[0] ?? null) : null,
    calculationMetadata: meta
      ? { formula: meta.formula, parentMetric: meta.parentMetric, runId: meta.runId }
      : null,
  };
}

/**
 * Most fly rows one report carries; separate from the dash cap so neither crowds out the other. A fly rep is one
 * row (three for a Flying 20: drill and two split legs), so this is far more than the flying runs display shows.
 * The cap can cut inside a Flying 20 run, so readers must tolerate a drill with a leg missing (or legs alone).
 */
export const REPORT_FLY_RUN_ROW_CAP = 1000;

/**
 * Slim a stored fly row to what the flying runs display needs; frozen verbatim into public report snapshots.
 * The source comes from the import columns and the photo import's note prefix; the note itself is dropped.
 */
export function toReportFlyRunRow(
  row: Pick<Measurement, 'metric' | 'value' | 'date' | 'isVerified' | 'organizationId' | 'importBatchId' | 'importSource' | 'notes' | 'calculationMetadata'>,
): FlyRunMeasurement {
  return {
    metric: row.metric,
    value: row.value,
    date: row.date,
    isVerified: row.isVerified,
    organizationId: row.organizationId,
    importBatchId: row.importBatchId,
    runId: row.calculationMetadata?.runId ?? null,
    isSplit: row.calculationMetadata?.formula === DIRECT_IMPORT_SPLIT_FORMULA,
    // Readers use source to keep non-device flies out of device sessions
    source: classifyFlyRunSource(row),
  };
}
