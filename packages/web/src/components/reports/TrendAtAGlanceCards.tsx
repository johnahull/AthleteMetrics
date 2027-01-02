// packages/web/src/components/reports/TrendAtAGlanceCards.tsx
import { Badge } from '@/components/ui/badge';
import type { BenchmarkOverlay } from '@shared/report-trends-types';
import { formatDelta, formatChange, currentTierName } from '@/components/charts/trend-utils';
import { formatMeasurement, formatRecorded, type MeasurementFormat } from '@shared/duration-format';

/** The subset of a trend (individual or team) the at-a-glance cards need. */
interface TrendCardData {
  delta: { from: number; to: number; pct: number };
  /** 'none' = a tracking metric (height, weight): neutral change, no improvement wording */
  direction?: 'higher' | 'lower' | 'none';
  benchmark: BenchmarkOverlay;
}

interface Props {
  entries: Array<[string, TrendCardData]>;
  metricLabels?: Record<string, string>;
  metricUnits?: Record<string, string>;
  /** Duration (mm:ss) metrics only; others keep their unit display */
  metricFormats?: Record<string, MeasurementFormat>;
  /** The values are team averages, not one athlete's results: at most two decimals */
  averages?: boolean;
}

/**
 * The "at-a-glance" metric cards atop both TrendSection and TeamTrendSection —
 * shared so a future fix to this layout/logic only needs to happen once.
 */
export function TrendAtAGlanceCards({ entries, metricLabels = {}, metricUnits = {}, metricFormats = {}, averages = false }: Props) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {entries.map(([code, trend]) => {
        const label = metricLabels[code] || code;
        const unit = metricUnits[code] || '';
        const tier = currentTierName(trend.benchmark, trend.delta.to);
        const improving = trend.delta.pct > 0;
        return (
          <div key={code} className="border rounded-lg p-3">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="text-xl font-bold">
              {metricFormats[code] ? formatMeasurement(trend.delta.to, metricFormats[code]) : `${averages ? Math.round(trend.delta.to * 100) / 100 : formatRecorded(trend.delta.to, 0)}${unit ? ` ${unit}` : ''}`}
            </div>
            <div className="flex flex-wrap gap-1 mt-1">
              {trend.direction === 'none'
                ? <Badge variant="secondary">{formatChange(trend.delta, unit, metricFormats[code], averages)}</Badge>
                : <Badge variant={improving ? 'default' : 'secondary'}>{formatDelta(trend.delta)}</Badge>}
              {tier && <Badge variant="outline">{tier}</Badge>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default TrendAtAGlanceCards;
