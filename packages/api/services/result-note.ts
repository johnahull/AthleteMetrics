import { NO_MEANING, PENDING_MEANING } from "@shared/metric-explanations/meanings";
import { UNDER_16_AGE, UNDER_16_LINE } from "@shared/result-note-copy";
import { positionOf } from "./eval-report/limiter";
import type { BenchmarkComparison } from "@shared/benchmark-types";
import { ageAtDate, type AgeGroupMatch } from "./eval-report/tier-match";
import type { RetestTrend } from "./eval-report/retest";

/**
 * Result notes (AM-FEAT-033): a status chip band and one status sentence per metric. Pure and template-based,
 * so it needs no AI and cannot invent numbers. Signal rules: bta-business/specs/AM-FEAT-033_result-notes.md.
 */
export type Band = "ahead" | "near" | "behind";
export const BAND_LABEL: Record<Band, string> = { ahead: "Ahead", near: "Near", behind: "Behind" };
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

/**
 * Band for an individual report (AM-FEAT-033), computed from ONE comparison, never from "any comparison failed".
 * Rule: the first tier comparison if there is one (a tier set ranks the athlete, so it is the richest signal),
 * otherwise the first single-threshold comparison, in the order the report lists them. Tier: mapped by position
 * like an eval tier match. Single threshold: Near within one typical error of the benchmark, else Ahead/Behind
 * from meetsOrExceeds; no typical error for the code means no band.
 */
export function individualBand(code: string, comparisons: BenchmarkComparison[]): Band | null {
  if (NO_NOTE_CODES.has(code)) return null;
  const tier = comparisons.find((c) => c.tierName);
  if (tier) return resultBand(code, { kind: "tiers", comparison: tier });
  const single = comparisons[0];
  const te = TYPICAL_ERROR[code];
  if (!single || te === undefined) return null;
  // Rounded so a gap of exactly one typical error is not pushed over the edge by float noise
  const gap = Math.round(Math.abs(single.athleteValue - single.benchmarkValue) * 1e6) / 1e6;
  if (gap <= te) return "near";
  return single.meetsOrExceeds ? "ahead" : "behind";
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

/** Individual reports compare against D1 sets and coach targets, so they never say "age-group average". */
const BENCHMARK_NOTES: Record<string, Record<Band, string>> = {
  FLY10_TIME: {
    ahead: "Ahead of the benchmark in top speed. We keep exposing it with short, fast sprints.",
    near: "Close to the benchmark in top speed. Normal day-to-day variation covers the difference.",
    behind: "Top speed is below the benchmark today. It is a main focus, and we retest after a block of training.",
  },
  AGILITY_505_M: {
    ahead: "Quick to stop and turn compared with the benchmark.",
    near: "Stopping and turning is close to the benchmark; small changes here are within normal variation.",
    behind: "Stopping and turning is a focus area against the benchmark. We coach how to slow down before we chase time.",
  },
  VERTICAL_JUMP: {
    ahead: "Jump height is ahead of the benchmark.",
    near: "Jump height is close to the benchmark.",
    behind: "Jump height is building toward the target. Landing and leg strength work comes first.",
  },
};

// Same test over a different distance protocol: the same words apply
NOTES.AGILITY_505_YD = NOTES.AGILITY_505_M;
BENCHMARK_NOTES.AGILITY_505_YD = BENCHMARK_NOTES.AGILITY_505_M;

export type NoteReference = "age_group" | "benchmark";

export function autoResultNote(args: { code: string; band: Band | null; reference?: NoteReference }): string | null {
  const { code, band, reference = "age_group" } = args;
  if (band === null || NO_NOTE_CODES.has(code)) return null;
  return (reference === "benchmark" ? BENCHMARK_NOTES : NOTES)[code]?.[band] ?? null;
}

/** Band plus benchmark-worded note for one metric of an individual report; null when there is no band. */
export function individualResultNote(code: string, comparisons: BenchmarkComparison[]): { band: Band; note: string | null } | null {
  const band = individualBand(code, comparisons);
  if (band === null) return null;
  return { band, note: autoResultNote({ code, band, reference: "benchmark" }) };
}

export interface MetricResultNote {
  band: Band;
  note: string | null;
}

/**
 * True when the growth-timing line applies to the report: age on `asOf` (YYYY-MM-DD, the report date) is under 16.
 * An unknown or malformed birth date counts as under 16 (fail safe: the extra line is only ever added).
 */
export function isUnder16(birthDate: string | null | undefined, asOf: string): boolean {
  const age = birthDate ? ageAtDate(birthDate, asOf) : Number.NaN;
  return !(age >= UNDER_16_AGE);
}

/** Per-metric band and note for an individual report. The growth-timing line is shown once per report, not here. */
export function buildIndividualResultNotes(comparisons: Record<string, BenchmarkComparison[]>): Record<string, MetricResultNote> {
  const out: Record<string, MetricResultNote> = {};
  for (const [code, list] of Object.entries(comparisons)) {
    const result = individualResultNote(code, list);
    if (result) out[code] = result;
  }
  return out;
}

/** Every string a note can contain, for the copy lint test. */
export function resultNoteStrings(): string[] {
  return [UNDER_16_LINE, ...[NOTES, BENCHMARK_NOTES].flatMap((t) => Object.values(t)).flatMap((byBand) => Object.values(byBand))];
}
