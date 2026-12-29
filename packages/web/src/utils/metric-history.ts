/**
 * Pure rules of the metric history panel (the drill-down behind a metric card's graph).
 * The daily value and PR come from filterBestPerDate, the same rule the card uses, so the two cannot disagree.
 */
import { format } from 'date-fns';
import { groupMetricCodes } from '@shared/metric-order';
import type { MeasurementFormat } from '@shared/duration-format';
import type { MetricType } from '@shared/analytics-types';
import { compareToPrevious, describeChange, filterBestPerDate, noiseBand } from './athlete-dashboard-utils';
import { toCalendarDate } from './date-utils';
import { isLowerBetter } from '@/constants/metrics';

/** A measurement as the panel reads it. A full Measurement row from the API is assignable. */
export interface HistoryRow {
  id?: string;
  metric?: string;
  value: string | number;
  date: string;
  units?: string | null;
  notes?: string | null;
  flyInDistance?: string | number | null;
  eventNameSnapshot?: string | null;
  organizationName?: string | null;
  createdAt?: string | Date | null;
  isCalculated?: boolean | null;
  auxiliaryValue?: string | number | null;
  calculationMetadata?: {
    sourceValues?: Record<string, number>;
    derivedFrom?: string;
    runAt?: string;
    runIndex?: number;
    formula?: string;
  } | null;
}

export const dayKey = (date: string) => String(date).slice(0, 10);

export const fullDay = (date: string) => {
  const day = toCalendarDate(dayKey(date));
  return day ? format(day, 'MMM d, yyyy') : dayKey(date);
};

/** Device imports write their file name into notes: not something the athlete or coach typed. */
export function athleteNote(notes: string | null | undefined): string | null {
  return !notes || /^(Imported from |Split from |OCR Import)/.test(notes) ? null : notes;
}

/** Order of the attempts on one day: device time, run index, save time, id. */
export function sortAttempts<T extends HistoryRow>(rows: T[]): T[] {
  const key = (r: T) => [
    r.calculationMetadata?.runAt ?? '',
    String(r.calculationMetadata?.runIndex ?? 0).padStart(4, '0'),
    r.createdAt ? new Date(r.createdAt).toISOString() : '',
    r.id ?? '',
  ].join('|');
  return [...rows].sort((a, b) => key(a).localeCompare(key(b)));
}

/** A value worked out from other results, not an attempt. A paired input (load x reps) was performed, so it counts. */
export function isCalculatedRow(row: HistoryRow): boolean {
  if (row.calculationMetadata?.derivedFrom) return true;
  return !!row.isCalculated && typeof row.calculationMetadata?.sourceValues?.load !== 'number';
}

/** Never listed beside a performance: body measures, balance, movement score, derived COD deficit. */
const HIDDEN_GROUPS = new Set(['body_composition', 'movement']);

/**
 * The best value of every other metric tested on `day`, in the report order (left next to right).
 * Tracking metrics are left out: they have no better or worse.
 */
export function otherMetricsThatDay<T extends HistoryRow>(
  rows: T[],
  metric: string,
  day: string,
  types: Partial<Record<string, MetricType>>,
  categories: Record<string, string | null | undefined>,
): T[] {
  const byCode = new Map<string, T[]>();
  for (const r of rows) {
    if (!r.metric || r.metric === metric || dayKey(r.date) !== day) continue;
    if (types[r.metric] === 'tracking' || r.metric.includes('COD_DEFICIT')) continue;
    byCode.set(r.metric, [...(byCode.get(r.metric) ?? []), r]);
  }
  return groupMetricCodes(Array.from(byCode.keys()), categories)
    .filter((g) => !HIDDEN_GROUPS.has(g.group))
    .flatMap((g) => g.codes)
    .map((code) => filterBestPerDate(byCode.get(code)!, isLowerBetter(code, types[code]))[0]);
}

/** Vertical range of the chart: at least five noise bands tall, so ordinary variation does not look dramatic. */
export function chartRange(values: number[], metric: string, units: string): { min: number; max: number } {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const mid = (low + high) / 2;
  const half = Math.max(((high - low) / 2) * 1.2, 2.5 * noiseBand(metric, mid, units));
  return { min: mid - half, max: mid + half };
}

/** One plain line comparing a test day with the one before it. */
export function changeLine({ value, previous, previousDate, metric, metricType, units, durationFormat }: {
  value: number;
  previous: number;
  previousDate: string;
  metric: string;
  metricType?: MetricType;
  units: string;
  durationFormat?: MeasurementFormat;
}): { text: string; lower: boolean } {
  const { status, change } = compareToPrevious(value, previous, metric, metricType, units);
  const than = fullDay(previousDate);
  if (status === 'same') return { text: `About the same as ${than}`, lower: false };
  const words = describeChange(change, units, isLowerBetter(metric, metricType), durationFormat);
  return { text: `${words} than ${than}`, lower: status === 'lower' };
}
