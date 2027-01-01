import { useMemo } from 'react';
import { getAthleteColor, getAthleteColorIndexes } from '@/utils/chart-constants';
import { useAthleteSelector } from './useAthleteSelector';
import { isLowerBetterType, type TrendData } from '@shared/analytics-types';
import { formatMeasurement, formatRecorded } from '@shared/duration-format';
import { safeNumberArray } from '@shared/utils/number-conversion';
import { CHART_CONFIG } from '@/constants/chart-config';
import { useMetricConfig } from '@/hooks/use-metric-config';

interface UsePerformanceAthleteSelectorOptions {
  data: TrendData[];
  selectedAthleteIds: string[];
  onSelectionChange: (athleteIds: string[]) => void;
  maxSelection?: number;
  metric: string;
}

/**
 * Specialized hook for athlete selector with performance-based features
 * Extends base functionality with performance calculations and sorting
 */
export function usePerformanceAthleteSelector({
  data,
  selectedAthleteIds,
  onSelectionChange,
  maxSelection = 10,
  metric
}: UsePerformanceAthleteSelectorOptions) {
  const { getMetricConfig, isLoaded: isMetricConfigLoaded } = useMetricConfig();
  const metricConfig = getMetricConfig(metric);
  const metricType = metricConfig?.metricType;

  // Process athlete data with performance metrics
  const athleteOptions = useMemo(() => {
    const lowerIsBetter = isLowerBetterType(metric, metricType);
    const isTracking = metricType === 'tracking';

    return data.map(trend => {
      // Drop non-numeric values: as 0 they would rank first for a lower-is-better metric
      const values = safeNumberArray(trend.data.map(point => point.value));
      // For tracking metrics, use the most recent value; otherwise use best performance
      const bestValue = isTracking
        ? values[values.length - 1] ?? NaN
        : lowerIsBetter
          ? Math.min(...values)
          : Math.max(...values);

      return {
        id: trend.athleteId,
        name: trend.athleteName,
        bestValue,
        dataPoints: trend.data.length,
        teamName: trend.teamName || 'No Team'
      };
    }).sort((a, b) => {
      // For tracking metrics, sort alphabetically by name
      if (isTracking) {
        return a.name.localeCompare(b.name);
      }
      // No-data sentinel (+/-Infinity or NaN) sorts last; subtracting two of them gives NaN
      const aOk = Number.isFinite(a.bestValue);
      const bOk = Number.isFinite(b.bestValue);
      if (!aOk && !bOk) return 0;
      if (!aOk) return 1;
      if (!bOk) return -1;
      // Sort by performance (best first)
      return lowerIsBetter
        ? a.bestValue - b.bestValue
        : b.bestValue - a.bestValue;
    });
  }, [data, metric, metricType]);

  // Use base selector hook with processed data
  const selectorState = useAthleteSelector({
    athletes: athleteOptions,
    maxSelection,
    initialSelection: selectedAthleteIds,
    searchEnabled: true
  });

  // Same athlete -> colour mapping as the charts
  const athleteColorMap = useMemo(() => {
    const indexes = getAthleteColorIndexes(data.map(trend => trend.athleteId), selectedAthleteIds);
    return new Map([...indexes].map(([id, index]) => [id, getAthleteColor(index)]));
  }, [data, selectedAthleteIds]);

  // Override selection handlers to use the parent callback
  const toggleAthlete = (athleteId: string) => {
    const newSelection = selectedAthleteIds.includes(athleteId)
      ? selectedAthleteIds.filter(id => id !== athleteId)
      : selectedAthleteIds.length < maxSelection
        ? [...selectedAthleteIds, athleteId]
        : selectedAthleteIds;

    onSelectionChange(newSelection);
  };

  const selectTopPerformers = () => {
    const topIds = athleteOptions.slice(0, maxSelection).map(a => a.id);
    onSelectionChange(topIds);
  };

  const selectAll = () => {
    const allIds = selectorState.filteredAthletes.slice(0, maxSelection).map(a => a.id);
    onSelectionChange(allIds);
  };

  const clearSelection = () => {
    onSelectionChange([]);
  };

  const selectRandom = () => {
    const shuffled = [...athleteOptions].sort(() => Math.random() - CHART_CONFIG.ALGORITHM.RANDOM_SHUFFLE_CENTER);
    const randomIds = shuffled.slice(0, maxSelection).map(a => a.id);
    onSelectionChange(randomIds);
  };

  // Duration metrics show mm:ss, so a unit suffix would be wrong
  const isDuration = metricConfig?.displayFormat === 'duration';
  const unit = isDuration ? '' : metricConfig?.unit ?? '';
  const metricLabel = metricConfig?.label ?? metric;
  // A non-finite best value (athlete with no usable data) is never shown; tracking metrics sort it by name, others sort it last
  const formatValue = (value: number) =>
    !Number.isFinite(value)
      ? '\u2014'
      : metricConfig
      ? formatMeasurement(value, { ...metricConfig, decimalPrecision: metricConfig.decimalPrecision ?? (isDuration ? 1 : 2) })
      : formatRecorded(value);

  return {
    ...selectorState,
    athleteColorMap,
    // Override with performance-specific data
    athleteOptions,

    // Override actions with parent callbacks
    toggleAthlete,
    selectTopPerformers,
    selectAll,
    clearSelection,
    selectRandom,

    // Metric info
    isTracking: metricType === 'tracking',
    unit,
    metricLabel,
    formatValue,
    isMetricConfigLoaded,

    // Performance-specific state
    selectedAthleteIds,
    maxSelection
  };
}