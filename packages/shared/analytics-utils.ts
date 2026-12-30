/**
 * Analytics Utility Functions
 * Robust statistical calculations with proper error handling and validation
 */

import type { StatisticalSummary, ChartDataPoint, MetricType } from './analytics-types';
import { resolveMetricType } from './analytics-types';

/**
 * Validates that input values are valid numbers
 */
function validateNumbers(values: number[]): number[] {
  return values.filter(val =>
    typeof val === 'number' &&
    !isNaN(val) &&
    isFinite(val)
  );
}

/**
 * Percentile rank of `value` within a group: the share of the others it beats, 0-100, higher = better.
 * A group of one is 50.
 */
export function percentileRank(value: number, values: number[], lowerIsBetter = false): number {
  if (values.length <= 1) return 50;
  const beaten = values.filter(other => (lowerIsBetter ? other > value : other < value)).length;
  return (beaten / (values.length - 1)) * 100;
}

/**
 * Safely calculates percentile from sorted array
 */
function calculatePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) return 0;
  if (sortedValues.length === 1) return sortedValues[0];

  const index = (percentile / 100) * (sortedValues.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);

  if (lower === upper) {
    return sortedValues[lower];
  }

  const weight = index - lower;
  return sortedValues[lower] * (1 - weight) + sortedValues[upper] * weight;
}

/**
 * Calculates robust statistical summary with error handling
 */
export function calculateStatistics(values: number[]): StatisticalSummary {
  const validValues = validateNumbers(values);
  const count = validValues.length;

  // Handle empty dataset
  if (count === 0) {
    return {
      count: 0,
      mean: 0,
      median: 0,
      min: 0,
      max: 0,
      std: 0,
      variance: 0,
      percentiles: {
        p5: 0, p10: 0, p20: 0, p25: 0, p30: 0, p40: 0, p50: 0,
        p60: 0, p70: 0, p75: 0, p80: 0, p90: 0, p95: 0
      }
    };
  }

  // Handle single value
  if (count === 1) {
    const value = validValues[0];
    return {
      count: 1,
      mean: value,
      median: value,
      min: value,
      max: value,
      std: 0,
      variance: 0,
      percentiles: {
        p5: value, p10: value, p20: value, p25: value, p30: value, p40: value, p50: value,
        p60: value, p70: value, p75: value, p80: value, p90: value, p95: value
      }
    };
  }

  // Calculate basic statistics
  const sum = validValues.reduce((acc, val) => acc + val, 0);
  const mean = sum / count;
  const min = Math.min(...validValues);
  const max = Math.max(...validValues);

  // Calculate variance and standard deviation
  const variance = validValues.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / count;
  const std = Math.sqrt(variance);

  // Sort for percentile calculations
  const sortedValues = [...validValues].sort((a, b) => a - b);
  const median = calculatePercentile(sortedValues, 50);

  return {
    count,
    mean,
    median,
    min,
    max,
    std,
    variance,
    percentiles: {
      p5: calculatePercentile(sortedValues, 5),
      p10: calculatePercentile(sortedValues, 10),
      p20: calculatePercentile(sortedValues, 20),
      p25: calculatePercentile(sortedValues, 25),
      p30: calculatePercentile(sortedValues, 30),
      p40: calculatePercentile(sortedValues, 40),
      p50: median,
      p60: calculatePercentile(sortedValues, 60),
      p70: calculatePercentile(sortedValues, 70),
      p75: calculatePercentile(sortedValues, 75),
      p80: calculatePercentile(sortedValues, 80),
      p90: calculatePercentile(sortedValues, 90),
      p95: calculatePercentile(sortedValues, 95)
    }
  };
}

/**
 * Gets the best performance value based on metric configuration
 *
 * @param metric - The metric key (e.g., 'FLY10_TIME', 'HEIGHT')
 * @param stats - Statistical summary containing aggregated values
 * @param metricType - The metric's type from its DB row; without it see resolveMetricType
 * @returns Best value according to metric type
 *
 * Note: For tracking metrics (e.g., HEIGHT, WEIGHT), returns max value as a proxy for "latest".
 * This is a limitation of the current statistical summary approach - ideally tracking metrics
 * should return the most recent measurement by date, but that requires date context not available
 * in this function. For more accurate "latest value" behavior, use filterToBestMeasurements()
 * which has access to date information.
 */
export function getBestPerformanceValue(metric: string, stats: StatisticalSummary, metricType?: MetricType): number {
  if (stats.count === 0) return 0;

  const resolvedType = resolveMetricType(metric, metricType);

  // For tracking metrics, use max as proxy for latest value
  // For lower_is_better, use min; for higher_is_better, use max
  return resolvedType === 'lower_is_better' ? stats.min : stats.max;
}

/**
 * Filters data to best measurements per athlete (for 'best' data type)
 * Uses metric configuration to determine what "best" means
 * @param metricTypes - Each metric's type from its DB row; a code without an entry: see resolveMetricType
 */
export function filterToBestMeasurements(data: ChartDataPoint[], metricTypes?: Record<string, MetricType>): ChartDataPoint[] {
  if (data.length === 0) return [];

  const grouped = data.reduce((acc, point) => {
    const key = `${point.athleteId}-${point.metric}`;
    if (!acc[key]) acc[key] = [];
    acc[key].push(point);
    return acc;
  }, {} as Record<string, ChartDataPoint[]>);

  return Object.values(grouped).map(athleteMetricData => {
    if (athleteMetricData.length === 0) return athleteMetricData[0]; // Should not happen

    const metric = athleteMetricData[0].metric;
    const metricType = resolveMetricType(metric, metricTypes?.[metric]);

    if (metricType === 'tracking') {
      // For tracking metrics, find the most recent measurement by date
      return athleteMetricData.reduce((latest, current) => {
        const latestDate = latest.date instanceof Date ? latest.date : new Date(latest.date);
        const currentDate = current.date instanceof Date ? current.date : new Date(current.date);
        return currentDate > latestDate ? current : latest;
      });
    } else if (metricType === 'lower_is_better') {
      // Find minimum value (best time)
      return athleteMetricData.reduce((best, current) =>
        current.value < best.value ? current : best
      );
    } else {
      // Find maximum value (best performance)
      return athleteMetricData.reduce((best, current) =>
        current.value > best.value ? current : best
      );
    }
  });
}

/**
 * Generic best-per-player filter for any measurement-like object.
 * Groups items by playerId accessor, picks the best value per group
 * based on metric direction (lower_is_better → min, otherwise → max).
 * @param metricType - The metric's type from its DB row; without it see resolveMetricType
 */
export function filterToBestPerPlayer<T>(
  items: T[],
  metric: string,
  getPlayerId: (item: T) => string,
  getValue: (item: T) => number,
  metricType?: MetricType,
): T[] {
  if (items.length === 0) return [];

  const resolvedType = resolveMetricType(metric, metricType);
  const bestByPlayer = new Map<string, T>();

  for (const item of items) {
    const playerId = getPlayerId(item);
    const existing = bestByPlayer.get(playerId);
    if (!existing) {
      bestByPlayer.set(playerId, item);
    } else {
      const curr = getValue(item);
      const prev = getValue(existing);
      const isBetter = resolvedType === 'lower_is_better' ? curr < prev : curr > prev;
      if (isBetter) {
        bestByPlayer.set(playerId, item);
      }
    }
  }

  return Array.from(bestByPlayer.values());
}

/**
 * Filters data to best measurements per athlete per date (for 'trends' data type)
 * @param metricTypes - Each metric's type from its DB row; a code without an entry: see resolveMetricType
 */
export function filterToBestMeasurementsPerDate(data: ChartDataPoint[], metricTypes?: Record<string, MetricType>): ChartDataPoint[] {
  if (data.length === 0) return [];

  const grouped = data.reduce((acc, point) => {
    const date = point.date instanceof Date ? point.date : new Date(point.date);
    const dateStr = date.toISOString().split('T')[0]; // YYYY-MM-DD
    const key = `${point.athleteId}-${point.metric}-${dateStr}`;
    if (!acc[key]) acc[key] = [];
    acc[key].push(point);
    return acc;
  }, {} as Record<string, ChartDataPoint[]>);

  return Object.values(grouped).map(athleteMetricDateData => {
    if (athleteMetricDateData.length === 0) return athleteMetricDateData[0]; // Should not happen

    const metric = athleteMetricDateData[0].metric;
    const metricType = resolveMetricType(metric, metricTypes?.[metric]);

    if (metricType === 'tracking') {
      // For tracking metrics, all values on same date are equally valid, return first
      return athleteMetricDateData[0];
    } else if (metricType === 'lower_is_better') {
      // Find minimum value (best time) for this date
      return athleteMetricDateData.reduce((best, current) =>
        current.value < best.value ? current : best
      );
    } else {
      // Find maximum value (best performance) for this date
      return athleteMetricDateData.reduce((best, current) =>
        current.value > best.value ? current : best
      );
    }
  });
}

/**
 * Validates and normalizes date inputs for consistent handling
 */
export function validateAndNormalizeDate(date: string | Date | undefined): Date | null {
  if (!date) return null;

  try {
    const parsedDate = typeof date === 'string' ? new Date(date) : date;

    // Check if date is valid
    if (isNaN(parsedDate.getTime())) {
      return null;
    }

    // Return date with time set to start of day in UTC
    return new Date(parsedDate.getFullYear(), parsedDate.getMonth(), parsedDate.getDate());
  } catch {
    return null;
  }
}

/**
 * Calculates date range based on period type with timezone safety
 */
export function calculateDateRange(period: string, customStart?: Date, customEnd?: Date): {
  startDate: Date | null;
  endDate: Date;
} {
  const now = new Date();
  const endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate()); // Start of today in local time
  let startDate: Date | null = null;

  switch (period) {
    case 'last_7_days':
      startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 7);
      break;
    case 'last_30_days':
      startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 30);
      break;
    case 'last_90_days':
      startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 90);
      break;
    case 'this_year':
      startDate = new Date(endDate.getFullYear(), 0, 1);
      break;
    case 'custom':
      startDate = validateAndNormalizeDate(customStart);
      const customEndNormalized = validateAndNormalizeDate(customEnd);
      return {
        startDate,
        endDate: customEndNormalized || endDate
      };
    case 'all_time':
    default:
      // Set earliest date to January 1, 2020 for all time
      startDate = new Date(2020, 0, 1);
      break;
  }

  return { startDate, endDate };
}

/**
 * Formats date for database queries (YYYY-MM-DD)
 */
export function formatDateForDatabase(date: Date): string {
  return date.getFullYear() + '-' +
         String(date.getMonth() + 1).padStart(2, '0') + '-' +
         String(date.getDate()).padStart(2, '0');
}

/**
 * Validates analytics filter inputs
 */
export function validateAnalyticsFilters(filters: any): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  // Validate organization ID
  if (!filters.organizationId || typeof filters.organizationId !== 'string') {
    errors.push('Organization ID is required and must be a string');
  }

  // Validate birth years
  if (filters.birthYearFrom !== undefined) {
    const yearFrom = Number(filters.birthYearFrom);
    if (isNaN(yearFrom) || yearFrom < 1900 || yearFrom > new Date().getFullYear()) {
      errors.push('Birth year from must be a valid year between 1900 and current year');
    }
  }

  if (filters.birthYearTo !== undefined) {
    const yearTo = Number(filters.birthYearTo);
    if (isNaN(yearTo) || yearTo < 1900 || yearTo > new Date().getFullYear()) {
      errors.push('Birth year to must be a valid year between 1900 and current year');
    }
  }

  if (filters.birthYearFrom && filters.birthYearTo &&
      Number(filters.birthYearFrom) > Number(filters.birthYearTo)) {
    errors.push('Birth year from cannot be greater than birth year to');
  }

  // Validate team IDs
  if (filters.teams && !Array.isArray(filters.teams)) {
    errors.push('Teams filter must be an array');
  }

  // Validate genders
  if (filters.genders && !Array.isArray(filters.genders)) {
    errors.push('Genders filter must be an array');
  }

  return {
    isValid: errors.length === 0,
    errors
  };
}

/**
 * Safely parses decimal values from database to numbers
 * PostgreSQL DECIMAL type returns strings to preserve precision
 * This function validates and converts with proper error handling
 */
export function parseDecimalValue(value: string | number | null | undefined): number {
  // Handle null/undefined
  if (value === null || value === undefined) {
    throw new Error('Measurement value cannot be null or undefined');
  }

  // Already a number - validate it
  if (typeof value === 'number') {
    if (isNaN(value) || !isFinite(value)) {
      throw new Error(`Invalid measurement value: ${value}`);
    }
    return value;
  }

  // Parse string to number
  if (typeof value === 'string') {
    const parsed = parseFloat(value);
    if (isNaN(parsed) || !isFinite(parsed)) {
      throw new Error(`Invalid measurement value: "${value}"`);
    }
    return parsed;
  }

  // Unexpected type
  throw new Error(`Unexpected value type: ${typeof value}`);
}