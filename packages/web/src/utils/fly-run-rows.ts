import type { Measurement } from '@shared/schema';
import type { FlyRunMeasurement } from '@shared/report-sprint-runs-types';
import { FLY10_RUN_IN_YD } from '@shared/fly-run-in';

/** The measurement fields a live page's fly drill row needs; a full Measurement row is assignable */
export type FlyRunSourceRow = Pick<
  Measurement,
  'metric' | 'value' | 'date' | 'isVerified' | 'organizationId' | 'importBatchId' | 'importSource' | 'notes' | 'calculationMetadata'
>;

const isFlyMetric = (metric: string) => metric === 'FLY10M_TIME' || FLY10_RUN_IN_YD[metric] !== undefined;

/**
 * A live page's verified fly drill rows as report rows, with the same rules as the server's toReportFlyRunRow
 * (report-sprint-runs.ts). Flies derived from dash gates are dropped: they are not runs.
 */
export function toFlyRunRows(measurements: FlyRunSourceRow[]): FlyRunMeasurement[] {
  return measurements
    .filter(m => isFlyMetric(m.metric) && m.isVerified && !m.calculationMetadata?.derivedFrom)
    .map(m => ({
      metric: m.metric,
      value: m.value,
      date: m.date,
      isVerified: m.isVerified,
      organizationId: m.organizationId,
      importBatchId: m.importBatchId,
      runId: m.calculationMetadata?.runId ?? null,
      source: m.importSource ? 'device' : m.notes?.startsWith('OCR Import') ? 'photo' : 'manual',
    }));
}
