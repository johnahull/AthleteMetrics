/**
 * CSV Utility Functions
 * Security utilities for CSV handling and formula injection prevention
 */

import { neutralizeCsvFormula } from "@shared/csv-sanitize";

/**
 * Sanitizes CSV values to prevent formula injection attacks
 * @param value - The value to sanitize
 * @returns Sanitized value safe for CSV export
 *
 * SECURITY: Prevents CSV formula injection by prepending single quote to values
 * that start with formula characters (=, +, -, @, |, %, tab, carriage return)
 *
 * IMPORTANT: Negative numbers are allowed (e.g., -10, -5.5) and will not be sanitized
 */
export function sanitizeCSVValue(value: string): string {
  if (!value || typeof value !== 'string') return value;

  // Remove leading formula characters that could be exploited in Excel/Sheets
  // Formulas start with: = + - @ (and sometimes |, %, \t, \r)
  const trimmed = value.trim();
  if (trimmed.length === 0) return trimmed;

  return neutralizeCsvFormula(trimmed);
}

/**
 * Escapes a value for safe inclusion in CSV format
 * @param value - The value to escape
 * @returns CSV-escaped value
 */
export function escapeCSVValue(value: string): string {
  if (!value) return '';

  const stringValue = String(value);

  if (/[",;\r\n]/.test(stringValue)) {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }

  return stringValue;
}

/**
 * Sanitizes and escapes a value for CSV export
 * @param value - The value to process
 * @returns Sanitized and escaped value
 */
export function prepareCsvValue(value: any): string {
  const stringValue = String(value || '');
  const sanitized = sanitizeCSVValue(stringValue);
  return escapeCSVValue(sanitized);
}
