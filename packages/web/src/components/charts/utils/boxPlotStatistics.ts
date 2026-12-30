import { percentile } from '@shared/utils/statistics';
import type { BoxPlotStatistics } from '../types/timeSeriesChartTypes';

/**
 * Calculate box plot statistics (linear-interpolated quartiles)
 */
export function calculateBoxPlotStatistics(values: number[]): BoxPlotStatistics {
  if (values.length === 0) {
    throw new Error('Cannot calculate box plot statistics for empty array');
  }

  // Sort values to ensure proper quartile calculation
  const sortedValues = [...values].sort((a, b) => a - b);
  return {
    min: sortedValues[0],
    max: sortedValues[sortedValues.length - 1],
    q1: percentile(sortedValues, 25),
    median: percentile(sortedValues, 50),
    q3: percentile(sortedValues, 75),
    mean: sortedValues.reduce((sum, val) => sum + val, 0) / sortedValues.length
  };
}

/**
 * Safely parse date with fallback handling
 * Addresses date handling inconsistency concerns
 */
export function safeParseDate(date: Date | string | number): Date {
  if (date instanceof Date) {
    return isNaN(date.getTime()) ? new Date() : date;
  }

  const parsed = new Date(date);
  return isNaN(parsed.getTime()) ? new Date() : parsed;
}

/**
 * Generate deterministic jitter for athlete points
 * Replaces Math.random() to prevent points jumping on re-render
 */
export function generateDeterministicJitter(athleteId: string, jitterRange: number): number {
  const hash = athleteId.split('').reduce((a, b) => a + b.charCodeAt(0), 0);
  return ((hash % 100) / 100 - 0.5) * jitterRange;
}