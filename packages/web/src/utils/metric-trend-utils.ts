/**
 * Utility functions for calculating metric trends and statistics
 *
 * The trend is the latest test day vs the previous test day (best result of each day), using
 * the dashboard's one trend rule `compareToPrevious` with its per-test noise band:
 * better, about the same, or lower than last test.
 */

import { isLowerBetter } from '@/constants/metrics';
import type { MetricType } from '@shared/analytics-types';
import type { MeasurementFormat } from '@shared/duration-format';
import {
  compareToPrevious,
  describeChange,
  filterBestPerDate,
  formatTestDay,
  SNAPSHOT_NOTE,
  GROWTH_NOTE,
  type ComparisonStatus,
} from './athlete-dashboard-utils';

export type TrendDirection = ComparisonStatus;

export interface MetricTrendData {
  trend: TrendDirection;
  /** Latest minus previous, in the metric's units */
  change: number;
  badgeText: string;
  comparisonText: string;
  /** Reassurance for a lower result; null otherwise */
  note: string | null;
  latestDate: string;
  previousDate: string;
}

interface Measurement {
  value: string | number;
  date: string;
}

interface TrendOptions {
  units?: string;
  /** Duration display format, when the metric shows as mm:ss */
  format?: MeasurementFormat;
  /** Under 14 or unknown birth date: adds the growth-spurt sentence to a lower result */
  isYouth?: boolean;
}

const BADGE_TEXT: Record<TrendDirection, string> = {
  better: 'Better than last test',
  same: 'About the same',
  lower: 'Lower than last test',
};

/**
 * Compare the latest test day with the previous test day.
 *
 * @param measurements - Measurements in any order; several on one day collapse to that day's best
 * @param metric - The metric code (e.g., 'FLY10_TIME', 'VERTICAL_JUMP')
 * @param metricType - The metric's type from the metric list; without it the built-in list decides
 * @returns null when there are fewer than two test days
 */
export function calculateMetricTrend(
  measurements: Measurement[],
  metric: string,
  metricType?: MetricType,
  options: TrendOptions = {},
): MetricTrendData | null {
  const lowerIsBetter = isLowerBetter(metric, metricType);
  const days = filterBestPerDate(measurements, lowerIsBetter).sort((a, b) =>
    String(b.date).slice(0, 10).localeCompare(String(a.date).slice(0, 10)),
  );
  if (days.length < 2) return null;

  const [latest, previous] = days;
  const { status, change } = compareToPrevious(
    parseFloat(String(latest.value)),
    parseFloat(String(previous.value)),
    metric,
    metricType,
    options.units,
  );
  const when = `your last test (${formatTestDay(previous.date)})`;
  const comparisonText =
    status === 'same'
      ? `About the same as ${when}`
      : `${describeChange(change, options.units ?? '', lowerIsBetter, options.format)} than ${when}`;

  return {
    trend: status,
    change,
    badgeText: BADGE_TEXT[status],
    comparisonText,
    note: status === 'lower' ? (options.isYouth ? `${SNAPSHOT_NOTE} ${GROWTH_NOTE}` : SNAPSHOT_NOTE) : null,
    latestDate: String(latest.date).slice(0, 10),
    previousDate: String(previous.date).slice(0, 10),
  };
}

/**
 * Get sparkline data points from measurements
 * Returns last N measurements sorted by date (oldest to newest for charting)
 */
export function getSparklineData(
  measurements: Measurement[],
  count: number = 10
): number[] {
  const sortedMeasurements = [...measurements]
    .sort((a, b) => String(a.date).slice(0, 10).localeCompare(String(b.date).slice(0, 10)))
    .slice(-count);

  return sortedMeasurements.map((m) => parseFloat(String(m.value)));
}

/**
 * Get best value for a metric
 */
export function getBestValue(
  measurements: Measurement[],
  metric: string,
  metricType?: MetricType
): number | null {
  if (measurements.length === 0) return null;

  const lowerIsBetter = isLowerBetter(metric, metricType);

  const values = measurements.map((m) => parseFloat(String(m.value)));

  return lowerIsBetter ? Math.min(...values) : Math.max(...values);
}
