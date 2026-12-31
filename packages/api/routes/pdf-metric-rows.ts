import type { MetricGroup } from '@shared/metric-order';
import { calculateBenchmarkAchievements, type RankedAthlete } from '@shared/benchmark-achievements';
import { BAND_LABEL, type MetricResultNote, type UnratedNote } from '../services/result-note';
import { formatRecorded } from '@shared/duration-format';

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
    const formatted = durationText(metric, value) ?? `${formatRecorded(value)}${unit ? ` ${unit}` : ''}`;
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
    durationText(metric, value) ?? `${formatRecorded(value)}${unit ? ` ${unit}` : ''}`;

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
        const dist = formatRecorded(comp.distanceToNextTier); // at least 2 decimals (the web caption drops trailing zeros)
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
  const fmt = (metric: string, v: number | null, text = (n: number) => n.toFixed(2)) =>
    (v !== null ? (durationText(metric, v) ?? text(v)) : 'N/A');
  const out: PdfRow[] = [];
  groupedRows(Object.fromEntries(stats.map((s) => [s.metric, s])), metricGroups, 6, (metric, s) => [[
    labels[metric] || metric,
    fmt(metric, s.average), fmt(metric, s.median), fmt(metric, s.min, formatRecorded), fmt(metric, s.max, formatRecorded),
    s.topPerformer?.userName || (unranked?.includes(metric) ? '-' : 'N/A'),
  ]], (rows, heading) => out.push(...(heading ? [heading] : []), ...rows));
  return out;
}

/**
 * Target values of the screen's "Performance Snapshot" (one column per benchmark name), split into
 * tables of six benchmarks so the columns stay readable within the page width.
 */
export function buildSnapshotTargetTables(args: {
  stats: Array<{ metric: string; units?: string; benchmarks?: Array<{ name: string; value: number | null; minValue?: number | null; maxValue?: number | null }> }>;
  labels: Record<string, string>;
  durationText: DurationText;
  metricGroups?: MetricGroup[];
}): Array<{ head: string[]; body: PdfRow[] }> {
  const { stats, labels, durationText, metricGroups } = args;
  const names = [...new Set(stats.flatMap((s) => s.benchmarks?.map((b) => b.name) ?? []))];
  const data = Object.fromEntries(stats.map((s) => [s.metric, s]));
  const tables: Array<{ head: string[]; body: PdfRow[] }> = [];
  for (let i = 0; i < names.length; i += 6) {
    const chunk = names.slice(i, i + 6);
    const body: PdfRow[] = [];
    groupedRows(data, metricGroups, chunk.length + 1, (metric, s) => {
      const fmt = (v: number) => durationText(metric, v) ?? `${formatRecorded(v)}${s.units ? ` ${s.units}` : ''}`;
      const cells = chunk.map((name) => {
        const b = s.benchmarks?.find((x) => x.name === name);
        if (b?.minValue != null && b.maxValue != null) return `${fmt(b.minValue)} - ${fmt(b.maxValue)}`;
        return b?.value != null ? fmt(b.value) : '-';
      });
      return cells.every((c) => c === '-') ? [] : [[labels[metric] || metric, ...cells]];
    }, (rows, heading) => body.push(...(heading ? [heading] : []), ...rows));
    tables.push({ head: ['Metric', ...chunk], body });
  }
  return tables;
}

/** Team "Benchmark Achievement Summary" rows, counted exactly as on screen: per benchmark name across metrics. */
export function buildAchievementRows(athleteRankings: RankedAthlete[]): PdfRow[] {
  return calculateBenchmarkAchievements(athleteRankings).map((a) => [a.tier, a.count.toString(), `${a.percentage.toFixed(0)}%`]);
}
