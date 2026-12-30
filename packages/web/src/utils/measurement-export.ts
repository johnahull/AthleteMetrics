/**
 * Measurement export utilities
 *
 * Provides CSV export functionality for athlete measurements.
 */

import { csvCell } from '@shared/csv-sanitize';
import type { Measurement } from '@shared/schema';
import { format } from 'date-fns';

function escapeCSVField(value: string | null | undefined): string {
  return value == null ? '' : csvCell(String(value));
}

/**
 * Convert measurements to CSV string
 * @param measurements - Array of measurements to export
 * @param metricLabels - Optional mapping of metric codes to display names.
 *   When provided, codes resolve to labels (e.g. "FLY10_TIME" -> "10-Yard Fly Time").
 *   When omitted or unknown, falls back to the underscore-split form
 *   (e.g. "FLY10 TIME") — matches every other fallback shape in this PR so
 *   a CSV downloaded without a labels map still reads as prose, not raw codes.
 * @returns CSV string with headers and data rows
 */
export function measurementsToCSVString(
  measurements: Measurement[],
  metricLabels?: Record<string, string>
): string {
  const headers = 'Date,Metric,Value,Units,Status,Season,Team,Notes';

  if (measurements.length === 0) {
    return headers;
  }

  const rows = measurements.map(measurement => {
    const metricName = metricLabels?.[measurement.metric] ?? measurement.metric.replace(/_/g, ' ');
    const status = measurement.isVerified ? 'Verified' : 'Unverified';
    const season = measurement.season || '';
    const team = measurement.teamNameSnapshot || '';

    // SECURITY: Escape ALL fields to prevent CSV injection and column shifting
    // Even fields that seem safe (date, status) could contain malicious content
    return [
      escapeCSVField(measurement.date),
      escapeCSVField(metricName),
      escapeCSVField(String(measurement.value)),
      escapeCSVField(measurement.units),
      escapeCSVField(status),
      escapeCSVField(season),
      escapeCSVField(team),
      escapeCSVField(measurement.notes),
    ].join(',');
  });

  return [headers, ...rows].join('\n');
}

/**
 * Export measurements to CSV file and trigger download
 * @param measurements - Array of measurements to export
 * @param filename - Optional filename (default: "measurements-YYYY-MM-DD.csv")
 * @param metricLabels - Optional mapping of metric codes to display names.
 *   When provided, codes resolve to labels (e.g. "FLY10_TIME" -> "10-Yard Fly Time").
 *   When omitted or unknown, falls back to the raw metric code.
 */
export function exportMeasurementsToCSV(
  measurements: Measurement[],
  filename?: string,
  metricLabels?: Record<string, string>
): void {
  // Generate default filename with current date
  const defaultFilename = `measurements-${format(new Date(), 'yyyy-MM-dd')}.csv`;
  const finalFilename = filename || defaultFilename;

  // Convert measurements to CSV string
  const csvContent = measurementsToCSVString(measurements, metricLabels);

  // Create Blob with CSV content
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });

  // Create download link
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = finalFilename;

  // Trigger download
  document.body.appendChild(link);
  link.click();

  // Cleanup
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
