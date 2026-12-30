import type { MetricGroup } from '@shared/metric-order';
import { BAND_LABEL, type MetricResultNote, type UnratedNote } from '../services/result-note';

export type PdfCell = string | { content: string; colSpan: number; styles: { fontStyle: 'bold'; fillColor: [number, number, number] } };
export type PdfRow = PdfCell[];
type DurationText = (metric: string, value: number) => string | null;

const headingRow = (label: string, colSpan: number): PdfRow => [
  { content: label, colSpan, styles: { fontStyle: 'bold', fillColor: [241, 245, 249] } },
];

/**
 * Walks the metrics present in `data` in group order, calling `build` per metric. Each group that produced
 * rows gets a heading first and `onRows` receives that group's rows (so callers can track per-row metadata).
 * Without `metricGroups` (data from before grouping) it keeps entry order and adds no headings.
 */
function groupedRows<T, R>(
  data: Record<string, T>,
  metricGroups: MetricGroup[] | undefined,
  colSpan: number,
  build: (metric: string, value: T) => R[],
  onRows: (rows: R[], heading: PdfRow | null) => void,
): void {
  const groups = metricGroups?.length
    ? metricGroups.map((g) => ({ label: g.label as string | null, codes: g.codes }))
    : [];
  // Codes the server did not group (and data from before grouping) still print, under no heading
  const known = new Set(groups.flatMap((g) => g.codes));
  const rest = Object.keys(data).filter((c) => !known.has(c));
  if (rest.length > 0) groups.push({ label: null, codes: rest });
  for (const { label, codes } of groups) {
    const rows = codes.filter((c) => c in data).flatMap((c) => build(c, data[c]));
    if (rows.length > 0) onRows(rows, label ? headingRow(label, colSpan) : null);
  }
}

export function buildMeasurementRows(args: {
  measurements: Record<string, number>;
  percentiles: Record<string, number>;
  labels: Record<string, string>;
  units: Record<string, string>;
  showPercentile: boolean;
  durationText: DurationText;
  metricGroups?: MetricGroup[];
  /** Tracking metrics: never ranked, so a dash instead of a percentile */
  unranked?: string[];
  /** Individual reports: status chip and note, printed under the metric label. Absent on older data. */
  resultNotes?: Record<string, MetricResultNote>;
  /** Individual reports: coach notes on metrics without a status, printed under the label with no chip */
  unratedNotes?: Record<string, UnratedNote>;
}): PdfRow[] {
  const { measurements, percentiles, labels, units, showPercentile, durationText, metricGroups, unranked, resultNotes, unratedNotes } = args;
  const out: PdfRow[] = [];
  groupedRows(measurements, metricGroups, showPercentile ? 3 : 2, (metric, value) => {
    const found = resultNotes?.[metric];
    const result = found?.hidden ? undefined : found;
    const unrated = unratedNotes?.[metric];
    const unratedText = unrated && !unrated.hidden && unrated.note ? `\n${unrated.note}` : '';
    const label = (labels[metric] || metric) + (result ? `\n${BAND_LABEL[result.band]}${result.note ? `: ${result.note}` : ''}` : unratedText);
    const unit = units[metric] || '';
    const formatted = durationText(metric, value) ?? `${value.toFixed(2)}${unit ? ` ${unit}` : ''}`;
    const percentile = unranked?.includes(metric) ? '-' : percentiles?.[metric]?.toFixed(1) || 'N/A';
    return [showPercentile ? [label, formatted, percentile] : [label, formatted]];
  }, (rows, heading) => out.push(...(heading ? [heading] : []), ...rows));
  return out;
}

/** Tier rows carry a parallel `tierColors` array (null for heading rows) for the table's didParseCell. */
export function buildBenchmarkRows(args: {
  benchmarkComparisons: Record<string, any[]>;
  labels: Record<string, string>;
  units: Record<string, string>;
  durationText: DurationText;
  metricGroups?: MetricGroup[];
  /** Metrics the coach marked not representative: no Meets verdict, as on screen */
  hidden?: Set<string>;
}): { tierRows: PdfRow[]; tierColors: Array<string | null>; singleRows: PdfRow[] } {
  const { benchmarkComparisons, labels, units, durationText, metricGroups, hidden } = args;
  const tierRows: PdfRow[] = [];
  const tierColors: Array<string | null> = [];
  const singleRows: PdfRow[] = [];

  const fmt = (metric: string, value: number, unit: string) =>
    durationText(metric, value) ?? `${value.toFixed(2)}${unit ? ` ${unit}` : ''}`;

  const tierItems = (metric: string, comparisons: any[]): Array<{ row: PdfRow; color: string }> => {
    const label = labels[metric] || metric;
    const unit = units[metric] || '';
    const items: Array<{ row: PdfRow; color: string }> = [];
    for (const comp of comparisons) {
      if (!comp.tierName) continue;
      let tierLabel = comp.tierName;
      if (comp.isBestTier) {
        tierLabel += ' [Best]';
      } else if (comp.distanceToNextTier != null && comp.nextTierName) {
        const dist = comp.distanceToNextTier.toFixed(2); // fixed 2 decimals (the web caption drops trailing zeros)
        tierLabel += ` (${durationText(metric, comp.distanceToNextTier) ?? `${dist}${unit ? ` ${unit}` : ''}`} to ${comp.nextTierName})`;
      }
      const rankPrefix = comp.tierOrder ? `#${comp.tierOrder} ` : '';
      // Newline-separated so autoTable wraps the per-tier coaching note (migration 0137) below the label
      const tierCellText = comp.coachingNote
        ? `${rankPrefix}${tierLabel}\n${comp.coachingNote}`
        : `${rankPrefix}${tierLabel}`;
      items.push({
        row: [label, comp.tierGroupName || comp.benchmarkName, tierCellText, fmt(metric, comp.athleteValue, unit)],
        color: comp.tierColor || 'gray',
      });
    }
    return items;
  };

  const singleItems = (metric: string, comparisons: any[]): PdfRow[] => {
    const label = labels[metric] || metric;
    const unit = units[metric] || '';
    return comparisons.filter((comp) => !comp.tierName).map((comp) => [
      label,
      comp.benchmarkName,
      fmt(metric, comp.benchmarkValue, unit),
      fmt(metric, comp.athleteValue, unit),
      hidden?.has(metric) ? '-' : comp.meetsOrExceeds ? 'Yes' : 'No',
    ]);
  };

  groupedRows(benchmarkComparisons, metricGroups, 4, tierItems, (items, heading) => {
    if (heading) { tierRows.push(heading); tierColors.push(null); }
    for (const { row, color } of items) { tierRows.push(row); tierColors.push(color); }
  });
  groupedRows(benchmarkComparisons, metricGroups, 5, singleItems, (rows, heading) => {
    singleRows.push(...(heading ? [heading] : []), ...rows);
  });
  return { tierRows, tierColors, singleRows };
}

/** Group heading text for a metric, or null when it is ungrouped / the data predates grouping. */
export function groupLabelFor(code: string, metricGroups: MetricGroup[] | undefined): string | null {
  return metricGroups?.find((g) => g.codes.includes(code))?.label ?? null;
}

/** Team "Performance Snapshot" rows: label, average, median, min, max, top performer. */
export function buildStatsRows(args: {
  stats: Array<{ metric: string; average: number | null; median: number | null; min: number | null; max: number | null; topPerformer?: { userName?: string } | null }>;
  labels: Record<string, string>;
  durationText: DurationText;
  metricGroups?: MetricGroup[];
  /** Tracking metrics: never ranked, so a dash instead of a top performer */
  unranked?: string[];
}): PdfRow[] {
  const { stats, labels, durationText, metricGroups, unranked } = args;
  const fmt = (metric: string, v: number | null) => (v !== null ? (durationText(metric, v) ?? v.toFixed(2)) : 'N/A');
  const out: PdfRow[] = [];
  groupedRows(Object.fromEntries(stats.map((s) => [s.metric, s])), metricGroups, 6, (metric, s) => [[
    labels[metric] || metric,
    fmt(metric, s.average), fmt(metric, s.median), fmt(metric, s.min), fmt(metric, s.max),
    s.topPerformer?.userName || (unranked?.includes(metric) ? '-' : 'N/A'),
  ]], (rows, heading) => out.push(...(heading ? [heading] : []), ...rows));
  return out;
}

/**
 * Helper function: Calculate benchmark achievements for PDF
 * Groups by metric + benchmark to show values for each metric
 */
export function calculateBenchmarkAchievements(athleteRankings: any[], teamStatistics?: any[]) {
  if (!athleteRankings || athleteRankings.length === 0) {
    return [];
  }

  // Build a map of metric -> benchmark -> { value, units } from teamStatistics
  const benchmarkValuesMap = new Map<string, Map<string, { value: number; units: string }>>();
  if (teamStatistics) {
    teamStatistics.forEach((stat: any) => {
      if (stat.benchmarks && Array.isArray(stat.benchmarks)) {
        const metricBenchmarks = new Map<string, { value: number; units: string }>();
        stat.benchmarks.forEach((benchmark: any) => {
          metricBenchmarks.set(benchmark.name, {
            value: benchmark.value,
            units: stat.units || ''
          });
        });
        benchmarkValuesMap.set(stat.metric, metricBenchmarks);
      }
    });
  }

  // Track achievements by metric + benchmark
  const achievementMap = new Map<string, {
    metric: string;
    benchmarkName: string;
    benchmarkValue: number;
    units: string;
    athletes: Set<string>;
  }>();

  // Count how many athletes meet each metric-benchmark combination
  athleteRankings.forEach((athlete: any) => {
    if (athlete.benchmarkComparisons) {
      Object.entries(athlete.benchmarkComparisons).forEach(([metric, comparisons]: [string, any]) => {
        comparisons.forEach((comp: any) => {
          if (comp.meetsOrExceeds) {
            const key = `${metric}:${comp.benchmarkName}`;

            if (!achievementMap.has(key)) {
              // Get benchmark value from teamStatistics if available
              const metricBenchmarks = benchmarkValuesMap.get(metric);
              const benchmarkInfo = metricBenchmarks?.get(comp.benchmarkName);

              achievementMap.set(key, {
                metric,
                benchmarkName: comp.benchmarkName,
                benchmarkValue: benchmarkInfo?.value ?? comp.benchmarkValue,
                units: benchmarkInfo?.units ?? '',
                athletes: new Set()
              });
            }

            achievementMap.get(key)!.athletes.add(athlete.userId);
          }
        });
      });
    }
  });

  // Convert to array and calculate percentages
  const achievements = Array.from(achievementMap.values())
    .map(({ athletes, ...achievement }) => ({
      ...achievement,
      count: athletes.size,
      percentage: (athletes.size / athleteRankings.length) * 100,
    }))
    .filter((achievement) => achievement.count > 0)
    // Sort by metric first, then by count descending
    .sort((a, b) => {
      if (a.metric !== b.metric) {
        return a.metric.localeCompare(b.metric);
      }
      return b.count - a.count;
    });

  return achievements;
}

/** Team "Benchmark Achievement Summary" rows, grouped by metric group (several achievements per metric). */
export function buildAchievementRows(args: {
  achievements: Array<{ metric: string; benchmarkName: string; benchmarkValue: number; units: string; count: number; percentage: number }>;
  labels: Record<string, string>;
  durationText: DurationText;
  metricGroups?: MetricGroup[];
}): PdfRow[] {
  const { achievements, labels, durationText, metricGroups } = args;
  const byMetric: Record<string, typeof achievements> = {};
  for (const a of achievements) (byMetric[a.metric] ??= []).push(a);
  const out: PdfRow[] = [];
  groupedRows(byMetric, metricGroups, 5, (metric, list) => list.map((a) => [
    labels[metric] || metric,
    a.benchmarkName,
    durationText(metric, a.benchmarkValue) ?? `${a.benchmarkValue.toFixed(2)} ${a.units}`,
    a.count.toString(),
    `${a.percentage.toFixed(0)}%`,
  ]), (rows, heading) => out.push(...(heading ? [heading] : []), ...rows));
  return out;
}
