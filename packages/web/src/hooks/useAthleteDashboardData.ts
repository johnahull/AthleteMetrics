/**
 * useAthleteDashboardData Hook
 *
 * Aggregates all data needed for the athlete dashboard:
 * - Measurements
 * - Personal records
 * - Monthly measurement count
 *
 * This hook combines multiple data sources into a single, easy-to-consume result.
 */

import { useMemo } from 'react';
import { useAthleteMeasurements } from './useAthleteMeasurements';
import { useAthleteProfile } from './useAthleteProfile';
import {
  calculateMonthlyMeasurementCount,
  getLastMeasurementDate,
  calculatePersonalRecords,
} from '@/utils/athlete-dashboard-utils';
import { useMetricLabels } from './use-metric-labels';
import type { Measurement } from '@shared/schema';

export interface PersonalRecord {
  metric: string;
  displayName: string;
  value: number;
  units: string;
  date: string;
  isRecent: boolean;
  improvement: number | null;
  improvementText: string | null;
}

export interface DashboardData {
  /** Athlete's first name for welcome message */
  athleteName: string;
  /** Number of measurements in current month */
  measurementsThisMonth: number;
  /** Day of last measurement ('YYYY-MM-DD') */
  lastMeasurementDate: string | null;
  /** Personal records by metric */
  personalRecords: PersonalRecord[];
  /** All measurements */
  measurements: Measurement[];
  /** Available metrics that have data */
  availableMetrics: string[];
}

interface UseAthleteDashboardDataOptions {
  enabled?: boolean;
  /** Include unverified (self-entered) measurements. Use true for athlete's own view. */
  includeUnverified?: boolean;
}

export function useAthleteDashboardData(
  athleteId: string | undefined,
  options: UseAthleteDashboardDataOptions = {}
) {
  const { enabled = true, includeUnverified = false } = options;

  // Fetch athlete profile
  const athleteQuery = useAthleteProfile(athleteId, { enabled });

  // Fetch measurements (single query - no duplicate calls)
  // For athlete's own view, include unverified self-entered measurements
  const measurementsQuery = useAthleteMeasurements(athleteId, { enabled, includeUnverified });

  // Resolve metric codes to user-facing labels
  const { labels: metricLabels, formats: metricFormats, types: metricTypes } = useMetricLabels();

  // Calculate dashboard data from measurements
  // Group measurements by metric inline to avoid duplicate API calls
  const dashboardData = useMemo((): DashboardData | null => {
    if (!measurementsQuery.data || !athleteQuery.data) {
      return null;
    }

    const measurements = measurementsQuery.data;
    const athlete = athleteQuery.data;

    // Metrics with data, alphabetical for consistent ordering
    const availableMetrics = Array.from(new Set(measurements.map((m: Measurement) => m.metric))).sort();

    // Calculate monthly count
    const measurementsThisMonth = calculateMonthlyMeasurementCount(measurements);

    // Get last measurement date
    const lastMeasurementDate = getLastMeasurementDate(measurements);

    // Calculate personal records
    const personalRecords = calculatePersonalRecords(measurements, metricLabels, metricFormats, metricTypes);


    return {
      athleteName: athlete.firstName || athlete.fullName?.split(' ')[0] || 'Athlete',
      measurementsThisMonth,
      lastMeasurementDate,
      personalRecords,
      measurements,
      availableMetrics,
    };
  }, [measurementsQuery.data, athleteQuery.data, metricLabels, metricFormats, metricTypes]);

  return {
    data: dashboardData,
    isLoading: measurementsQuery.isLoading || athleteQuery.isLoading,
    isError: measurementsQuery.isError || athleteQuery.isError,
    error: measurementsQuery.error || athleteQuery.error,
    // Expose individual queries for more granular loading states
    athleteQuery,
    measurementsQuery,
  };
}
