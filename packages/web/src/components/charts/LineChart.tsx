import React, { useMemo, useState, useRef } from 'react';
import { toCalendarDate } from '@/utils/date-utils';
import type { ChartOptions } from 'chart.js';
import type { AnnotationOptions } from 'chartjs-plugin-annotation';
import { Line } from 'react-chartjs-2';
import type {
  TrendData,
  ChartConfiguration,
  StatisticalSummary,
  BenchmarkLine
} from '@shared/analytics-types';
import { useMetricConfig } from '@/hooks/use-metric-config';
import { useMetricLabels } from '@/hooks/use-metric-labels';
import { isFly10Metric, formatFly10Dual } from '@/utils/fly10-conversion';
import { parseColorToRgba } from '@/lib/color-utils';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { ChevronUpIcon, ChevronDownIcon } from 'lucide-react';
import { getAthleteColor } from '@/utils/chart-constants';
import { durationAxis } from './utils/durationAxis';
import { formatMeasurement } from '@shared/duration-format';
import { isLowerBetterType } from '@shared/analytics-types';

// Chart.js components are registered globally in lib/chart-setup.ts

interface LineChartProps {
  data: TrendData[];
  config: ChartConfiguration;
  statistics?: Record<string, StatisticalSummary>;
  highlightAthlete?: string;
  selectedAthleteIds?: string[];
  onAthleteSelectionChange?: (athleteIds: string[]) => void;
  maxAthletes?: number;
  benchmarks?: BenchmarkLine[];
  showBenchmarks?: boolean;
}

export function LineChart({
  data,
  config,
  statistics,
  highlightAthlete,
  selectedAthleteIds,
  onAthleteSelectionChange,
  maxAthletes = 10,
  benchmarks,
  showBenchmarks = true
}: LineChartProps) {
  const { getMetricConfig } = useMetricConfig();
  const { getLabel } = useMetricLabels();

  // State for athlete visibility toggles
  const [athleteToggles, setAthleteToggles] = useState<Record<string, boolean>>({});
  const [showGroupAverage, setShowGroupAverage] = useState(true);
  // An average of one athlete is not a group comparison
  const hasGroup = new Set(data?.map(trend => trend.athleteId)).size > 1;
  const [isSelectionExpanded, setIsSelectionExpanded] = useState(false);

  // Smart default selection for athletes when not controlled by parent
  const [internalSelectedIds, setInternalSelectedIds] = useState<string[]>([]);

  // Use external selection if provided, otherwise use internal state
  const effectiveSelectedIds = selectedAthleteIds || internalSelectedIds;
  const handleSelectionChange = onAthleteSelectionChange || setInternalSelectedIds;

  // Get all available athletes sorted by performance
  const allAthletes = useMemo(() => {
    if (!data || data.length === 0) return [];

    // Sort athletes by performance for smart defaults
    const metric = data[0]?.metric;
    const metricType = getMetricConfig(metric)?.metricType;
    const lowerIsBetter = isLowerBetterType(metric, metricType);

    const sortedData = [...data].sort((a, b) => {
      // A tracking metric has no better direction, so the default pick goes by name
      if (metricType === 'tracking') return a.athleteName.localeCompare(b.athleteName);
      const aValues = a.data.map(point => point.value);
      const bValues = b.data.map(point => point.value);
      const aBest = lowerIsBetter ? Math.min(...aValues) : Math.max(...aValues);
      const bBest = lowerIsBetter ? Math.min(...bValues) : Math.max(...bValues);

      return lowerIsBetter ? aBest - bBest : bBest - aBest;
    });

    return sortedData.map((trend, index) => ({
      id: trend.athleteId,
      name: trend.athleteName,
      color: index
    }));
  }, [data, getMetricConfig]);

  // Initialize smart default selection when data changes and no external selection
  React.useEffect(() => {
    if (!selectedAthleteIds && allAthletes.length > 0 && effectiveSelectedIds.length === 0) {
      // Auto-select top performers up to maxAthletes
      const defaultIds = allAthletes.slice(0, Math.min(maxAthletes, allAthletes.length)).map(a => a.id);
      setInternalSelectedIds(defaultIds);
    }
  }, [allAthletes, maxAthletes, selectedAthleteIds, effectiveSelectedIds.length]);

  // Get athletes that should be displayed on chart (filtered by selection)
  const displayedAthletes = useMemo(() => {
    if (effectiveSelectedIds.length > 0) {
      // Use selected athletes in selection order
      return effectiveSelectedIds.map((id, index) => {
        const athlete = allAthletes.find(a => a.id === id);
        return athlete ? { ...athlete, color: index } : null;
      }).filter(Boolean) as Array<{ id: string; name: string; color: number }>;
    } else {
      // Fallback to first N athletes for backwards compatibility
      return allAthletes.slice(0, maxAthletes);
    }
  }, [allAthletes, effectiveSelectedIds, maxAthletes]);

  // Track if toggles have been initialized to prevent unnecessary resets
  const hasInitialized = useRef(false);
  const lastAthleteCount = useRef(0);

  // Initialize toggles with all athletes (first maxAthletes enabled by default)
  React.useEffect(() => {
    // Only re-initialize if the athlete count changes or first initialization
    if (!hasInitialized.current || lastAthleteCount.current !== allAthletes.length) {
      const initialToggles: Record<string, boolean> = {};
      allAthletes.forEach((athlete, index) => {
        initialToggles[athlete.id] = index < maxAthletes;
      });
      setAthleteToggles(initialToggles);
      hasInitialized.current = true;
      lastAthleteCount.current = allAthletes.length;
    }
  }, [allAthletes.length, maxAthletes]);

  // Transform trend data for line chart
  // Memoize selected athlete IDs to prevent unnecessary re-renders when toggles object changes
  const selectedAthleteIdsSet = useMemo(
    () => new Set(Object.keys(athleteToggles).filter(id => athleteToggles[id])),
    [athleteToggles]
  );

  const lineData = useMemo(() => {
    if (!data || data.length === 0) return null;

    // Filter based on highlighted athlete or toggle states
    const trendsToShow = highlightAthlete
      ? data.filter(trend => trend.athleteId === highlightAthlete)
      : data.filter(trend => selectedAthleteIdsSet.has(trend.athleteId));

    if (trendsToShow.length === 0) return null;

    // Get all unique dates for consistent x-axis
    const allDates = new Set<string>();
    trendsToShow.forEach(trend => {
      trend.data.forEach(point => {
        const date = point.date instanceof Date ? point.date : new Date(point.date);
        allDates.add(date.toISOString().split('T')[0]);
      });
    });

    const sortedDates = Array.from(allDates).sort();
    const labels = sortedDates.map(dateStr => {
      const date = toCalendarDate(dateStr);
      return date?.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric'
      });
    });

    const datasets = trendsToShow.map((trend) => {
      // Create data points for each date
      const trendData = sortedDates.map(dateStr => {
        const point = trend.data.find(p => {
          const pointDate = p.date instanceof Date ? p.date : new Date(p.date);
          return pointDate.toISOString().split('T')[0] === dateStr;
        });
        return point ? point.value : null;
      });

      // Find displayed athlete index for consistent color mapping
      const displayedIndex = displayedAthletes.findIndex(a => a.id === trend.athleteId);
      const safeIndex = displayedIndex >= 0 ? displayedIndex : 0;
      const color = getAthleteColor(safeIndex); // Use shared color constants
      const isHighlighted = trend.athleteId === highlightAthlete;

      return {
        label: trend.athleteName,
        data: trendData,
        borderColor: color,
        backgroundColor: color.replace('1)', '0.1)'),
        borderWidth: isHighlighted ? 3 : 2,
        pointRadius: isHighlighted ? 5 : 3,
        pointHoverRadius: isHighlighted ? 7 : 5,
        pointBackgroundColor: color,
        pointBorderColor: '#fff',
        pointBorderWidth: 2,
        fill: false,
        tension: 0.1,
        spanGaps: true // Connect line across null values
      };
    });

    // Add group average line if available and enabled
    if (hasGroup && showGroupAverage && trendsToShow.length > 0 && trendsToShow[0].data[0]?.groupAverage !== undefined) {
      const groupAverageData = sortedDates.map(dateStr => {
        // Find the group average for this specific date from any athlete's data
        // Since group average is per-date, we can use any athlete that has data for this date
        for (const trend of trendsToShow) {
          const point = trend.data.find(p => {
            const pointDate = p.date instanceof Date ? p.date : new Date(p.date);
            return pointDate.toISOString().split('T')[0] === dateStr;
          });
          if (point && point.groupAverage !== undefined) {
            return point.groupAverage;
          }
        }
        return null;
      });

      datasets.push({
        label: 'Group Average',
        data: groupAverageData,
        borderColor: 'rgba(156, 163, 175, 1)',
        backgroundColor: 'rgba(156, 163, 175, 0.1)',
        borderWidth: 2,
        // borderDash: [5, 5], // Comment out for now due to type issues
        pointRadius: 0,
        pointHoverRadius: 4,
        pointBackgroundColor: 'rgba(156, 163, 175, 1)',
        pointBorderColor: '#fff',
        pointBorderWidth: 1,
        fill: false,
        tension: 0.1,
        spanGaps: true
      });
    }

    const metric = trendsToShow[0].metric;
    const metricConfig = getMetricConfig(metric);
    const durationConfig = metricConfig?.displayFormat === 'duration' ? metricConfig : null;
    // m:ss values carry no unit
    const unit = durationConfig ? '' : metricConfig?.unit || '';
    const metricLabel = metricConfig?.label || metric;

    return {
      labels,
      datasets,
      metric,
      unit,
      durationConfig,
      metricLabel,
      sortedDates
    };
  }, [data, highlightAthlete, selectedAthleteIdsSet, hasGroup, showGroupAverage, getMetricConfig]);

  // Find personal bests - calculate actual best value based on metric type
  const personalBests = useMemo(() => {
    if (!lineData || !data) return [];

    const bests: Array<{
      athleteId: string;
      athleteName: string;
      value: number;
      date: Date;
      datasetIndex: number;
      pointIndex: number;
    }> = [];

    data.forEach((trend, datasetIndex) => {
      if (highlightAthlete && trend.athleteId !== highlightAthlete) return;
      if (trend.data.length === 0) return;

      // Get metric type to determine if lower or higher is better
      const metric = trend.metric || lineData.metric;
      // Unknown direction defaults to higher-is-better via isLowerBetterType (the old `?? true` meant lower-is-better)
      const lowerIsBetter = isLowerBetterType(metric, getMetricConfig(metric)?.metricType);

      // Find the actual best point using reduce (not .find())
      const bestPoint = trend.data.reduce((best, current) => {
        if (lowerIsBetter) {
          return current.value < best.value ? current : best;
        } else {
          return current.value > best.value ? current : best;
        }
      });

      const pointIndex = lineData.sortedDates.findIndex(dateStr => {
        const bestPointDate = bestPoint.date instanceof Date ? bestPoint.date : new Date(bestPoint.date);
        return bestPointDate.toISOString().split('T')[0] === dateStr;
      });

      if (pointIndex >= 0) {
        bests.push({
          athleteId: trend.athleteId,
          athleteName: trend.athleteName,
          value: bestPoint.value,
          date: bestPoint.date instanceof Date ? bestPoint.date : new Date(bestPoint.date),
          datasetIndex,
          pointIndex
        });
      }
    });

    return bests;
  }, [lineData, data, highlightAthlete, getMetricConfig]);

  // Generate benchmark annotations for Chart.js annotation plugin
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

      // Range benchmark: render as box annotation
      if (benchmark.comparisonOperator === 'range' && benchmark.minValue !== undefined && benchmark.maxValue !== undefined) {
        return {
          type: 'box',
          yMin: benchmark.minValue,
          yMax: benchmark.maxValue,
          backgroundColor,
          borderColor: color,
          borderWidth: 1,
          label: {
            display: true,
            content: `${benchmark.name}: ${benchmark.minValue} - ${benchmark.maxValue}`,
            position: 'end',
            color: color,
            padding: 4,
            font: {
              size: 10
            }
          }
        };
      }

      // Single-value benchmark: render as line annotation (backwards compatibility)
      let borderDash: number[] | undefined;
      if (benchmark.lineStyle === 'dashed') {
        borderDash = [5, 5];
      } else if (benchmark.lineStyle === 'dotted') {
        borderDash = [2, 2];
      }
      // If lineStyle is 'solid' or undefined, borderDash remains undefined (solid line)

      // value is guaranteed to be non-null here due to the filter above
      const value = benchmark.value as number;
      return {
        type: 'line',
        yMin: value,
        yMax: value,
        borderColor: color,
        borderWidth: 2,
        borderDash,
        label: {
          display: true,
          content: benchmark.name,
          position: 'end',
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
  const options: ChartOptions<'line'> = {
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
            const dateIndex = context[0].dataIndex;
            const dateStr = lineData?.sortedDates[dateIndex];
            return toCalendarDate(dateStr)?.toLocaleDateString() ?? '';
          },
          label: (context) => {
            const value = context.parsed.y;
            if (value === null) return '';

            // Format value with dual display for FLY10_TIME
            const formattedValue = lineData?.durationConfig
              ? formatMeasurement(value, lineData.durationConfig)
              : lineData?.metric && isFly10Metric(lineData.metric)
                ? formatFly10Dual(value, 'time-first')
                : `${value.toFixed(2)}${lineData?.unit}`;

            return `${context.dataset.label}: ${formattedValue}`;
          },
          afterLabel: (context) => {
            const datasetIndex = context.datasetIndex;
            const pointIndex = context.dataIndex;

            // Check if this is a personal best
            const pb = personalBests.find(best =>
              best.datasetIndex === datasetIndex && best.pointIndex === pointIndex
            );

            return pb ? ['🏆 Personal Best!'] : [];
          }
        }
      },
      legend: {
        display: config.showLegend,
        position: 'top' as const
      },
      // Benchmark line/box annotations from chartjs-plugin-annotation
      annotation: benchmarkAnnotations.length > 0 ? {
        annotations: benchmarkAnnotations.reduce((acc, annotation, index) => {
          acc[`benchmark-${index}`] = annotation;
          return acc;
        }, {} as Record<string, AnnotationOptions>)
      } : undefined
    },
    scales: {
      x: {
        title: {
          display: true,
          text: 'Date'
        },
        grid: {
          display: true
        }
      },
      y: {
        title: {
          display: true,
          text: `${lineData?.metricLabel} (${lineData?.durationConfig ? 'mm:ss' : lineData?.unit})`
        },
        grid: {
          display: true
        },
        ...(lineData?.durationConfig ? durationAxis(lineData.durationConfig) : {})
      }
    },
    elements: {
      point: {
        hoverRadius: 8
      },
      line: {
        tension: 0.1
      }
    },
    interaction: {
      intersect: false,
      mode: 'index'
    }
  };

  // Helper functions for athlete toggles
  const toggleAthlete = (athleteId: string) => {
    const isCurrentlySelected = athleteToggles[athleteId];
    const currentSelectedCount = Object.values(athleteToggles).filter(Boolean).length;

    // If trying to select and already at limit, don't allow
    if (!isCurrentlySelected && currentSelectedCount >= maxAthletes) {
      return; // Don't change state
    }

    const newToggles = {
      ...athleteToggles,
      [athleteId]: !athleteToggles[athleteId]
    };
    setAthleteToggles(newToggles);

    // Call parent callback for controlled mode
    if (onAthleteSelectionChange) {
      const newSelected = Object.keys(newToggles).filter(id => newToggles[id]);
      onAthleteSelectionChange(newSelected);
    } else {
      // Update internal state for uncontrolled mode
      const newSelected = Object.keys(newToggles).filter(id => newToggles[id]);
      handleSelectionChange(newSelected);
    }
  };

  const selectAllAthletes = () => {
    const newToggles: Record<string, boolean> = {};
    allAthletes.forEach((athlete, index) => {
      newToggles[athlete.id] = index < maxAthletes;
    });
    setAthleteToggles(newToggles);

    // Call parent callback for controlled mode
    if (onAthleteSelectionChange) {
      const newSelected = Object.keys(newToggles).filter(id => newToggles[id]);
      onAthleteSelectionChange(newSelected);
    } else {
      const newSelected = Object.keys(newToggles).filter(id => newToggles[id]);
      handleSelectionChange(newSelected);
    }
  };

  const clearAllAthletes = () => {
    const allDisabled: Record<string, boolean> = {};
    allAthletes.forEach(athlete => {
      allDisabled[athlete.id] = false;
    });
    setAthleteToggles(allDisabled);

    // Call parent callback for controlled mode
    if (onAthleteSelectionChange) {
      onAthleteSelectionChange([]);
    } else {
      handleSelectionChange([]);
    }
  };

  const visibleAthleteCount = Object.values(athleteToggles).filter(Boolean).length;

  if (!lineData) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        No trend data available for line chart
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col">
      {/* Athlete Controls Panel - Only show when not in highlight mode */}
      {!highlightAthlete && allAthletes.length > 0 && (
        <div className="mb-4">
          <Button
            variant="outline"
            onClick={() => setIsSelectionExpanded(!isSelectionExpanded)}
            className="flex items-center justify-between w-full"
          >
            <span>
              Select Athletes ({visibleAthleteCount} of {allAthletes.length} visible, max {maxAthletes})
            </span>
            {isSelectionExpanded ? (
              <ChevronUpIcon className="h-4 w-4" />
            ) : (
              <ChevronDownIcon className="h-4 w-4" />
            )}
          </Button>

          {isSelectionExpanded && (
            <div className="mt-2 p-4 bg-gray-50 rounded-lg border">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-medium text-gray-900">
                  Athletes ({visibleAthleteCount} of {allAthletes.length} visible, max {maxAthletes})
                </h3>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={selectAllAthletes}
                    disabled={visibleAthleteCount >= maxAthletes}
                    title={`Select first ${maxAthletes} athletes`}
                  >
                    Select {maxAthletes}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={clearAllAthletes}
                    disabled={visibleAthleteCount === 0}
                  >
                    Clear All
                  </Button>
                </div>
              </div>

              {/* Athletes Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2 mb-3">
                {allAthletes.map(athlete => {
                  const colors = [
                    'rgba(59, 130, 246, 1)',    // Blue
                    'rgba(16, 185, 129, 1)',    // Green
                    'rgba(239, 68, 68, 1)',     // Red
                    'rgba(245, 158, 11, 1)',    // Amber
                    'rgba(139, 92, 246, 1)',    // Purple
                    'rgba(236, 72, 153, 1)',    // Pink
                    'rgba(20, 184, 166, 1)',    // Teal
                    'rgba(251, 146, 60, 1)',    // Orange
                    'rgba(124, 58, 237, 1)',    // Violet
                    'rgba(34, 197, 94, 1)'      // Emerald - 10th color
                  ];
                  const athleteColor = colors[athlete.color % colors.length];

                  return (
                    <div key={athlete.id} className="flex items-center gap-x-2">
                      <Checkbox
                        id={`athlete-${athlete.id}`}
                        checked={athleteToggles[athlete.id] || false}
                        onCheckedChange={() => toggleAthlete(athlete.id)}
                      />
                      <div
                        className="w-3 h-3 rounded-full shrink-0"
                        style={{ backgroundColor: athleteColor }}
                      />
                      <label
                        htmlFor={`athlete-${athlete.id}`}
                        className="text-sm cursor-pointer flex-1 truncate"
                      >
                        {athlete.name}
                      </label>
                    </div>
                  );
                })}
              </div>

              {/* Group Average Toggle */}
              {hasGroup && (
                <div className="flex items-center gap-x-2 pt-2 border-t">
                  <Checkbox
                    id="group-average"
                    checked={showGroupAverage}
                    onCheckedChange={(checked) => setShowGroupAverage(checked === true)}
                  />
                  <div className="w-3 h-3 rounded-full shrink-0 bg-gray-400" />
                  <label htmlFor="group-average" className="text-sm cursor-pointer">
                    Group Average
                  </label>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div
        role="img"
        aria-label={`Line chart showing ${getLabel(lineData.metric)} performance over time${benchmarks && benchmarks.length > 0 ? ` with ${benchmarks.length} benchmark reference ${benchmarks.length === 1 ? 'line' : 'lines'}` : ''}`}
        aria-describedby="linechart-description"
        className="flex-1 min-h-[300px]"
      >
        <span id="linechart-description" className="sr-only">
          {`Performance trend chart for ${getLabel(lineData.metric)}. ${visibleAthleteCount} ${visibleAthleteCount === 1 ? 'athlete' : 'athletes'} displayed.${benchmarks && benchmarks.length > 0 ? ` Benchmark lines: ${benchmarks.map(b => b.name).join(', ')}.` : ''}`}
        </span>
        <Line data={lineData} options={options} />
      </div>

      {/* Progress indicators */}
      {highlightAthlete && personalBests.length > 0 && (
        <div className="mt-4 grid grid-cols-2 gap-4 text-sm">
          <div className="text-center">
            <div className="font-medium">Personal Best</div>
            <div className="text-lg font-bold text-green-600">
              {lineData.durationConfig
                ? formatMeasurement(personalBests[0].value, lineData.durationConfig)
                : `${personalBests[0].value.toFixed(2)}${lineData.unit}`}
            </div>
            <div className="text-xs text-muted-foreground">
              {(() => {
                return toCalendarDate(personalBests[0].date)?.toLocaleDateString();
              })()}
            </div>
          </div>

          <div className="text-center">
            <div className="font-medium">Progress Trend</div>
            <div className="text-lg font-bold text-blue-600">
              {/* Calculate simple trend - positive or negative */}
              {(() => {
                const athleteTrend = data.find(t => t.athleteId === highlightAthlete);
                if (!athleteTrend || athleteTrend.data.length < 2) return 'N/A';

                const first = athleteTrend.data[0].value;
                const last = athleteTrend.data[athleteTrend.data.length - 1].value;
                const isLowerBetter = isLowerBetterType(athleteTrend.metric, getMetricConfig(athleteTrend.metric)?.metricType);

                const improvement = isLowerBetter ? first - last : last - first;
                const trend = improvement > 0 ? '↗️ Improving' : improvement < 0 ? '↘️ Declining' : '→ Stable';

                return trend;
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default LineChart;