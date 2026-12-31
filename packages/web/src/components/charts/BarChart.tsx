import React, { useMemo } from 'react';
import type { ChartOptions } from 'chart.js';
import type { AnnotationOptions } from 'chartjs-plugin-annotation';
import { Bar } from 'react-chartjs-2';
import type {
  ChartDataPoint,
  ChartConfiguration,
  StatisticalSummary,
  BenchmarkLine
} from '@shared/analytics-types';
import { isFly10Metric, formatFly10Dual } from '@/utils/fly10-conversion';
import { useMetricConfig } from '@/hooks/use-metric-config';
import { parseColorToRgba } from '@/lib/color-utils';
import { durationAxis } from './utils/durationAxis';
import { formatMeasurement, formatRecorded } from '@shared/duration-format';

// Helper function to get the best performance value based on metric type
function getBestPerformanceValue(
  metric: string,
  values: number[],
  getMetricConfig: (code: string) => { lowerIsBetter: boolean } | null
): number {
  const metricConfig = getMetricConfig(metric);
  // For time-based metrics (lower is better), use min. For performance metrics (higher is better), use max.
  return metricConfig?.lowerIsBetter ? Math.min(...values) : Math.max(...values);
}

// Helper function to get the best performing athlete based on metric type
function getBestPerformingAthlete(
  metric: string,
  athletes: any[],
  values: number[],
  getMetricConfig: (code: string) => { lowerIsBetter: boolean } | null
) {
  const bestValue = getBestPerformanceValue(metric, values, getMetricConfig);
  return athletes.find(a => a.value === bestValue);
}

// Chart.js components are registered globally in lib/chart-setup.ts

interface BarChartProps {
  data: ChartDataPoint[];
  config: ChartConfiguration;
  statistics?: Record<string, StatisticalSummary>;
  highlightAthlete?: string;
  benchmarks?: BenchmarkLine[];
  showBenchmarks?: boolean;
}

export function BarChart({
  data,
  config,
  statistics,
  highlightAthlete,
  benchmarks,
  showBenchmarks = true
}: BarChartProps) {
  const { getMetricConfig } = useMetricConfig();

  // Transform data for bar chart
  const barData = useMemo(() => {
    if (!data || data.length === 0) return null;

    const metrics = Object.keys(statistics || {});
    const primaryMetric = metrics[0];

    if (!primaryMetric) return null;

    // Use the filtered data as-is (backend already provides best measurements per athlete)
    const metricData = data.filter(d => d.metric === primaryMetric);
    const athleteData = metricData.reduce((acc, point) => {
      acc[point.athleteId] = point;
      return acc;
    }, {} as Record<string, ChartDataPoint>);

    const firstMetric = data[0]?.metric;
    const metricConfig = firstMetric ? getMetricConfig(firstMetric) : null;
    // A tracking metric has no better direction, so athletes are listed by name, not ranked
    const isTracking = getMetricConfig(primaryMetric)?.metricType === 'tracking';

    const sortedAthletes = Object.values(athleteData)
      .sort((a, b) => {
        if (isTracking) return a.athleteName.localeCompare(b.athleteName);
        // Sort by best performance (consider lowerIsBetter)
        return metricConfig?.lowerIsBetter
          ? a.value - b.value // Lower is better (ascending)
          : b.value - a.value; // Higher is better (descending)
      });

    // Start with top 25 athletes
    let athletes = sortedAthletes.slice(0, 25);

    // If highlightAthlete exists and not in top 25, include them
    if (highlightAthlete && !athletes.find(a => a.athleteId === highlightAthlete)) {
      const highlightedAthlete = sortedAthletes.find(a => a.athleteId === highlightAthlete);
      if (highlightedAthlete) {
        athletes = athletes.slice(0, 24).concat(highlightedAthlete);
      }
    }

    const labels = athletes.map(athlete => athlete.athleteName);
    const values = athletes.map(athlete => athlete.value);
    
    // Create color array - highlight selected athlete
    const backgroundColors = athletes.map(athlete => 
      athlete.athleteId === highlightAthlete ? 
        'rgba(16, 185, 129, 0.8)' : 'rgba(59, 130, 246, 0.6)'
    );
    
    const borderColors = athletes.map(athlete => 
      athlete.athleteId === highlightAthlete ? 
        'rgba(16, 185, 129, 1)' : 'rgba(59, 130, 246, 1)'
    );

    const metricInfo = getMetricConfig(primaryMetric);
    const durationConfig = metricInfo?.displayFormat === 'duration' ? metricInfo : null;
    // m:ss values carry no unit
    const unit = durationConfig ? '' : metricInfo?.unit || '';
    const label = metricInfo?.label || primaryMetric;
    const isLowerBetter = metricInfo?.lowerIsBetter;

    return {
      labels,
      datasets: [{
        label: label,
        data: values,
        backgroundColor: backgroundColors,
        borderColor: borderColors,
        borderWidth: 2
      }],
      athletes,
      unit,
      durationConfig,
      primaryMetric,
      isLowerBetter,
      isTracking
    };
  }, [data, statistics, highlightAthlete, getMetricConfig]);

  // Generate benchmark annotations for Chart.js annotation plugin
  // For horizontal bar charts, benchmarks are VERTICAL lines (xMin/xMax instead of yMin/yMax)
  const benchmarkAnnotations = useMemo<AnnotationOptions[]>(() => {
    if (!showBenchmarks || !benchmarks || benchmarks.length === 0) {
      return [];
    }

    return benchmarks
      .filter((benchmark) => {
        // Range benchmarks need minValue and maxValue
        if (benchmark.comparisonOperator === 'range') {
          return benchmark.minValue != null && benchmark.maxValue != null;
        }
        // Single-value benchmarks need a value
        return benchmark.value != null;
      })
      .map((benchmark): AnnotationOptions => {
        const defaultColor = 'rgba(255, 99, 132, 0.8)';
        const color = benchmark.color || defaultColor;
        const backgroundColor = parseColorToRgba(color, 0.15);

        // Range benchmark: render as vertical box annotation
        if (benchmark.comparisonOperator === 'range' && benchmark.minValue !== undefined && benchmark.maxValue !== undefined) {
          return {
            type: 'box',
            xMin: benchmark.minValue,
            xMax: benchmark.maxValue,
            backgroundColor,
            borderColor: color,
            borderWidth: 1,
            label: {
              display: true,
              content: `${benchmark.name}: ${benchmark.minValue} - ${benchmark.maxValue}`,
              position: 'start',
              color: color,
              padding: 4,
              font: {
                size: 10
              }
            }
          };
        }

        // Single-value benchmark: render as vertical line annotation
        let borderDash: number[] | undefined;
        if (benchmark.lineStyle === 'dashed') {
          borderDash = [5, 5];
        } else if (benchmark.lineStyle === 'dotted') {
          borderDash = [2, 2];
        }

        const value = benchmark.value as number;
        return {
          type: 'line',
          xMin: value,
          xMax: value,
          borderColor: color,
          borderWidth: 2,
          borderDash,
          label: {
            display: true,
            content: benchmark.name,
            position: 'start',
            backgroundColor: color,
            color: 'white',
            padding: 4,
            font: {
              size: 10
            }
          }
        };
      });
  }, [benchmarks, showBenchmarks]);

  // Chart options
  const options: ChartOptions<'bar'> = {
    responsive: true,
    maintainAspectRatio: false,
    indexAxis: 'y' as const, // Horizontal bars for better athlete name visibility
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
            const athleteIndex = context[0].dataIndex;
            return barData?.athletes[athleteIndex]?.athleteName || '';
          },
          label: (context) => {
            const value = context.parsed.x;
            if (value === null) return '';

            // Format value with dual display for FLY10_TIME
            const formattedValue = barData?.durationConfig
              ? formatMeasurement(value, barData.durationConfig)
              : barData?.primaryMetric && isFly10Metric(barData.primaryMetric)
                ? formatFly10Dual(value, 'time-first')
                : `${formatRecorded(value)}${barData?.unit}`;

            return `${barData?.datasets[0].label}: ${formattedValue}`;
          },
          afterLabel: (context) => {
            const athleteIndex = context.dataIndex;
            const athlete = barData?.athletes[athleteIndex];
            const stats = statistics?.[barData?.primaryMetric || ''];
            
            if (!athlete || !stats) return [];
            if (barData?.isTracking) return [`Team: ${athlete.teamName || 'Independent'}`];

            // Calculate percentile rank
            const allValues = data
              .filter(d => d.metric === barData?.primaryMetric)
              .map(d => d.value)
              .sort((a, b) => barData?.isLowerBetter ? a - b : b - a);

            if (allValues.length === 0) return [];

            const rank = allValues.findIndex(v => v === athlete.value) + 1;
            const percentile = ((allValues.length - rank + 1) / allValues.length) * 100;

            // Add clarifying label for percentile meaning
            const percentileLabel = barData?.isLowerBetter
              ? `${percentile.toFixed(0)}th percentile (faster than ${percentile.toFixed(0)}%)`
              : `${percentile.toFixed(0)}th percentile (better than ${percentile.toFixed(0)}%)`;

            return [
              `Rank: ${rank} of ${allValues.length}`,
              `Performance: ${percentileLabel}`,
              `Team: ${athlete.teamName || 'Independent'}`
            ];
          }
        }
      },
      legend: {
        display: false // Hide legend for single dataset
      },
      annotation: {
        annotations: benchmarkAnnotations.length > 0 ? Object.fromEntries(
          benchmarkAnnotations.map((ann, i) => [`benchmark-${i}`, ann])
        ) : undefined
      }
    },
    scales: {
      x: {
        title: {
          display: true,
          text: `${barData?.datasets[0].label} (${barData?.durationConfig ? 'mm:ss' : barData?.unit})`
        },
        beginAtZero: !barData?.isLowerBetter, // Start from zero unless lower is better
        ...(barData?.durationConfig ? durationAxis(barData.durationConfig) : {})
      },
      y: {
        title: {
          display: true,
          text: 'Athletes'
        },
        ticks: {
          font: {
            size: 11
          }
        }
      }
    },
    elements: {
      bar: {
        borderRadius: 4
      }
    }
  };

  const show = (value: number) =>
    barData?.durationConfig ? formatMeasurement(value, barData.durationConfig) : `${value.toFixed(2)}${barData?.unit}`;
  const showRecorded = (value: number) => (barData?.durationConfig ? show(value) : `${formatRecorded(value)}${barData?.unit}`);

  if (!barData) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        No data available for bar chart
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col overflow-hidden">
      {/* Chart canvas takes whatever space remains after the footer below —
          not 100% of the container — so the footer can't get pushed past the
          container's bounds and bleed into whatever renders after this
          component (matches BoxPlotChart's containment pattern). */}
      <div className="flex-1 min-h-0">
        <Bar data={barData} options={options} />
      </div>

      {/* Performance indicators */}
      <div className={`shrink-0 mt-4 grid ${barData.isTracking ? 'grid-cols-2' : 'grid-cols-3'} gap-4 text-sm text-center`}>
        {!barData.isTracking && (
        <div>
          <div className="font-medium">Best Performance</div>
          <div className="text-lg font-bold text-green-600">
            {showRecorded(getBestPerformanceValue(barData.primaryMetric, barData.datasets[0].data, getMetricConfig))}
          </div>
          <div className="text-xs text-muted-foreground">
            {getBestPerformingAthlete(barData.primaryMetric, barData.athletes, barData.datasets[0].data, getMetricConfig)?.athleteName}
          </div>
        </div>
        )}

        <div>
          <div className="font-medium">Average</div>
          <div className="text-lg font-bold text-blue-600">
            {show(barData.datasets[0].data.reduce((a, b) => a + b, 0) / barData.datasets[0].data.length)}
          </div>
          <div className="text-xs text-muted-foreground">
            {barData.isTracking ? 'Athletes shown' : 'Top 25 athletes'}
          </div>
        </div>

        <div>
          <div className="font-medium">Range</div>
          <div className="text-lg font-bold text-gray-600">
            {show(Math.max(...barData.datasets[0].data) - Math.min(...barData.datasets[0].data))}
          </div>
          <div className="text-xs text-muted-foreground">
            Max - Min
          </div>
        </div>
      </div>
    </div>
  );
}

export default BarChart;