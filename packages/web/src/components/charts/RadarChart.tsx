import React, { useMemo } from 'react';
import {
  Chart as ChartJS,
  RadialLinearScale,
  PointElement,
  LineElement,
  Filler,
  Title,
  Tooltip,
  Legend,
  ChartOptions
} from 'chart.js';
import { Radar } from 'react-chartjs-2';
import type {
  MultiMetricData,
  ChartConfiguration,
  StatisticalSummary,
  ChartDataPoint
} from '@shared/analytics-types';
import { percentileRank } from '@shared/analytics-utils';
import { useMetricConfig } from '@/hooks/use-metric-config';
import { formatMeasurement, formatRecorded } from '@shared/duration-format';
import { isFly10Metric, formatFly10Dual } from '@/utils/fly10-conversion';
import { AthleteSelector } from './components/AthleteSelector';
import { useAthleteSelection } from '@/hooks/useAthleteSelection';
import { getAthleteColor, getAthleteColorIndexes } from '@/utils/chart-constants';

// Register Chart.js components

/**
 * Pure helper for the value an athlete should plot on a radar axis.
 *
 * - Report case (no `statistics` for the metric): plot the athlete's precomputed
 *   `percentileRanks[metric]` directly (fallback 50 only when that is missing too).
 * - Analytics case (`statistics[metric]` present): linear min/max normalization to 0-100,
 *   inverted for lower-is-better metrics, clamped to [0,100].
 *
 * Note: the RadarChart component intentionally keeps its original group-rank
 * `normalizeValue` math for the analytics path (see below) so analytics output stays
 * byte-identical; this helper drives the no-statistics report path. The statistics
 * branch is provided as a pure, testable normalization for direct callers.
 */
export function radarPlotValue(
  athlete: { metrics: Record<string, number>; percentileRanks?: Record<string, number> },
  metric: string,
  statistics?: Record<string, { min: number; max: number } | undefined>,
  lowerIsBetter = false,
): number {
  const stats = statistics?.[metric];
  if (stats) {
    // Guard against a metric that exists in `statistics` but not for this athlete:
    // `athlete.metrics[metric]` would be undefined and produce NaN below.
    const value = athlete.metrics[metric];
    if (!Number.isFinite(value)) return 50;
    if (stats.max === stats.min) return 50;
    const raw = ((value - stats.min) / (stats.max - stats.min)) * 100;
    const pct = lowerIsBetter ? 100 - raw : raw;
    return Math.max(0, Math.min(100, pct));
  }
  return athlete.percentileRanks?.[metric] ?? 50;
}

interface RadarChartProps {
  data: MultiMetricData[];
  config: ChartConfiguration;
  statistics?: Record<string, StatisticalSummary>;
  highlightAthlete?: string;
  selectedAthleteIds?: string[];
  onAthleteSelectionChange?: (athleteIds: string[]) => void;
  maxAthletes?: number;
  compact?: boolean;
}

export function RadarChart({
  data,
  config,
  statistics,
  highlightAthlete,
  selectedAthleteIds,
  onAthleteSelectionChange,
  maxAthletes = 5,
  compact = false
}: RadarChartProps) {
  const { getMetricConfig } = useMetricConfig();

  // Get available athletes for selection
  const availableAthletes = useMemo(() => {
    if (!data || data.length === 0) return [];

    const isMultiMetric = data.length > 0 && 'metrics' in data[0];

    if (isMultiMetric) {
      const multiMetricData = data as MultiMetricData[];
      return multiMetricData.map((athlete, index) => ({
        id: athlete.athleteId,
        name: athlete.athleteName,
        color: index
      }));
    } else {
      const chartData = data as unknown as ChartDataPoint[];
      const athleteMap = new Map<string, { id: string; name: string; color: number }>();

      chartData.forEach(point => {
        if (!athleteMap.has(point.athleteId)) {
          athleteMap.set(point.athleteId, {
            id: point.athleteId,
            name: point.athleteName,
            color: athleteMap.size
          });
        }
      });

      return Array.from(athleteMap.values());
    }
  }, [data]);

  // Use athlete selection hook
  const {
    athleteToggles,
    handleToggleAthlete,
    handleSelectAll,
    handleClearAll
  } = useAthleteSelection({
    athletes: availableAthletes,
    selectedAthleteIds,
    onAthleteSelectionChange,
    maxAthletes
  });

  // Get effective selection
  const effectiveSelectedAthleteIds = selectedAthleteIds ||
    Object.keys(athleteToggles).filter(id => athleteToggles[id]);

  // Transform data for radar chart
  const radarData = useMemo(() => {
    if (!data || data.length === 0) return null;

    // Check if data is MultiMetricData or ChartDataPoint
    const isMultiMetric = data.length > 0 && 'metrics' in data[0];

    let processedData: MultiMetricData[] = [];

    if (isMultiMetric) {
      // Data is already MultiMetricData
      processedData = data as MultiMetricData[];
    } else {
      // Convert ChartDataPoint data to MultiMetricData format
      const chartData = data as unknown as ChartDataPoint[];
      const athleteMap = new Map<string, Partial<MultiMetricData>>();

      chartData.forEach(point => {
        if (!athleteMap.has(point.athleteId)) {
          athleteMap.set(point.athleteId, {
            athleteId: point.athleteId,
            athleteName: point.athleteName,
            metrics: {},
            percentileRanks: {}
          });
        }

        const athlete = athleteMap.get(point.athleteId);
        if (athlete && athlete.metrics && athlete.percentileRanks) {
          athlete.metrics[point.metric] = point.value;

          // Calculate percentile rank if statistics are available
          if (statistics && statistics[point.metric]) {
            const stats = statistics[point.metric];
            const rawPercentile = ((point.value - stats.min) / (stats.max - stats.min)) * 100;

            // For "lower is better" metrics, invert percentile so high percentile = better performance
            const metricConfig = getMetricConfig(point.metric);
            const percentile = metricConfig?.lowerIsBetter ? 100 - rawPercentile : rawPercentile;

            athlete.percentileRanks[point.metric] = Math.max(0, Math.min(100, percentile));
          }
        }
      });

      processedData = Array.from(athleteMap.values()).filter((athlete): athlete is MultiMetricData =>
        Boolean(athlete.athleteId && athlete.athleteName && athlete.metrics)
      );
    }

    // Get all metrics from the processed data
    const allMetrics = new Set<string>();
    processedData.forEach(athlete => {
      Object.keys(athlete.metrics).forEach(metric => allMetrics.add(metric));
    });

    // A tracking metric has no better direction, so it gets no percentile axis
    const metrics = Array.from(allMetrics).filter(metric => getMetricConfig(metric)?.metricType !== 'tracking');
    // Require at least 2 metrics for meaningful radar chart visualization
    // (reduced from 3+ to support more chart scenarios while maintaining utility)
    if (metrics.length < 2) return null;

    // Create labels from metric config
    const labels = metrics.map(metric => 
      getMetricConfig(metric)?.label || metric
    );

    // Calculate group averages for comparison
    const groupAverages = metrics.map(metric => {
      const values = processedData
        .map(athlete => athlete.metrics[metric])
        .filter(value => value !== undefined);

      return values.length > 0 ? 
        values.reduce((sum, val) => sum + val, 0) / values.length : 0;
    });

    // Normalize values to 0-100 scale using percentile ranks
    const normalizeValue = (value: number, metric: string) => {
      const stats = statistics?.[metric];
      if (!stats) return 50; // Default to middle if no stats

      const allValues = processedData
        .map(athlete => athlete.metrics[metric])
        .filter(val => val !== undefined);

      return percentileRank(value, allValues, getMetricConfig(metric)?.lowerIsBetter);
    };

    // Statistics present => analytics mode (group of athletes with normalization context).
    // Absent => report mode (single athlete with precomputed percentile ranks).
    const hasStatistics = !!statistics && Object.keys(statistics).length > 0;

    const datasets = [];

    // Group average dataset — only meaningful when there is a group (analytics mode).
    if (hasStatistics) {
      const normalizedGroupAverages = groupAverages.map((avg, index) =>
        normalizeValue(avg, metrics[index])
      );

      datasets.push({
        label: 'Group Average',
        data: normalizedGroupAverages,
        backgroundColor: 'rgba(156, 163, 175, 0.2)',
        borderColor: 'rgba(156, 163, 175, 1)',
        borderWidth: 2,
        pointBackgroundColor: 'rgba(156, 163, 175, 1)',
        pointBorderColor: '#fff',
        pointHoverBackgroundColor: '#fff',
        pointHoverBorderColor: 'rgba(156, 163, 175, 1)',
        pointRadius: 4
      });
    }

    // Individual athlete datasets - filter by selection
    const athletesToShow = highlightAthlete ?
      processedData.filter(athlete => athlete.athleteId === highlightAthlete) :
      processedData.filter(athlete => effectiveSelectedAthleteIds.includes(athlete.athleteId));

    const colorIndexes = getAthleteColorIndexes(
      availableAthletes.map(a => a.id),
      athletesToShow.map(a => a.athleteId)
    );

    athletesToShow.forEach(athlete => {
      const athleteValues = metrics.map(metric => {
        if (hasStatistics) {
          // Analytics path — unchanged group-rank normalization.
          const value = athlete.metrics[metric];
          return value !== undefined ? normalizeValue(value, metric) : 0;
        }
        // Report path — plot the precomputed percentile rank directly.
        return radarPlotValue(athlete, metric, undefined, getMetricConfig(metric)?.lowerIsBetter);
      });

      const isHighlighted = highlightAthlete === athlete.athleteId;
      const border = getAthleteColor(colorIndexes.get(athlete.athleteId) ?? 0);
      const color = { bg: border.replace('1)', '0.3)'), border };

      datasets.push({
        label: athlete.athleteName,
        // Carried through to the tooltip callback so it can look the athlete
        // up by id, not by (possibly duplicate) display name.
        athleteId: athlete.athleteId,
        data: athleteValues,
        backgroundColor: color.bg,
        borderColor: color.border,
        borderWidth: isHighlighted ? 3 : 2,
        pointBackgroundColor: color.border,
        pointBorderColor: '#fff',
        pointHoverBackgroundColor: '#fff',
        pointHoverBorderColor: color.border,
        pointRadius: isHighlighted ? 6 : 4
      });
    });

    return {
      labels,
      datasets,
      colorIndexes,
      metrics,
      groupAverages,
      data: processedData // Added for context in the tooltip logic
    };
  }, [data, statistics, highlightAthlete, effectiveSelectedAthleteIds, getMetricConfig]);

  // Chart options
  const options: ChartOptions<'radar'> = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      ...config.plugins,
      title: {
        display: true,
        text: config.title,
        font: {
          size: 16,
          weight: 'bold'
        }
      },
      subtitle: {
        display: !!config.subtitle,
        text: config.subtitle
      },
      tooltip: {
        callbacks: {
          title: (context) => {
            return context[0].dataset.label || '';
          },
          label: (context) => {
            const metricIndex = context.dataIndex;
            const metric = radarData?.metrics[metricIndex];
            const rawValue = context.parsed.r;

            if (!metric) return '';

            // Find the actual value for this athlete and metric. Looked up by
            // athleteId (carried on the dataset) rather than display name,
            // since multiple athletes can share a name.
            const athleteId = (context.dataset as { athleteId?: string }).athleteId;
            let actualValue = 0;

            const isAverage = context.dataset.label === 'Group Average';
            if (isAverage) {
              actualValue = radarData?.groupAverages[metricIndex] || 0;
            } else {
              const athlete = radarData?.data.find(a => a.athleteId === athleteId);
              actualValue = athlete?.metrics[metric] || 0;
            }

            const metricConfig = getMetricConfig(metric);
            const unit = metricConfig?.unit || '';
            const label = metricConfig?.label || metric;

            // Format value with dual display for FLY10_TIME
            const formattedValue = metricConfig?.displayFormat === 'duration'
              ? formatMeasurement(actualValue, metricConfig)
              : isFly10Metric(metric)
                ? formatFly10Dual(actualValue, 'time-first', isAverage)
                : `${isAverage ? actualValue.toFixed(2) : formatRecorded(actualValue)}${unit}`;

            return [
              `${label}: ${formattedValue}`,
              `Percentile: ${rawValue.toFixed(0)}%`
            ];
          }
        }
      },
      legend: {
        display: config.showLegend,
        position: 'top' as const
      }
    },
    scales: {
      r: {
        beginAtZero: true,
        min: 0,
        max: 100,
        ticks: {
          stepSize: 20,
          display: !compact,
          callback: (value) => `${value}%`
        },
        pointLabels: {
          font: {
            size: 12
          }
        },
        grid: {
          color: 'rgba(0, 0, 0, 0.1)'
        },
        angleLines: {
          color: 'rgba(0, 0, 0, 0.1)'
        }
      }
    },
    elements: {
      line: {
        borderWidth: 2
      },
      point: {
        hoverRadius: 8
      }
    }
  };

  // With group statistics the axes rank athletes against each other, which needs at least two
  if (statistics && Object.keys(statistics).length > 0 && availableAthletes.length === 1) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        <div className="text-center">
          <div className="text-lg font-medium mb-2">Radar Chart Unavailable</div>
          <div className="text-sm">This comparison needs at least 2 athletes.</div>
        </div>
      </div>
    );
  }

  if (!radarData) {
    // Check if we have data but it doesn't meet radar chart requirements
    if (data && data.length > 0) {
      const isMultiMetric = data.length > 0 && 'metrics' in data[0];

      if (isMultiMetric) {
        const processedData = data as MultiMetricData[];
        const allMetrics = new Set<string>();
        processedData.forEach(athlete => {
          Object.keys(athlete.metrics).forEach(metric => allMetrics.add(metric));
        });

        if (allMetrics.size < 2) {
          return (
            <div className="flex items-center justify-center h-64 text-muted-foreground">
              <div className="text-center">
                <div className="text-lg font-medium mb-2">Radar Chart Unavailable</div>
                <div className="text-sm">
                  Radar charts require at least 2 metrics with data for each athlete.
                </div>
                <div className="text-sm mt-1 text-muted-foreground/80">
                  Currently showing {allMetrics.size} metric{allMetrics.size !== 1 ? 's' : ''}. Try selecting more metrics.
                </div>
              </div>
            </div>
          );
        }
      } else {
        // For ChartDataPoint data, check available metrics
        const chartData = data as unknown as ChartDataPoint[];
        const availableMetrics = new Set(chartData.map(point => point.metric));

        if (availableMetrics.size < 2) {
          return (
            <div className="flex items-center justify-center h-64 text-muted-foreground">
              <div className="text-center">
                <div className="text-lg font-medium mb-2">Radar Chart Unavailable</div>
                <div className="text-sm">
                  Radar charts require at least 2 metrics with data for each athlete.
                </div>
                <div className="text-sm mt-1 text-muted-foreground/80">
                  Currently showing {availableMetrics.size} metric{availableMetrics.size !== 1 ? 's' : ''}. Try selecting more metrics.
                </div>
              </div>
            </div>
          );
        }
      }
    }

    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        <div className="text-center">
          <div className="text-lg font-medium mb-2">Radar Chart Unavailable</div>
          <div className="text-sm">
            Radar charts require at least 2 metrics with data for each athlete.
          </div>
          <div className="text-sm mt-1 text-muted-foreground/80">
            Try selecting more metrics or adjusting your filters.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full">
      {/* Athlete Selector - only show for multi-athlete scenarios */}
      {availableAthletes.length > 1 && !highlightAthlete && (
        <AthleteSelector
          athletes={availableAthletes.map(a => ({ ...a, color: radarData?.colorIndexes.get(a.id) ?? a.color }))}
          athleteToggles={athleteToggles}
          onToggleAthlete={handleToggleAthlete}
          onSelectAll={handleSelectAll}
          onClearAll={handleClearAll}
          maxAthletes={maxAthletes}
          collapsible={true}
          defaultCollapsed={true}
          className="mb-4"
        />
      )}

      <Radar data={radarData} options={options} />

      {/* Performance summary */}
      {!compact && (
        <div className="mt-4 text-sm">
          <div className="text-center text-muted-foreground mb-2">
            Values shown as percentile ranks (0-100%) relative to group
          </div>

          {highlightAthlete && (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 text-center">
              {radarData.metrics.map((metric, index) => {
                const athlete = radarData.data.find(a => a.athleteId === highlightAthlete);
                const value = athlete?.metrics[metric];
                const percentile = athlete?.percentileRanks?.[metric];
                const metricConfig = getMetricConfig(metric);
                const unit = metricConfig?.unit || '';
                const label = metricConfig?.label || metric;

                return (
                  <div key={metric} className="space-y-1">
                    <div className="font-medium text-xs">{label}</div>
                    <div className="text-lg font-bold">
                      {metricConfig?.displayFormat === 'duration' && value != null
                        ? formatMeasurement(value, metricConfig)
                        : <>{value == null ? null : formatRecorded(value)}{unit}</>}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {percentile?.toFixed(0)}th percentile
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default RadarChart;