/**
 * Family-facing Fresh & Healthy wording shared by the eval PDF (api) and the web report view,
 * so the two surfaces cannot drift apart (AM-FEAT-019).
 */

import { formatDuration, formatRecorded, type DisplayFormat } from "./duration-format";

export const LOAD_LABELS = {
  light: "Light week",
  medium: "Medium week",
  heavy: "Heavy week",
} as const;

export const BALANCE_LABELS = {
  balanced: "Balanced",
  keep_an_eye: "Keep an eye on it",
  worth_working_on: "Worth working on",
  neutral: "Left-right balance",
} as const;

/** Section title when no metric has an age-group comparison */
export const RESULTS_TITLE = "Results";

export const LEFT_RIGHT_SUFFIX = "left vs right";

/** Neutral balance shows the raw left vs right percentage; other statuses show their label. */
export function balanceText(balance: { status: string; label: string; lsiPercent: number }): string {
  return balance.status === "neutral"
    ? `${Math.round(balance.lsiPercent * 10) / 10}% ${LEFT_RIGHT_SUFFIX}`
    : balance.label;
}

/** Result-note chip wording on eval reports (screen and PDF). The chip states a position, it is not a grade. */
export const EVAL_BAND_LABEL = { ahead: "Ahead", near: "Near average", behind: "Behind" } as const;

/** A metric value with its unit. Seconds show at least two decimals so 1.90 and 1.85 line up; other units are trimmed. Both show up to the three stored decimals, except percentages (at most two). */
export function formatValue(value: number, unit: string, displayFormat?: DisplayFormat): string {
  if (displayFormat === "duration") return formatDuration(value, 1);
  const text = unit === "%" ? String(Math.round(value * 100) / 100) : formatRecorded(value, unit === "s" ? 2 : 0);
  return unit === "%" ? `${text}%` : `${text} ${unit}`;
}
