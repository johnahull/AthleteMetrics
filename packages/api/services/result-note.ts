import { NO_MEANING, PENDING_MEANING } from "@shared/metric-explanations/meanings";
import { UNDER_16_LINE } from "@shared/result-note-copy";
import { positionOf } from "./eval-report/limiter";
import type { AgeGroupMatch } from "./eval-report/tier-match";
import type { RetestTrend } from "./eval-report/retest";

/**
 * Result notes (AM-FEAT-033): a status chip band and one status sentence per metric. Pure and template-based,
 * so it needs no AI and cannot invent numbers. Signal rules: bta-business/specs/AM-FEAT-033_result-notes.md.
 */
export type Band = "ahead" | "near" | "behind";
export type TrendBand = "improved" | "declined" | "about_the_same";

/**
 * Typical error per metric code, in the metric's own unit. Published defaults, provisional.
 * shortcut: one value per code, not per protocol or device; refine from our own test-retest data.
 * Codes absent here get no band on an average comparison and no trend. A code is added together with its NOTES
 * template (RSI_105, typical error 0.15, waits for reviewed copy), so a chip never shows without its sentence.
 */
export const TYPICAL_ERROR: Record<string, number> = {
  FLY10_TIME: 0.04,
  AGILITY_505_M: 0.05,
  VERTICAL_JUMP: 1.25,
};

/** Never described to a family: body measures, balance and asymmetry, movement score, derived COD deficit. */
const NO_NOTE_CODES = new Set<string>([
  ...NO_MEANING,
  ...PENDING_MEANING,
  "AGILITY_505_M_LSI",
  "JUMP_CMJ_SL_ASYM",
  "AGILITY_COD_DEFICIT_M_INTERP",
  "MQI_TOTAL",
]);

/** A multi-tier position of 0..1 maps to Near in this range (the 35th to 65th percentile equivalent). */
const NEAR_LOW = 0.35;
const NEAR_HIGH = 0.65;

/** Tests under this many days apart are not compared: the change is mostly day-to-day noise. */
const MIN_DAYS_APART = 28;

export function resultBand(code: string, match: AgeGroupMatch | null): Band | null {
  if (match === null || NO_NOTE_CODES.has(code)) return null;
  if (match.kind === "average") {
    const te = TYPICAL_ERROR[code];
    if (te === undefined) return null;
    // Rounded so a gap of exactly one typical error is not pushed over the edge by float noise
    const absoluteGap = Math.round((Math.abs(match.distancePct) / 100) * Math.abs(match.averageValue) * 1e6) / 1e6;
    if (absoluteGap <= te) return "near";
    return match.status === "at_or_better" ? "ahead" : "behind";
  }
  const position = positionOf(match);
  if (position === null) return null;
  if (position > NEAR_HIGH) return "ahead";
  if (position < NEAR_LOW) return "behind";
  return "near";
}

export function trendBand(code: string, trend: RetestTrend | null, daysApart: number | null): TrendBand | null {
  const te = TYPICAL_ERROR[code];
  if (trend === null || te === undefined || NO_NOTE_CODES.has(code) || daysApart === null || daysApart < MIN_DAYS_APART) return null;
  if (Math.abs(trend.change) <= te) return "about_the_same";
  return trend.direction === "declined" ? "declined" : "improved";
}

// The growth-timing line is shown once per report by each renderer, not inside every note
export { UNDER_16_LINE };

const NOTES: Record<string, Record<Band, string>> = {
  FLY10_TIME: {
    ahead: "Ahead of the age-group average in top speed. We keep exposing it with short, fast sprints.",
    near: "Close to the age-group average in top speed. Normal day-to-day variation covers the difference.",
    behind: "Top speed is below the age-group average today. It is a main focus, and we retest after a block of training.",
  },
  AGILITY_505_M: {
    ahead: "Quick to stop and turn compared with the age group.",
    near: "Stopping and turning is about average for the age group; small changes here are within normal variation.",
    behind: "Stopping and turning is a focus area. We coach how to slow down before we chase time.",
  },
  VERTICAL_JUMP: {
    ahead: "Jump height is ahead of the age-group average.",
    near: "Jump height is about average for the age group.",
    behind: "Jump height is building. Landing and leg strength work comes first.",
  },
};

export function autoResultNote(args: { code: string; band: Band | null }): string | null {
  const { code, band } = args;
  if (band === null || NO_NOTE_CODES.has(code)) return null;
  return NOTES[code]?.[band] ?? null;
}

/** Every string a note can contain, for the copy lint test. */
export function resultNoteStrings(): string[] {
  return [UNDER_16_LINE, ...Object.values(NOTES).flatMap((byBand) => Object.values(byBand))];
}
