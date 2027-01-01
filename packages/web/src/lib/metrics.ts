// Utility functions for measurement metrics
import { formatMeasurement, formatRecorded, type MeasurementFormat } from '@shared/duration-format';

/**
 * Join a value and its unit for display: "2.34 s", "28 in", "99.14%".
 * %, inch (") and foot (') marks attach without a space; no unit gives the bare value.
 */
export function formatValueWithUnit(value: string | number, unit?: string | null): string {
  if (!unit || `${value}`.trim() === '') return `${value}`;
  return /^[%"']/.test(unit) ? `${value}${unit}` : `${value} ${unit}`;
}

/** A metric's headline value: its duration format when it has one, else the recorded decimals (at least two) and the unit. */
export function formatMetricValue(value: number, unit?: string | null, durationFormat?: MeasurementFormat): string {
  return durationFormat ? formatMeasurement(value, durationFormat) : formatValueWithUnit(formatRecorded(value), unit);
}

/** A recorded result as stored: its duration format when the metric has one, else the value as entered and its unit. */
export function formatRecordedValue(value: string | number, unit?: string | null, durationFormat?: MeasurementFormat): string {
  if (durationFormat) return formatMeasurement(Number(value), durationFormat);
  const n = Number(value);
  if (`${value}`.trim() === '' || !Number.isFinite(n)) return formatValueWithUnit(value, unit);
  return formatValueWithUnit(formatRecorded(n, MIN_DECIMALS[unit ?? 'none'] ?? 0), unit);
}

/** Fewest decimals per unit; a unitless value is a ratio such as RSI. */
const MIN_DECIMALS: Record<string, number> = { s: 2, '': 2, in: 1, mph: 1 };
