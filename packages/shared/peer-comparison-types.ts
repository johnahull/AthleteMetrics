/** Peer comparison shapes shared by the API service and the web hooks. */

/**
 * Filter criteria for peer pool selection
 */
export interface PeerFilterCriteria {
  ageRange?: [number, number];
  gender?: 'Male' | 'Female';
  orgTypes?: string[];
  sports?: string[];
  teamIds?: string[];  // Filter to specific teams (for "My Team(s)" scope)
}

/**
 * Percentile result for a single metric
 */
export interface PercentileResult {
  metric: string;
  athleteValue: number;
  percentile: number;
  sampleSize: number;
  label: string;
  message: string;
  distribution: {
    p25: number | null;
    p50: number | null;
    p75: number | null;
  };
}

/**
 * Percentile label configuration
 */
export interface PercentileLabel {
  label: string;
  message: string;
  colorClass: string;
}
