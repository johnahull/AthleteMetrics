// packages/web/src/components/charts/trend-utils.ts
import type { AnnotationOptions } from 'chartjs-plugin-annotation';
import type { BenchmarkOverlay, MetricTrend, TrendPoint } from '@shared/report-trends-types';
import type { MultiMetricData } from '@shared/analytics-types';
import { parseColorToRgba } from '@/lib/color-utils';
import { formatMeasurement, type MeasurementFormat } from '@shared/duration-format';

/**
 * Team trend charts render one bold team-average series plus faint
 * individual-athlete series for context, capped so the chart stays legible.
 */
export const MAX_FAINT_ATHLETES = 8;

/**
 * Direction cue for a metric's trend chart. The y-axis is NOT inverted — values
 * render in conventional orientation — so we surface which way "better" points:
 * higher-is-better improves upward, lower-is-better improves downward.
 */
export function directionCue(direction: 'higher' | 'lower' | 'none'): {
  betterText: string;
  arrow: string;
  word: string;
} | null {
  // A tracking metric (height, weight) has no better direction: no cue at all
  if (direction === 'none') return null;
  return direction === 'lower'
    ? { betterText: 'Lower is better', arrow: '↓', word: 'downward' }
    : { betterText: 'Higher is better', arrow: '↑', word: 'upward' };
}

/**
 * Direction-aware delta label. `delta.pct` is already improvement-signed
 * (positive = better, regardless of whether higher or lower is better for the
 * metric), so we use neutral "improvement"/"decline" wording instead of a ▲/▼
 * arrow. An up arrow next to a lower-is-better value that *dropped* (an
 * improvement) reads as if the value rose — the wording avoids that confusion.
 */
export function formatDelta(delta: { pct: number }): string {
  const rounded = Math.round(delta.pct);
  if (rounded > 0) return `+${rounded}% improvement`;
  if (rounded < 0) return `${Math.abs(rounded)}% decline`;
  return 'No change';
}

/**
 * Neutral change for a tracking metric (height, weight): the signed value change, with no
 * improvement/decline wording. A duration (mm:ss) metric shows the change as mm:ss too.
 * `averages`: the values are team averages, so the change keeps two decimals.
 */
export function formatChange(delta: { from: number; to: number }, unit?: string, format?: MeasurementFormat, averages = false): string {
  const scale = averages || format?.displayFormat === 'duration' ? 100 : 1000;
  const diff = Math.round((delta.to - delta.from) * scale) / scale;
  if (diff === 0) return 'No change';
  if (format?.displayFormat === 'duration') return `${diff > 0 ? '+' : '-'}${formatMeasurement(Math.abs(diff), format)}`;
  return `${diff > 0 ? '+' : ''}${diff}${unit ? ` ${unit}` : ''}`;
}

/** Which tier does `value` fall in? Above the top band counts as the best tier. */
export function currentTierName(overlay: BenchmarkOverlay, value: number): string | null {
  if (overlay.kind !== 'tiers' || overlay.tiers.length === 0) return null;
  for (const t of overlay.tiers) {
    const aboveMin = t.min == null || value >= t.min;
    const belowMax = t.max == null || value < t.max;
    if (aboveMin && belowMax) return t.name;
  }
  // Above the highest max -> best (last) tier
  const top = overlay.tiers[overlay.tiers.length - 1];
  if (top.max != null && value >= top.max) return top.name;
  return null;
}

/** Build Chart.js annotation map (tier boxes or threshold lines) for an overlay. */
export function overlayToAnnotations(overlay: BenchmarkOverlay): Record<string, AnnotationOptions> {
  const out: Record<string, AnnotationOptions> = {};
  if (overlay.kind === 'tiers') {
    overlay.tiers.forEach((t, i) => {
      out[`tier-${i}`] = {
        type: 'box',
        yMin: t.min ?? undefined,
        yMax: t.max ?? undefined,
        backgroundColor: parseColorToRgba(t.color, 0.35),
        borderWidth: 0,
        label: { display: true, content: t.name, position: 'start', color: '#475569', font: { size: 10 } },
      } as AnnotationOptions;
    });
  } else if (overlay.kind === 'thresholds') {
    overlay.lines.forEach((l, i) => {
      out[`line-${i}`] = {
        type: 'line',
        yMin: l.value,
        yMax: l.value,
        borderColor: l.color,
        borderWidth: 2,
        borderDash: [5, 5],
        label: { display: true, content: l.name, position: 'end', backgroundColor: l.color, color: 'white', padding: 4, font: { size: 10 } },
      } as AnnotationOptions;
    });
  }
  return out;
}

/**
 * Build a single-series Chart.js dataset config from a metric trend.
 * Points carry their own ISO date (`{x, y}` for a time scale) so horizontal
 * spacing reflects real elapsed time between tests, not measurement count.
 */
export function buildTrendChartData(trend: MetricTrend, label: string) {
  return {
    datasets: [
      {
        label,
        data: trend.series.map(p => ({ x: p.date, y: p.value })),
        borderColor: 'rgba(37, 99, 235, 1)',
        backgroundColor: 'rgba(37, 99, 235, 0.1)',
        borderWidth: 2.5,
        pointRadius: 3,
        pointBackgroundColor: 'rgba(37, 99, 235, 1)',
        fill: false,
        tension: 0.1,
      },
    ],
  };
}

/** Index of the personal-best point (min for lower-is-better, max otherwise); -1 if empty. */
export function personalBestIndex(series: TrendPoint[], direction: 'higher' | 'lower' | 'none'): number {
  // A tracking metric has no better direction, so no personal best
  if (series.length === 0 || direction === 'none') return -1;
  let bestIdx = 0;
  for (let i = 1; i < series.length; i++) {
    const better = direction === 'lower' ? series[i].value < series[bestIdx].value
                                         : series[i].value > series[bestIdx].value;
    if (better) bestIdx = i;
  }
  return bestIdx;
}

/**
 * Adapt the report's precomputed percentiles into RadarChart's MultiMetricData. Only metrics with a
 * percentile that are not unranked become spokes: RadarChart plots a missing percentile as the 50th.
 */
export function radarDataFromPercentiles(
  athleteId: string,
  athleteName: string,
  percentiles: Record<string, number>,
  measurements: Record<string, number>,
  unrankedMetrics: string[] = [],
): MultiMetricData {
  const codes = Object.keys(measurements).filter(
    (code) => percentiles[code] !== undefined && !unrankedMetrics.includes(code),
  );
  return {
    athleteId,
    athleteName,
    metrics: Object.fromEntries(codes.map((code) => [code, measurements[code]])),
    percentileRanks: Object.fromEntries(codes.map((code) => [code, percentiles[code]])),
  };
}

