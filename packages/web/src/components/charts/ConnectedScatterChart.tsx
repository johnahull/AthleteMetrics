import React, { useMemo, useState } from 'react';
import { toCalendarDate } from '@/utils/date-utils';
import {
  Chart as ChartJS,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  ChartOptions,
  ScatterController,
  LineController,
  Filler
} from 'chart.js';
import annotationPlugin from 'chartjs-plugin-annotation';
import type { AnnotationOptions } from 'chartjs-plugin-annotation';
import { Scatter } from 'react-chartjs-2';
import type {
  TrendData,
  ChartConfiguration,
  StatisticalSummary,
  MetricType
} from '@shared/analytics-types';
import { useMetricConfig } from '@/hooks/use-metric-config';
import { getPerformanceQuadrantLabels as getTrackingQuadrantLabels } from '@/utils/chart-calculations';
import { durationAxis } from './utils/durationAxis';
import { formatMeasurement } from '@shared/duration-format';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { AthleteSelector } from './components/AthleteSelector';
import { getAthleteColor, getAthleteColorIndexes } from '@/utils/chart-constants';
import { useAthleteSelection } from '@/hooks/useAthleteSelection';
import {
  parseValue,
  compareDatesByDay,
  safeArrayAccess,
  getFirstObjectValue,
  hasValue,
  hasDate,
  safeDate
} from '@/utils/data-safety';
import { CHART_CONFIG } from '@/constants/chart-config';
import { isFly10Metric, formatFly10Dual } from '@/utils/fly10-conversion';

// Type definitions for chart data
interface ScatterPoint {
  x: number;
  y: number;
  date: unknown;
  isPersonalBest: boolean;
}

// Chart.js data point (simplified for Chart.js)
interface ChartDataPoint {
  x: number;
  y: number;
  isPersonalBest?: boolean;
}

interface AthleteMetrics {
  [metric: string]: Array<{ value: unknown; date: unknown; isPersonalBest?: boolean }>;
}

interface AthleteData {
  athleteId: string;
  athleteName: string;
  metrics: AthleteMetrics;
}

// Register Chart.js components

// Constants for quadrant calculations
const QUADRANT_PADDING_RATIO = 0.1; // 10% padding around data bounds
const FALLBACK_PADDING_BASE = 1; // Base fallback padding when data range is zero

// Shared quadrant color mapping to eliminate duplication
const QUADRANT_COLOR_MAP = {
  chart: {
    green: CHART_CONFIG.COLORS.QUADRANTS.ELITE,
    yellow: CHART_CONFIG.COLORS.QUADRANTS.GOOD,
    orange: CHART_CONFIG.COLORS.QUADRANTS.GOOD,
    red: CHART_CONFIG.COLORS.QUADRANTS.NEEDS_WORK
  },
  legend: {
    green: { bg: CHART_CONFIG.COLORS.QUADRANTS.ELITE, border: 'rgba(16, 185, 129, 0.3)' },
    yellow: { bg: CHART_CONFIG.COLORS.QUADRANTS.GOOD, border: 'rgba(245, 158, 11, 0.3)' },
    orange: { bg: CHART_CONFIG.COLORS.QUADRANTS.GOOD, border: 'rgba(245, 158, 11, 0.3)' },
    red: { bg: CHART_CONFIG.COLORS.QUADRANTS.NEEDS_WORK, border: 'rgba(239, 68, 68, 0.3)' }
  }
};

interface ConnectedScatterChartProps {
  data: TrendData[];
  config: ChartConfiguration;
  statistics?: Record<string, StatisticalSummary>;
  highlightAthlete?: string;
  selectedAthleteIds?: string[];
  onAthleteSelectionChange?: (athleteIds: string[]) => void;
  maxAthletes?: number;
}

// Performance quadrant labels based on metric types
function getPerformanceQuadrantLabels(xMetric: string, yMetric: string, getMetricConfig: (code: string) => { label: string; unit: string; lowerIsBetter: boolean; metricType?: MetricType; category?: string } | null) {
  const xConfig = getMetricConfig(xMetric);
  const yConfig = getMetricConfig(yMetric);

  const xLowerIsBetter = xConfig?.lowerIsBetter || false;
  const yLowerIsBetter = yConfig?.lowerIsBetter || false;

  // Get clean metric names (remove common suffixes)
  const xName = xConfig?.label.replace(/ (Time|Test|Jump|Dash|Index)$/, '') || xMetric;
  const yName = yConfig?.label.replace(/ (Time|Test|Jump|Dash|Index)$/, '') || yMetric;

  // A tracking axis has no better direction: neutral High/Low labels (names stand in for the codes)
  if (xConfig?.metricType === 'tracking' || yConfig?.metricType === 'tracking') {
    return getTrackingQuadrantLabels(xName, yName, xConfig?.metricType, yConfig?.metricType);
  }

  // Generate contextual descriptions based on metric combination
  const getDescriptions = () => {
    // Speed vs Power combinations
    if ((xMetric.includes('DASH') || xMetric.includes('FLY')) && yMetric.includes('VERTICAL')) {
      return { elite: 'Fast + Explosive', xGood: 'Strong Speed', yGood: 'Strong Power', development: 'Needs Speed & Power' };
    }
    if ((yMetric.includes('DASH') || yMetric.includes('FLY')) && xMetric.includes('VERTICAL')) {
      return { elite: 'Explosive + Fast', xGood: 'Strong Power', yGood: 'Strong Speed', development: 'Needs Power & Speed' };
    }

    // Speed vs Agility combinations
    if ((xMetric.includes('DASH') || xMetric.includes('FLY')) && (yMetric.includes('AGILITY') || yMetric.includes('T_TEST'))) {
      return { elite: 'Fast + Agile', xGood: 'Strong Speed', yGood: 'Strong Agility', development: 'Needs Speed & Agility' };
    }
    if ((yMetric.includes('DASH') || yMetric.includes('FLY')) && (xMetric.includes('AGILITY') || xMetric.includes('T_TEST'))) {
      return { elite: 'Agile + Fast', xGood: 'Strong Agility', yGood: 'Strong Speed', development: 'Needs Agility & Speed' };
    }

    // Power vs Agility combinations
    if (xMetric.includes('VERTICAL') && (yMetric.includes('AGILITY') || yMetric.includes('T_TEST'))) {
      return { elite: 'Explosive + Agile', xGood: 'Strong Power', yGood: 'Strong Agility', development: 'Needs Power & Agility' };
    }
    if (yMetric.includes('VERTICAL') && (xMetric.includes('AGILITY') || xMetric.includes('T_TEST'))) {
      return { elite: 'Agile + Explosive', xGood: 'Strong Agility', yGood: 'Strong Power', development: 'Needs Agility & Power' };
    }

    // Agility vs Agility combinations
    if ((xMetric.includes('AGILITY') || xMetric.includes('T_TEST')) && (yMetric.includes('AGILITY') || yMetric.includes('T_TEST'))) {
      return { elite: 'Multi-Directional Elite', xGood: `Strong ${xName}`, yGood: `Strong ${yName}`, development: 'Needs Agility Work' };
    }

    // Speed vs Speed combinations
    if ((xMetric.includes('DASH') || xMetric.includes('FLY')) && (yMetric.includes('DASH') || yMetric.includes('FLY'))) {
      return { elite: 'Speed Elite', xGood: `Strong ${xName}`, yGood: `Strong ${yName}`, development: 'Needs Speed Work' };
    }

    // RSI combinations
    if (xMetric.includes('RSI') || yMetric.includes('RSI')) {
      const nonRSI = xMetric.includes('RSI') ? yName : xName;
      return { elite: `Reactive + ${nonRSI} Elite`, xGood: `Strong ${xName}`, yGood: `Strong ${yName}`, development: `Needs ${xName} & ${yName}` };
    }

    // Default generic descriptions with metric names
    return { elite: `${xName} + ${yName} Elite`, xGood: `Strong ${xName}`, yGood: `Strong ${yName}`, development: `Needs ${xName} & ${yName}` };
  };

  const descriptions = getDescriptions();

  if (!xLowerIsBetter && !yLowerIsBetter) {
    // Both higher is better (e.g., vertical jump vs RSI)
    return {
      topRight: { label: descriptions.elite, color: 'green' },
      topLeft: { label: descriptions.yGood, color: 'yellow' },
      bottomRight: { label: descriptions.xGood, color: 'yellow' },
      bottomLeft: { label: descriptions.development, color: 'red' }
    };
  } else if (xLowerIsBetter && !yLowerIsBetter) {
    // X lower is better, Y higher is better (e.g., 40-yard dash vs vertical jump)
    return {
      topLeft: { label: descriptions.elite, color: 'green' },
      topRight: { label: descriptions.yGood, color: 'yellow' },
      bottomLeft: { label: descriptions.xGood, color: 'yellow' },
      bottomRight: { label: descriptions.development, color: 'red' }
    };
  } else if (!xLowerIsBetter && yLowerIsBetter) {
    // X higher is better, Y lower is better (e.g., vertical jump vs 40-yard dash)
    return {
      bottomRight: { label: descriptions.elite, color: 'green' },
      bottomLeft: { label: descriptions.yGood, color: 'yellow' },
      topRight: { label: descriptions.xGood, color: 'yellow' },
      topLeft: { label: descriptions.development, color: 'red' }
    };
  } else {
    // Both lower is better (e.g., 40-yard dash vs agility time)
    return {
      bottomLeft: { label: descriptions.elite, color: 'green' },
      bottomRight: { label: descriptions.yGood, color: 'yellow' },
      topLeft: { label: descriptions.xGood, color: 'yellow' },
      topRight: { label: descriptions.development, color: 'red' }
    };
  }
}

export const ConnectedScatterChart = React.memo(function ConnectedScatterChart({
  data,
  config,
  statistics,
  highlightAthlete,
  selectedAthleteIds,
  onAthleteSelectionChange,
  maxAthletes = 10
}: ConnectedScatterChartProps) {
  const { getMetricConfig } = useMetricConfig();
  const [showGroupAverage, setShowGroupAverage] = useState(true);
  // An average of one athlete is not a group comparison
  const hasGroup = new Set(data?.map(trend => trend.athleteId)).size > 1;
  const [showQuadrants, setShowQuadrants] = useState(true);

  // Get all available athletes
  const allAthletes = useMemo(() => {
    if (!data || data.length === 0) return [];

    const uniqueAthletes = Array.from(new Set(data.map(trend => trend.athleteId)))
      .map(athleteId => {
        const trend = data.find(t => t.athleteId === athleteId);
        return trend ? {
          id: athleteId,
          name: trend.athleteName
        } : null;
      })
      .filter(Boolean) as Array<{ id: string; name: string }>;

    return uniqueAthletes.map((athlete, index) => ({
      ...athlete,
      color: index
    }));
  }, [data]);

  // Use athlete selection hook
  const {
    athleteToggles,
    handleToggleAthlete,
    handleSelectAll,
    handleClearAll
  } = useAthleteSelection({
    athletes: allAthletes,
    selectedAthleteIds,
    onAthleteSelectionChange,
    maxAthletes
  });

  // Get effective selection
  const effectiveSelectedIds = selectedAthleteIds ||
    Object.keys(athleteToggles).filter(id => athleteToggles[id]);

  // Transform trend data for connected scatter plot
  const scatterData = useMemo(() => {
    if (!data || data.length === 0) return null;

    // Get unique metrics
    const metrics = Array.from(new Set(data.map(trend => trend.metric)));
    if (metrics.length < 2) return null;

    const [xMetric, yMetric] = metrics;

    // Filter based on highlighted athlete or selection
    const trendsToShow = highlightAthlete
      ? data.filter(trend => trend.athleteId === highlightAthlete)
      : data.filter(trend => effectiveSelectedIds.includes(trend.athleteId) && athleteToggles[trend.athleteId]);

    if (trendsToShow.length === 0) return null;

    // Group trends by athlete
    const athleteTrends = trendsToShow.reduce((acc, trend) => {
      if (!acc[trend.athleteId]) {
        acc[trend.athleteId] = {
          athleteId: trend.athleteId,
          athleteName: trend.athleteName,
          metrics: {}
        };
      }
      acc[trend.athleteId].metrics[trend.metric] = trend.data;
      return acc;
    }, {} as Record<string, AthleteData>);

    const colorIndexes = getAthleteColorIndexes(
      allAthletes.map(a => a.id),
      Object.keys(athleteTrends)
    );

    const datasets = Object.values(athleteTrends).map((athlete: AthleteData) => {
      const xData = athlete.metrics[xMetric] || [];
      const yData = athlete.metrics[yMetric] || [];

      // Create connected points by matching dates
      const connectedPoints = xData
        .map((xPoint: unknown) => {
          if (!hasValue(xPoint) || !hasDate(xPoint)) return null;

          const yPoint = yData.find((y: unknown) => {
            if (!hasDate(y)) return false;
            return compareDatesByDay(y.date, xPoint.date);
          });

          if (!yPoint || !hasValue(yPoint)) return null;

          return {
            // Safely convert values to numbers
            x: parseValue(xPoint.value),
            y: parseValue(yPoint.value),
            date: xPoint.date,
            isPersonalBest: Boolean((xPoint as any).isPersonalBest || (yPoint as any).isPersonalBest)
          };
        })
        .filter((point: ScatterPoint | null): point is ScatterPoint => point !== null)
        .sort((a: ScatterPoint, b: ScatterPoint) => {
          const dateA = safeDate(a.date);
          const dateB = safeDate(b.date);

          if (!dateA || !dateB) return 0;
          return dateA.getTime() - dateB.getTime();
        });

      const color = getAthleteColor(colorIndexes.get(athlete.athleteId) ?? 0);
      const isHighlighted = athlete.athleteId === highlightAthlete;

      return {
        label: athlete.athleteName,
        data: connectedPoints.map((point): ChartDataPoint => ({
          x: point.x,
          y: point.y,
          isPersonalBest: point.isPersonalBest
        })),
        backgroundColor: color.replace('1)', '0.6)'),
        borderColor: color,
        borderWidth: isHighlighted ? 3 : 2,
        pointRadius: isHighlighted ? 6 : 4,
        pointHoverRadius: isHighlighted ? 10 : 8,
        pointBackgroundColor: (context: any) => {
          const point = context.raw;
          return point?.isPersonalBest ? 'rgba(255, 215, 0, 1)' : color;
        },
        pointBorderColor: '#fff',
        pointBorderWidth: 2,
        showLine: true,
        fill: false,
        tension: 0.1
      };
    });

    // Add group averages if statistics available and enabled
    if (hasGroup && showGroupAverage && statistics && statistics[xMetric]?.mean && statistics[yMetric]?.mean) {
      datasets.push({
        label: 'Group Average',
        data: [{
          x: statistics[xMetric].mean,
          y: statistics[yMetric].mean
        }],
        backgroundColor: 'rgba(156, 163, 175, 1)',
        borderColor: 'rgba(156, 163, 175, 1)',
        borderWidth: 3,
        pointRadius: 8,
        pointHoverRadius: 10,
        pointBackgroundColor: () => 'rgba(156, 163, 175, 1)',
        pointBorderColor: 'rgba(156, 163, 175, 1)',
        pointBorderWidth: 2,
        showLine: false,
        fill: false,
        tension: 0
      });
    }

    const xUnit = getMetricConfig(xMetric)?.unit || '';
    const yUnit = getMetricConfig(yMetric)?.unit || '';
    const xLabel = getMetricConfig(xMetric)?.label || xMetric;
    const yLabel = getMetricConfig(yMetric)?.label || yMetric;

    return {
      datasets,
      colorIndexes,
      xMetric,
      yMetric,
      xUnit,
      yUnit,
      xLabel,
      yLabel,
      athleteTrends
    };
  }, [data, statistics, highlightAthlete, effectiveSelectedIds, athleteToggles, showGroupAverage]);

  // Chart options
  // Duration (mm:ss) axes: m:ss ticks and tooltip values
  const [xDuration, yDuration] = useMemo(
    () =>
      [scatterData?.xMetric, scatterData?.yMetric].map((code) => {
        const metricConfig = code ? getMetricConfig(code) : null;
        return metricConfig?.displayFormat === 'duration' ? metricConfig : null;
      }),
    [scatterData?.xMetric, scatterData?.yMetric, getMetricConfig],
  );

  const options: ChartOptions<'scatter'> = useMemo(() => ({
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
            const point = context[0].raw as any;
            const datasetLabel = context[0].dataset.label;
            
            if (datasetLabel === 'Group Average') {
              return 'Group Average';
            }
            
            const day = toCalendarDate(point.date)?.toLocaleDateString();
            return day ? `${datasetLabel} - ${day}` : datasetLabel;
          },
          label: (context) => {
            const point = context.raw as any;

            // Format x value with dual display for FLY10_TIME
            let xDisplay = `${point.x?.toFixed(2)}${scatterData?.xUnit}`;
            if (scatterData?.xMetric && isFly10Metric(scatterData.xMetric) && point.x) {
              xDisplay = formatFly10Dual(point.x, 'time-first');
            }

            // Format y value with dual display for FLY10_TIME
            let yDisplay = `${point.y?.toFixed(2)}${scatterData?.yUnit}`;
            if (scatterData?.yMetric && isFly10Metric(scatterData.yMetric) && point.y) {
              yDisplay = formatFly10Dual(point.y, 'time-first');
            }
            if (xDuration && point.x != null) xDisplay = formatMeasurement(point.x, xDuration);
            if (yDuration && point.y != null) yDisplay = formatMeasurement(point.y, yDuration);

            return [
              `${scatterData?.xLabel}: ${xDisplay}`,
              `${scatterData?.yLabel}: ${yDisplay}`
            ];
          },
          afterLabel: (context) => {
            const point = context.raw as any;
            const labels = [];
            
            if (point.isPersonalBest) {
              labels.push('🏆 Personal Best!');
            }
            
            const day = toCalendarDate(point.date)?.toLocaleDateString();
            if (day) {
              labels.push(`Date: ${day}`);
            }
            
            return labels;
          }
        }
      },
      legend: {
        display: config.showLegend,
        position: 'top' as const
      },
      annotation: showQuadrants && scatterData ? {
        annotations: (() => {
          // Early return for empty datasets
          if (!scatterData?.datasets?.length) {
            return {};
          }

          const xMean = statistics?.[scatterData.xMetric]?.mean || 0;
          const yMean = statistics?.[scatterData.yMetric]?.mean || 0;
          const labels = getPerformanceQuadrantLabels(scatterData.xMetric, scatterData.yMetric, getMetricConfig);

          // Calculate chart bounds for full background coverage
          const allPoints = scatterData.datasets.map((dataset: any) => dataset.data).flat();
          const xValues = allPoints.map((p: any) => p.x).filter((x: number) => !isNaN(x));
          const yValues = allPoints.map((p: any) => p.y).filter((y: number) => !isNaN(y));

          // Safety check for empty arrays
          if (xValues.length === 0 || yValues.length === 0) {
            return {};
          }

          const xRange = Math.max(...xValues) - Math.min(...xValues);
          const yRange = Math.max(...yValues) - Math.min(...yValues);
          const xPadding = xRange > 0 ? xRange * QUADRANT_PADDING_RATIO : FALLBACK_PADDING_BASE;
          const yPadding = yRange > 0 ? yRange * QUADRANT_PADDING_RATIO : FALLBACK_PADDING_BASE;

          const xMin = Math.min(...xValues) - xPadding;
          const xMax = Math.max(...xValues) + xPadding;
          const yMin = Math.min(...yValues) - yPadding;
          const yMax = Math.max(...yValues) + yPadding;

          return {
            // Top Right Quadrant
            topRight: {
              type: 'box' as const,
              xMin: xMean,
              xMax: xMax,
              yMin: yMean,
              yMax: yMax,
              backgroundColor: QUADRANT_COLOR_MAP.chart[labels.topRight.color as keyof typeof QUADRANT_COLOR_MAP.chart],
              borderWidth: 0,
              z: 0
            },
            // Top Left Quadrant
            topLeft: {
              type: 'box' as const,
              xMin: xMin,
              xMax: xMean,
              yMin: yMean,
              yMax: yMax,
              backgroundColor: QUADRANT_COLOR_MAP.chart[labels.topLeft.color as keyof typeof QUADRANT_COLOR_MAP.chart],
              borderWidth: 0,
              z: 0
            },
            // Bottom Right Quadrant
            bottomRight: {
              type: 'box' as const,
              xMin: xMean,
              xMax: xMax,
              yMin: yMin,
              yMax: yMean,
              backgroundColor: QUADRANT_COLOR_MAP.chart[labels.bottomRight.color as keyof typeof QUADRANT_COLOR_MAP.chart],
              borderWidth: 0,
              z: 0
            },
            // Bottom Left Quadrant
            bottomLeft: {
              type: 'box' as const,
              xMin: xMin,
              xMax: xMean,
              yMin: yMin,
              yMax: yMean,
              backgroundColor: QUADRANT_COLOR_MAP.chart[labels.bottomLeft.color as keyof typeof QUADRANT_COLOR_MAP.chart],
              borderWidth: 0,
              z: 0
            },
            // Vertical line at x mean
            xMeanLine: {
              type: 'line' as const,
              xMin: xMean,
              xMax: xMean,
              yMin: yMin,
              yMax: yMax,
              borderColor: 'rgba(156, 163, 175, 0.5)',
              borderWidth: 2,
              borderDash: [5, 5],
              z: 1
            },
            // Horizontal line at y mean
            yMeanLine: {
              type: 'line' as const,
              xMin: xMin,
              xMax: xMax,
              yMin: yMean,
              yMax: yMean,
              borderColor: 'rgba(156, 163, 175, 0.5)',
              borderWidth: 2,
              borderDash: [5, 5],
              z: 1
            }
          };
        })()
      } : undefined
    },
    scales: {
      x: {
        type: 'linear',
        position: 'bottom',
        title: {
          display: true,
          text: scatterData?.xMetric && isFly10Metric(scatterData.xMetric)
            ? `${scatterData?.xLabel} (s / mph)`
            : `${scatterData?.xLabel} (${xDuration ? 'mm:ss' : scatterData?.xUnit})`
        },
        grid: {
          display: true
        },
        ...(xDuration ? durationAxis(xDuration) : {})
      },
      y: {
        type: 'linear',
        title: {
          display: true,
          text: scatterData?.yMetric && isFly10Metric(scatterData.yMetric)
            ? `${scatterData?.yLabel} (s / mph)`
            : `${scatterData?.yLabel} (${yDuration ? 'mm:ss' : scatterData?.yUnit})`
        },
        grid: {
          display: true
        },
        ...(yDuration ? durationAxis(yDuration) : {})
      }
    },
    elements: {
      point: {
        hoverRadius: 10
      },
      line: {
        tension: 0.1
      }
    },
    interaction: {
      intersect: false,
      mode: 'point'
    }
  }), [scatterData, config, showQuadrants, statistics, xDuration, yDuration]);

  if (!scatterData) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        No trend data available for connected scatter plot (requires 2+ metrics with time series data)
      </div>
    );
  }

  return (
    <div className="w-full h-full">
      {/* Athlete Selector - Only show when not in highlight mode */}
      {!highlightAthlete && allAthletes.length > 0 && (
        <>
          <AthleteSelector
            athletes={allAthletes.map(a => ({ ...a, color: scatterData?.colorIndexes.get(a.id) ?? a.color }))}
            athleteToggles={athleteToggles}
            onToggleAthlete={handleToggleAthlete}
            onSelectAll={handleSelectAll}
            onClearAll={handleClearAll}
            maxAthletes={maxAthletes}
            showGroupAverage={hasGroup ? showGroupAverage : undefined}
            onToggleGroupAverage={hasGroup ? setShowGroupAverage : undefined}
            collapsible={true}
            defaultCollapsed={true}
            className="mb-4"
          />

          {/* Additional Controls */}
          <div className="mb-4 p-3 bg-gray-50 rounded-lg border">
            <div className="flex items-center justify-between">
              <Label htmlFor="quadrants" className="text-sm font-medium">Performance Quadrants</Label>
              <Switch
                id="quadrants"
                checked={showQuadrants}
                onCheckedChange={setShowQuadrants}
              />
            </div>
          </div>
        </>
      )}

      <Scatter data={scatterData} options={options} />

      {/* Quadrant Legend */}
      {showQuadrants && scatterData && (() => {
        const labels = getPerformanceQuadrantLabels(scatterData.xMetric, scatterData.yMetric, getMetricConfig);

        const quadrantLegend = [
          {
            label: labels.topRight.label,
            color: labels.topRight.color,
            position: 'Top Right',
            ...QUADRANT_COLOR_MAP.legend[labels.topRight.color as keyof typeof QUADRANT_COLOR_MAP.legend]
          },
          {
            label: labels.topLeft.label,
            color: labels.topLeft.color,
            position: 'Top Left',
            ...QUADRANT_COLOR_MAP.legend[labels.topLeft.color as keyof typeof QUADRANT_COLOR_MAP.legend]
          },
          {
            label: labels.bottomRight.label,
            color: labels.bottomRight.color,
            position: 'Bottom Right',
            ...QUADRANT_COLOR_MAP.legend[labels.bottomRight.color as keyof typeof QUADRANT_COLOR_MAP.legend]
          },
          {
            label: labels.bottomLeft.label,
            color: labels.bottomLeft.color,
            position: 'Bottom Left',
            ...QUADRANT_COLOR_MAP.legend[labels.bottomLeft.color as keyof typeof QUADRANT_COLOR_MAP.legend]
          }
        ];

        return (
          <div
            className="bg-gray-50 dark:bg-gray-800/50 rounded-lg p-4 border border-gray-200 dark:border-gray-700 mt-4"
            role="region"
            aria-labelledby="quadrant-legend-title"
          >
            <h4 id="quadrant-legend-title" className="text-sm font-medium text-gray-900 dark:text-gray-100 mb-3">
              Performance Quadrants
            </h4>
            <div className="grid grid-cols-2 gap-3 text-xs" role="list">
              {quadrantLegend.map((item, index) => (
                <div key={index} className="flex items-center gap-x-2" role="listitem">
                  <div
                    className="w-4 h-4 rounded border-2 shrink-0"
                    style={{
                      backgroundColor: item.bg,
                      borderColor: item.border
                    }}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-gray-900 dark:text-gray-100 truncate">
                      {item.label}
                    </div>
                    <div className="text-gray-500 dark:text-gray-400">
                      {item.position}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 text-xs text-gray-500 dark:text-gray-400">
              Quadrants are based on the mean values of {scatterData?.xLabel} and {scatterData?.yLabel}
            </div>
          </div>
        );
      })()}

      {/* Progress indicators */}
      {highlightAthlete && (
        <div className="mt-4 text-sm">
          <div className="text-center text-muted-foreground mb-2">
            Connected points show performance progression over time
          </div>
          
          <div className="grid grid-cols-2 gap-4 text-center">
            <div>
              <div className="font-medium">Trajectory</div>
              <div className="text-lg font-bold text-blue-600">
                {/* Calculate overall improvement direction */}
                {(() => {
                  const athleteData = getFirstObjectValue(scatterData.athleteTrends);
                  if (!athleteData || !athleteData.metrics) return 'N/A';

                  const xData = athleteData.metrics[scatterData.xMetric] || [];
                  const yData = athleteData.metrics[scatterData.yMetric] || [];

                  if (xData.length < 2 || yData.length < 2) return 'N/A';

                  // Safely access array elements and convert values
                  const xLastPoint = safeArrayAccess(xData, xData.length - 1);
                  const xFirstPoint = safeArrayAccess(xData, 0);
                  const yLastPoint = safeArrayAccess(yData, yData.length - 1);
                  const yFirstPoint = safeArrayAccess(yData, 0);

                  if (!xLastPoint || !xFirstPoint || !yLastPoint || !yFirstPoint) return 'N/A';
                  if (!hasValue(xLastPoint) || !hasValue(xFirstPoint) || !hasValue(yLastPoint) || !hasValue(yFirstPoint)) return 'N/A';

                  const xLastValue = parseValue(xLastPoint.value);
                  const xFirstValue = parseValue(xFirstPoint.value);
                  const yLastValue = parseValue(yLastPoint.value);
                  const yFirstValue = parseValue(yFirstPoint.value);

                  const xImprovement = xLastValue - xFirstValue;
                  const yImprovement = yLastValue - yFirstValue;
                  
                  const xBetter = getMetricConfig(scatterData.xMetric)?.lowerIsBetter ? 
                    xImprovement < 0 : xImprovement > 0;
                  const yBetter = getMetricConfig(scatterData.yMetric)?.lowerIsBetter ? 
                    yImprovement < 0 : yImprovement > 0;
                  
                  if (xBetter && yBetter) return '↗️ Improving Both';
                  if (xBetter || yBetter) return '↕️ Mixed Progress';
                  return '↘️ Needs Focus';
                })()}
              </div>
            </div>
            
            <div>
              <div className="font-medium">Personal Bests</div>
              <div className="text-lg font-bold text-yellow-600">
                {/* Count personal bests in the data */}
                {(() => {
                  const pbCount = scatterData.datasets[0]?.data?.filter((point: any) => 
                    point.isPersonalBest
                  ).length || 0;
                  
                  return `${pbCount} 🏆`;
                })()}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}, (prevProps, nextProps) => {
  // Helper function for shallow array comparison
  const arraysEqual = (a?: string[], b?: string[]) => {
    if (a === b) return true;
    if (!a || !b) return false;
    if (a.length !== b.length) return false;
    return a.every((val, idx) => val === b[idx]);
  };

  // Optimize re-renders by comparing critical props
  return (
    prevProps.data === nextProps.data &&
    prevProps.config === nextProps.config &&
    prevProps.statistics === nextProps.statistics &&
    prevProps.highlightAthlete === nextProps.highlightAthlete &&
    arraysEqual(prevProps.selectedAthleteIds, nextProps.selectedAthleteIds) &&
    prevProps.maxAthletes === nextProps.maxAthletes &&
    prevProps.onAthleteSelectionChange === nextProps.onAthleteSelectionChange
  );
});

export default ConnectedScatterChart;