import type { Measurement } from '@shared/schema';
import { classifyFlyRunSource, type FlyRunMeasurement } from '@shared/report-sprint-runs-types';
import { FLY10_RUN_IN_YD } from '@shared/fly-run-in';
import { DIRECT_IMPORT_SPLIT_FORMULA } from '@shared/device-import-formulas';

/** The measurement fields a live page's fly row needs; a full Measurement row is assignable */
export type FlyRunSourceRow = Pick<
  Measurement,
  'metric' | 'value' | 'date' | 'isVerified' | 'organizationId' | 'importBatchId' | 'importSource' | 'notes' | 'calculationMetadata'
>;

const isFlyMetric = (metric: string) =>
  metric === 'FLY10M_TIME' || metric === 'FLY20_TIME' || FLY10_RUN_IN_YD[metric] !== undefined;

/**
 * A live page's verified fly rows as report rows, with the same rules as the server's toReportFlyRunRow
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
      isSplit: m.calculationMetadata?.formula === DIRECT_IMPORT_SPLIT_FORMULA,
      source: classifyFlyRunSource(m),
    }));
}
