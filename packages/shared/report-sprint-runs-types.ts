// packages/shared/report-sprint-runs-types.ts

/**
 * One device-imported dash row as the sprint runs display needs it. Reports freeze this payload verbatim into
 * public snapshots, so it carries only what grouping needs: no import file names, coach ids or free-text notes.
 * A full `Measurement` row is assignable to it, so the athlete dashboard uses the same type.
 */
export interface SprintRunMeasurement {
  metric: string;
  value: string;
  date: string;
  isVerified: boolean;
  organizationId: string | null;
  importBatchId: string | null;
  /** Only the "Split from DASH_xx" marker survives in reports; any other note is dropped */
  notes: string | null;
  calculationMetadata: { formula?: string; parentMetric?: string; runId?: string } | null;
}

/**
 * One standalone fly drill row (FLY10_TIME* / FLY10M_TIME) as the flying runs display needs it. Frozen verbatim
 * into public snapshots like SprintRunMeasurement, so it carries no notes, file names or coach ids. Reports only
 * carry verified rows that are not derived from dash gates (filtered on the server before slimming).
 */
export interface FlyRunMeasurement {
  metric: string;
  value: string;
  date: string;
  isVerified: boolean;
  organizationId: string | null;
  importBatchId: string | null;
  /** Device import run id; both legs of one 20 yd zone share it. Null for photo and manual flies */
  runId: string | null;
  /** How the fly was recorded: a device import (gates), a photo (OCR) import or manual entry */
  source: 'device' | 'photo' | 'manual';
}
