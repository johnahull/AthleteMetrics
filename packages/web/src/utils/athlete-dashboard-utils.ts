/**
 * Utility functions for athlete dashboard data preparation
 */

import { format } from 'date-fns';
import { formatValueWithUnit } from '@/lib/metrics';
import { isLowerBetterType, type MetricType } from '@shared/analytics-types';
import { formatMeasurement, type MeasurementFormat } from '@shared/duration-format';
import { toCalendarDate } from '@/utils/date-utils';

interface Measurement {
  id: string;
  metric: string;
  value: string | number;
  units: string;
  date: string;
  age: number;
  notes?: string | null;
}

/**
 * Calculate how many measurements were made in the current month
 */
export function calculateMonthlyMeasurementCount(measurements: Measurement[]): number {
  const month = todayYmd().slice(0, 7);
  return measurements.filter((m) => dayOf(m.date).slice(0, 7) === month).length;
}

/**
 * Get the most recent measurement day ('YYYY-MM-DD'); render it with toCalendarDate()
 */
export function getLastMeasurementDate(measurements: Measurement[]): string | null {
  if (measurements.length === 0) return null;
  return measurements.map((m) => dayOf(m.date)).reduce((a, b) => (a > b ? a : b));
}

/**
 * Calculate personal records for all metrics.
 *
 * Pass `metricLabels` (from `useMetricLabels().labels`) to surface custom org
 * metrics and per-org label overrides. Falls back to a built-in name map for
 * unmigrated callers, then to the raw code.
 *
 * Pass `metricFormats` (from `useMetricLabels().formats`) so duration metrics get an
 * mm:ss `displayValue` and improvement text.
 *
 * Pass `metricTypes` (from `useMetricLabels().types`) so metrics outside the built-in
 * lower-is-better list (new site metrics, custom org metrics) take the right direction.
 */
export function calculatePersonalRecords(
  measurements: Measurement[],
  metricLabels?: Record<string, string>,
  metricFormats?: Record<string, MeasurementFormat>,
  metricTypes?: Record<string, MetricType>,
) {
  const metricGroups: Record<string, Measurement[]> = {};

  // Group measurements by metric
  measurements.forEach((m) => {
    if (!metricGroups[m.metric]) {
      metricGroups[m.metric] = [];
    }
    metricGroups[m.metric].push(m);
  });

  const personalRecords: any[] = [];

  // Calculate PR for each metric
  Object.entries(metricGroups).forEach(([metric, metricMeasurements]) => {
    if (metricMeasurements.length === 0) return;

    // Sort by value (ascending for time-based metrics, descending for others)
    const isLowerBetter = isLowerBetterType(metric, metricTypes?.[metric]);

    const sortedMeasurements = [...metricMeasurements].sort((a, b) => {
      const aValue = parseFloat(String(a.value));
      const bValue = parseFloat(String(b.value));
      return isLowerBetter ? aValue - bValue : bValue - aValue;
    });

    const bestMeasurement = sortedMeasurements[0];
    const bestValue = parseFloat(String(bestMeasurement.value));

    // A recent PR: set in the last 7 calendar days and beating the earlier days' best by more than
    // the noise band (a first-ever test has nothing to beat) (same rule as the last-session and 4-week PRs)
    const bestDay = dayOf(bestMeasurement.date);
    const earlierValues = metricMeasurements
      .filter((m) => dayOf(m.date) < bestDay)
      .map((m) => parseFloat(String(m.value)));
    const isRecent =
      bestDay >= addDaysYmd(todayYmd(), -7) &&
      prGain(bestValue, earlierValues, metric, metricTypes?.[metric], bestMeasurement.units) !== null;

    // Calculate improvement if there are multiple measurements
    let improvement: number | null = null;
    let improvementText: string | null = null;

    if (sortedMeasurements.length > 1) {
      const secondBest = sortedMeasurements[1];
      const secondBestValue = parseFloat(String(secondBest.value));
      improvement = Math.abs(bestValue - secondBestValue);

      const durationFormat = metricFormats?.[metric];
      const units = durationFormat ? '' : bestMeasurement.units || '';
      const formattedImprovement = durationFormat
        ? formatMeasurement(improvement, durationFormat)
        : isLowerBetter
          ? improvement.toFixed(2)
          : improvement.toFixed(1);

      improvementText = `↑ ${formatValueWithUnit(formattedImprovement, units)} better than last best`;
    }

    personalRecords.push({
      metric,
      displayName: metricLabels?.[metric] ?? getMetricDisplayName(metric),
      value: bestValue,
      displayValue: metricFormats?.[metric] ? formatMeasurement(bestValue, metricFormats[metric]) : undefined,
      units: bestMeasurement.units,
      date: bestMeasurement.date,
      isRecent,
      improvement,
      improvementText,
    });
  });

  return personalRecords;
}

/**
 * Generate recent activity timeline data with insights.
 *
 * Pass `metricLabels` (from `useMetricLabels().labels`) to surface custom org
 * metrics and per-org label overrides. Falls back as in `calculatePersonalRecords`.
 */
export function generateActivityTimeline(
  measurements: Measurement[],
  metricLabels?: Record<string, string>,
  metricFormats?: Record<string, MeasurementFormat>,
  metricTypes?: Record<string, MetricType>,
) {
  // Get last 5 measurements sorted by date
  const recentMeasurements = [...measurements]
    .sort((a, b) => dayOf(b.date).localeCompare(dayOf(a.date)))
    .slice(0, 5);

  // Calculate personal records to detect new PRs
  const personalRecords = calculatePersonalRecords(measurements, undefined, undefined, metricTypes);
  const prMap = new Map(personalRecords.map((pr) => [pr.metric, pr.value]));

  return recentMeasurements.map((measurement, index) => {
    const value = parseFloat(String(measurement.value));
    const isLowerBetter = isLowerBetterType(measurement.metric, metricTypes?.[measurement.metric]);

    // Check if this is a PR
    const currentPR = prMap.get(measurement.metric);
    const isPR = currentPR !== undefined && Math.abs(value - currentPR) < 0.01;

    let insight: string | null = null;
    let insightType: 'pr' | 'improvement' | 'consistent' | null = null;

    if (isPR) {
      insight = 'New personal record! 🎉';
      insightType = 'pr';
    } else {
      // Check for improvement from previous measurement
      const previousMeasurements = measurements
        .filter((m) => m.metric === measurement.metric && dayOf(m.date) < dayOf(measurement.date))
        .sort((a, b) => dayOf(b.date).localeCompare(dayOf(a.date)));

      if (previousMeasurements.length > 0) {
        const previousValue = parseFloat(String(previousMeasurements[0].value));
        const diff = Math.abs(value - previousValue);
        const percentChange = (diff / previousValue) * 100;

        const hasImproved = isLowerBetter ? value < previousValue : value > previousValue;

        if (hasImproved && percentChange > 1) {
          insight = `Improved by ${percentChange.toFixed(1)}% from last time`;
          insightType = 'improvement';
        } else if (percentChange < 1) {
          insight = 'Consistent performance';
          insightType = 'consistent';
        }
      }
    }

    return {
      id: measurement.id,
      date: measurement.date,
      metric: measurement.metric,
      displayName: metricLabels?.[measurement.metric] ?? getMetricDisplayName(measurement.metric),
      value,
      displayValue: metricFormats?.[measurement.metric] ? formatMeasurement(value, metricFormats[measurement.metric]) : undefined,
      units: measurement.units,
      insight,
      insightType,
    };
  });
}

/**
 * Last-resort metric display name when the caller didn't supply a labels map
 * AND the code isn't one of the known built-ins. Underscore-split fallback
 * keeps unknown codes legible (e.g. CUSTOM_DEADLIFT_1RM → "CUSTOM DEADLIFT
 * 1RM"), matching the same fallback shape used by
 * resolveTimelineLabel in measurements-timeline.tsx.
 */
function getMetricDisplayName(metric: string): string {
  const displayNames: Record<string, string> = {
    FLY10_TIME: '10-Yard Fly Time',
    VERTICAL_JUMP: 'Vertical Jump',
    DASH_40YD: '40-Yard Dash',
    AGILITY_505_M: '5-0-5 Agility (m)',
    AGILITY_505_YD: '5-0-5 Agility (yd)',
    AGILITY_5105: '5-10-5 Agility',
    T_TEST: 'T-Test Agility',
    TOP_SPEED: 'Top Speed',
    RSI: 'Reactive Strength Index',
  };

  return displayNames[metric] ?? metric.replace(/_/g, ' ');
}

// =============================================================================
// DASHBOARD INSIGHTS: trend rule, recency order, last session, 4-week recap
// Measurement dates are calendar days ('YYYY-MM-DD'); all date logic below works
// on those strings so the day never shifts west of UTC.
// =============================================================================

/** The calendar day ('YYYY-MM-DD') of a stored measurement date. */
export function dayOf(date: string): string {
  return String(date).slice(0, 10);
}

/** Today in the viewer's local time, as 'YYYY-MM-DD'. */
export function todayYmd(): string {
  return format(new Date(), 'yyyy-MM-dd');
}

/** Add whole days to a 'YYYY-MM-DD' day (UTC arithmetic, so no DST or zone shifts). */
function addDaysYmd(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Smallest change, in the test's own units, that is more than normal test-to-test noise.
 * Values from our head of performance, based on typical error / smallest worthwhile change in:
 * Hopkins 2000 (Sports Med 30:1, measures of reliability); Haugen & Buchheit 2016 (Sports Med 46:5, sprint timing);
 * Markovic 2004 (J Strength Cond Res 18:3, jump tests); Flanagan 2008 (J Strength Cond Res 22:5, RSI);
 * Stewart 2014 (J Strength Cond Res 28:12, 5-0-5 and 5-10-5 agility).
 * Jumps are stored in inches; a jump recorded in cm gets the band times 2.54. Unknown and custom metrics use 1%.
 */
export const NOISE_BANDS: Record<string, number> = {
  RSI: 0.15,
  RSI_105: 0.15,
  RSI_L: 0.15,
  RSI_R: 0.15,
  RSI_SINGLE_LEFT: 0.15,
  RSI_SINGLE_RIGHT: 0.15,
  VERTICAL_JUMP: 1.0,
  JUMP_CMJ_HOH: 1.0,
  JUMP_CMJ_SL_L: 1.0,
  JUMP_CMJ_SL_R: 1.0,
  AGILITY_5105: 0.1,
  AGILITY_5105_L: 0.1,
  AGILITY_5105_R: 0.1,
  AGILITY_505_M: 0.08,
  AGILITY_505_YD: 0.08,
  AGILITY_505_M_L: 0.08,
  AGILITY_505_M_R: 0.08,
  AGILITY_505_YD_L: 0.08,
  AGILITY_505_YD_R: 0.08,
  DASH_40YD: 0.05,
  DASH_40M: 0.05,
  FLY10_TIME: 0.03,
  FLY10M_TIME: 0.03,
  FLY10_TIME_RI5: 0.03,
  FLY10_TIME_RI10: 0.03,
  FLY10_TIME_RI15: 0.03,
  FLY10_TIME_RI30: 0.03,
  TOP_SPEED: 0.4,
  TOP_SPEED_MPH: 0.4,
};

const INCH_BAND_METRICS = new Set(['VERTICAL_JUMP', 'JUMP_CMJ_HOH', 'JUMP_CMJ_SL_L', 'JUMP_CMJ_SL_R']);

/** Noise band for a metric, in the units the result is recorded in. `reference` sizes the 1% fallback. */
export function noiseBand(metric: string, reference: number, units?: string): number {
  const band: number | undefined = NOISE_BANDS[metric]; // a metric without an entry is undefined at runtime
  if (band === undefined) return Math.max(Math.abs(reference) * 0.01, 1e-6);
  return units === 'cm' && INCH_BAND_METRICS.has(metric) ? band * 2.54 : band;
}

export type ComparisonStatus = 'better' | 'same' | 'lower';

/** Shown with a lower result. */
export const SNAPSHOT_NOTE = 'One test is one snapshot: tired, sore or a new surface can change it.';
/** Added for athletes under 14 (or with no birth date). */
export const GROWTH_NOTE = 'Growth spurts can slow you down for a while. This is normal.';

/** A test day label such as "Nov 20"; pass a pattern to add the year. */
export function formatTestDay(date: string, pattern = 'MMM d'): string {
  const day = toCalendarDate(dayOf(date));
  return day ? format(day, pattern) : dayOf(date);
}

/**
 * A change in plain words: "0.05 s faster", "1.5 in higher". Timed lower-is-better metrics read
 * faster/slower; everything else higher/lower.
 */
export function describeChange(
  change: number,
  units: string,
  lowerIsBetter: boolean,
  durationFormat?: MeasurementFormat,
): string {
  const amount = Math.abs(change);
  const text = durationFormat
    ? formatMeasurement(amount, durationFormat)
    : formatValueWithUnit(String(Number(amount.toFixed(2))), units);
  // "faster/slower" only for timed lower-is-better metrics (seconds or m:ss). A lower-is-better metric in
  // other units reads "lower/higher", which sounds like the wrong direction: revisit if one is ever added.
  const timed = lowerIsBetter && (units === 's' || durationFormat?.displayFormat === 'duration');
  const word = change < 0 ? (timed ? 'faster' : 'lower') : timed ? 'slower' : 'higher';
  return `${text} ${word}`;
}

/**
 * The one trend rule for the athlete dashboard: compare a result with an earlier one.
 * Inside the metric's noise band is 'same'. `change` is latest minus previous, in the metric's units.
 */
export function compareToPrevious(
  latest: number,
  previous: number,
  metric: string,
  metricType?: MetricType,
  units?: string,
): { status: ComparisonStatus; change: number } {
  const change = latest - previous;
  // Small epsilon so a change exactly on the band edge is not decided by float error
  if (Math.abs(change) <= noiseBand(metric, previous, units) + 1e-9) return { status: 'same', change };
  const improved = isLowerBetterType(metric, metricType) ? change < 0 : change > 0;
  return { status: improved ? 'better' : 'lower', change };
}

/**
 * Keep only the best value per calendar day. `lowerIsBetter` decides what "best" means for the metric.
 */
export function filterBestPerDate<T extends { value: string | number; date: string }>(
  measurements: T[],
  lowerIsBetter: boolean,
): T[] {
  const bestByDate = new Map<string, T>();
  for (const m of measurements) {
    const day = dayOf(m.date);
    const existing = bestByDate.get(day);
    if (!existing) {
      bestByDate.set(day, m);
      continue;
    }
    const existingValue = parseFloat(String(existing.value));
    const currentValue = parseFloat(String(m.value));
    if (lowerIsBetter ? currentValue < existingValue : currentValue > existingValue) {
      bestByDate.set(day, m);
    }
  }
  return Array.from(bestByDate.values());
}

interface InsightMeasurement {
  metric: string;
  value: string | number;
  date: string;
  units?: string;
}

/**
 * Metric codes ordered by their newest test day (newest first). Metrics with no test in the
 * last `staleDays` days go to `older`.
 */
export function orderMetricsByRecency(
  measurements: Array<{ metric: string; date: string; createdAt?: string | Date | null }>,
  staleDays = 180,
  today: string = todayYmd(),
): { recent: string[]; older: string[] } {
  const latest = new Map<string, string>();
  // Same test day: the metric saved last goes first (a calendar date alone cannot tell them apart).
  // Only rows of the metric's newest day count, so a late-entered old row cannot win the tie.
  const savedAt = new Map<string, string>();
  for (const m of measurements) {
    const day = dayOf(m.date);
    const t = m.createdAt ? new Date(m.createdAt).getTime() : NaN;
    const saved = Number.isNaN(t) ? '' : new Date(t).toISOString();
    const best = latest.get(m.metric) ?? '';
    if (day > best) {
      latest.set(m.metric, day);
      savedAt.set(m.metric, saved);
    } else if (day === best && (savedAt.get(m.metric) ?? '') < saved) {
      savedAt.set(m.metric, saved);
    }
  }
  const ordered = Array.from(latest.entries()).sort(
    ([codeA, a], [codeB, b]) =>
      b.localeCompare(a) || (savedAt.get(codeB) ?? '').localeCompare(savedAt.get(codeA) ?? '') || codeA.localeCompare(codeB),
  );
  const cutoff = addDaysYmd(today, -staleDays);
  return {
    recent: ordered.filter(([, day]) => day > cutoff).map(([code]) => code),
    older: ordered.filter(([, day]) => day <= cutoff).map(([code]) => code),
  };
}

/** Every metric code, newest test day first (stale ones last), for views that do not split off "older tests". */
export function metricsNewestFirst(
  measurements: Array<{ metric: string; date: string; createdAt?: string | Date | null }>,
  today: string = todayYmd(),
): string[] {
  const { recent, older } = orderMetricsByRecency(measurements, 180, today);
  return [...recent, ...older];
}

/** Best value per metric per day, as { metric: [{ day, value, units }] } sorted oldest day first. */
function bestDaysByMetric(measurements: InsightMeasurement[], metricTypes?: Record<string, MetricType>) {
  const byMetric = new Map<string, InsightMeasurement[]>();
  for (const m of measurements) {
    const list = byMetric.get(m.metric);
    if (list) list.push(m);
    else byMetric.set(m.metric, [m]);
  }
  const result = new Map<string, Array<{ day: string; value: number; units: string }>>();
  byMetric.forEach((list, metric) => {
    const days = filterBestPerDate(list, isLowerBetterType(metric, metricTypes?.[metric]))
      .map((m) => ({ day: dayOf(m.date), value: parseFloat(String(m.value)), units: m.units ?? '' }))
      .sort((a, b) => a.day.localeCompare(b.day));
    result.set(metric, days);
  });
  return result;
}

function bestOf(values: number[], lowerIsBetter: boolean): number {
  return lowerIsBetter ? Math.min(...values) : Math.max(...values);
}

/**
 * A PR beats the best earlier result by more than the noise band (compareToPrevious against that best).
 * Returns the gain over the earlier best, or null when it is not a PR.
 */
function prGain(
  value: number,
  earlier: number[],
  metric: string,
  metricType?: MetricType,
  units?: string,
): number | null {
  if (earlier.length === 0) return null;
  const earlierBest = bestOf(earlier, isLowerBetterType(metric, metricType));
  const { status, change } = compareToPrevious(value, earlierBest, metric, metricType, units);
  return status === 'better' ? change : null;
}

export interface LastSessionMetric {
  metric: string;
  value: number;
  units: string;
  /** null for a first test or a tracking metric */
  status: ComparisonStatus | null;
  change: number | null;
  previousDate: string | null;
  /** Beats the best earlier test day by more than the noise band */
  isPR: boolean;
  /** Gain over the best earlier result when isPR, else null */
  prChange: number | null;
}

/** The newest test day: per metric tested, the best result that day vs that metric's previous test day. */
export function summarizeLastSession(
  measurements: InsightMeasurement[],
  metricTypes?: Record<string, MetricType>,
  today: string = todayYmd(),
): { date: string; metrics: LastSessionMetric[] } | null {
  const pastOrToday = measurements.filter((m) => dayOf(m.date) <= today);
  if (pastOrToday.length === 0) return null;
  const date = pastOrToday.map((m) => dayOf(m.date)).reduce((a, b) => (a > b ? a : b));
  const metrics: LastSessionMetric[] = [];
  bestDaysByMetric(pastOrToday, metricTypes).forEach((days, metric) => {
    const last = days[days.length - 1];
    if (last.day !== date) return;
    const earlier = days.slice(0, -1);
    const previous = earlier[earlier.length - 1];
    const tracking = metricTypes?.[metric] === 'tracking';
    const comparison =
      previous && !tracking
        ? compareToPrevious(last.value, previous.value, metric, metricTypes?.[metric], last.units)
        : null;
    const prChange = tracking
      ? null
      : prGain(last.value, earlier.map((d) => d.value), metric, metricTypes?.[metric], last.units);
    metrics.push({
      metric,
      value: last.value,
      units: last.units,
      status: comparison?.status ?? null,
      change: comparison?.change ?? null,
      previousDate: comparison ? previous.day : null,
      isPR: prChange !== null,
      prChange,
    });
  });
  metrics.sort((a, b) => a.metric.localeCompare(b.metric));
  return { date, metrics };
}

export interface FourWeekMetric {
  metric: string;
  units: string;
  best: number;
  previousBest: number | null;
  /** null when the metric was not tested in the 4 weeks before, or is a tracking metric */
  status: ComparisonStatus | null;
  change: number | null;
  isPR: boolean;
}

export interface FourWeekSummary {
  /** Distinct days with a test in the last 28 days */
  testDays: number;
  metrics: FourWeekMetric[];
  prCount: number;
  improved: number;
  same: number;
  lower: number;
  /** The improvement that is the most noise bands large */
  biggestGain: { metric: string; change: number; units: string } | null;
}

/**
 * Best result per metric in the last 28 days (today included) vs the best in the 28 days before.
 * Returns null when nothing was tested in the last 28 days.
 */
export function summarizeFourWeeks(
  measurements: InsightMeasurement[],
  metricTypes?: Record<string, MetricType>,
  today: string = todayYmd(),
): FourWeekSummary | null {
  const windowStart = addDaysYmd(today, -27);
  const previousStart = addDaysYmd(today, -55);
  const inWindow = (day: string) => day >= windowStart && day <= today;

  const testDays = new Set(measurements.map((m) => dayOf(m.date)).filter(inWindow)).size;
  if (testDays === 0) return null;

  const metrics: FourWeekMetric[] = [];
  let biggestGain: FourWeekSummary['biggestGain'] = null;
  let biggestGainBands = 0;

  bestDaysByMetric(measurements, metricTypes).forEach((days, metric) => {
    const current = days.filter((d) => inWindow(d.day));
    if (current.length === 0) return;
    const metricType = metricTypes?.[metric];
    const tracking = metricType === 'tracking';
    const lowerIsBetter = isLowerBetterType(metric, metricType);
    const previous = days.filter((d) => d.day >= previousStart && d.day < windowStart);
    const before = days.filter((d) => d.day < windowStart);
    const best = bestOf(current.map((d) => d.value), lowerIsBetter);
    const previousBest = previous.length > 0 ? bestOf(previous.map((d) => d.value), lowerIsBetter) : null;
    const units = current[current.length - 1].units;
    const comparison =
      previousBest !== null && !tracking ? compareToPrevious(best, previousBest, metric, metricType, units) : null;

    if (comparison?.status === 'better' && previousBest !== null) {
      const bands = Math.abs(comparison.change) / noiseBand(metric, previousBest, units);
      if (bands > biggestGainBands) {
        biggestGainBands = bands;
        biggestGain = { metric, change: comparison.change, units };
      }
    }

    metrics.push({
      metric,
      units,
      best,
      previousBest,
      status: comparison?.status ?? null,
      change: comparison?.change ?? null,
      isPR: !tracking && prGain(best, before.map((d) => d.value), metric, metricType, units) !== null,
    });
  });

  metrics.sort((a, b) => a.metric.localeCompare(b.metric));
  return {
    testDays,
    metrics,
    prCount: metrics.filter((x) => x.isPR).length,
    improved: metrics.filter((x) => x.status === 'better').length,
    same: metrics.filter((x) => x.status === 'same').length,
    lower: metrics.filter((x) => x.status === 'lower').length,
    biggestGain,
  };
}
