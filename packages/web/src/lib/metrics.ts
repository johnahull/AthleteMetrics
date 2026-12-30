// Utility functions for measurement metrics
import { formatMeasurement, type MeasurementFormat } from '@shared/duration-format';

/**
 * Join a value and its unit for display: "2.34 s", "28 in", "99.14%".
 * %, inch (") and foot (') marks attach without a space; no unit gives the bare value.
 */
export function formatValueWithUnit(value: string | number, unit?: string | null): string {
  if (!unit || `${value}`.trim() === '') return `${value}`;
  return /^[%"']/.test(unit) ? `${value}${unit}` : `${value} ${unit}`;
}

/** A metric's headline value: its duration format when it has one, else two decimals and the unit. */
export function formatMetricValue(value: number, unit?: string | null, durationFormat?: MeasurementFormat): string {
  return durationFormat ? formatMeasurement(value, durationFormat) : formatValueWithUnit(value.toFixed(2), unit);
}

/** A recorded result as stored: its duration format when the metric has one, else the value as entered and its unit. */
export function formatRecordedValue(value: string | number, unit?: string | null, durationFormat?: MeasurementFormat): string {
  return durationFormat ? formatMeasurement(Number(value), durationFormat) : formatValueWithUnit(value, unit);
}
