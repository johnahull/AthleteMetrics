/**
 * Shared benchmark utility functions.
 * Used by both API (PDF generation) and Web (report rendering).
 * Pure functions — no DB, no browser APIs.
 */

import { calculateAge } from './coppa-utils';
import { formatMeasurement, type MeasurementFormat } from './duration-format';

/**
 * Derives a tier group display name from an individual tier benchmark name.
 * Strips the last " - Segment" suffix (e.g., "40yd Dash - Elite" → "40yd Dash").
 */
export function deriveTierGroupName(tierBenchmarkName: string): string {
  return tierBenchmarkName.replace(/ - [^-]+$/, '');
}

export interface TierDistribution {
  metricCode: string;
  tierGroupName: string;
  tiers: Array<{ tierName: string; tierColor: string; tierOrder: number; count: number }>;
}

/**
 * Calculate tier distribution across athletes for team reports.
 * Returns how many athletes fall into each tier for each tier group.
 */
export function calculateTierDistributions(athleteRankings: Array<{
  benchmarkComparisons?: Record<string, Array<{
    tierName?: string;
    tierColor?: string;
    tierOrder?: number;
    tierGroupName?: string;
  }>>;
}>): TierDistribution[] {
  if (!athleteRankings || athleteRankings.length === 0) return [];

  const groupMap = new Map<string, {
    metricCode: string;
    tierGroupName: string;
    tiers: Map<string, { tierColor: string; tierOrder: number; count: number }>;
  }>();

  for (const athlete of athleteRankings) {
    if (!athlete.benchmarkComparisons) continue;
    for (const [metric, comparisons] of Object.entries(athlete.benchmarkComparisons)) {
      for (const comp of comparisons) {
        if (!comp.tierName || !comp.tierGroupName) continue;
        const key = `${metric}:${comp.tierGroupName}`;
        if (!groupMap.has(key)) {
          groupMap.set(key, {
            metricCode: metric,
            tierGroupName: comp.tierGroupName,
            tiers: new Map(),
          });
        }
        const group = groupMap.get(key)!;
        if (!group.tiers.has(comp.tierName)) {
          group.tiers.set(comp.tierName, {
            tierColor: comp.tierColor || 'gray',
            tierOrder: comp.tierOrder || 99,
            count: 0,
          });
        }
        group.tiers.get(comp.tierName)!.count++;
      }
    }
  }

  return Array.from(groupMap.values()).map(({ metricCode, tierGroupName, tiers }) => ({
    metricCode,
    tierGroupName,
    tiers: Array.from(tiers.entries())
      .map(([tierName, data]) => ({ tierName, ...data }))
      .sort((a, b) => a.tierOrder - b.tierOrder),
  }));
}

/** The fields of a tier that {@link cutoffTiersToBands} and {@link tierRangeLabels} read. */
export interface TierBounds {
  tierOrder: number;
  minValue: number | null;
  maxValue: number | null;
  benchmarkValue?: number | null;
  comparisonOperator?: string | null;
}

/**
 * Give single-cutoff tiers (no min/max, just `benchmarkValue` + `lte`/`gte`, e.g. HS boys 40yd) the
 * contiguous [min, max] bands the server matcher implies: for `lte` the best tier is `<= c1`, then
 * `c1..c2`, ..., and the worst tier is everything above the second-worst cutoff (the server grades
 * slower-than-worst as the worst tier). `gte` is the mirror. A shared boundary belongs to the better
 * tier, as in evaluateTierBenchmark. Only a group made entirely of cutoff tiers (both bounds null) is
 * changed: a group that also has range tiers (an open band would overlap them), mixed operators, `eq`,
 * a single cutoff or cutoffs that disagree with tierOrder are returned unchanged. Pure: returns new
 * objects in the input order.
 */
export function cutoffTiersToBands<T extends TierBounds>(tiers: T[]): T[] {
  const cutoffs = tiers
    .filter((t) => t.minValue == null && t.maxValue == null && t.benchmarkValue != null)
    .sort((a, b) => a.tierOrder - b.tierOrder); // best first
  if (cutoffs.length < 2 || cutoffs.length !== tiers.length) return tiers;
  const op = cutoffs[0].comparisonOperator;
  if ((op !== 'lte' && op !== 'gte') || cutoffs.some((t) => t.comparisonOperator !== op)) return tiers;
  const c = cutoffs.map((t) => t.benchmarkValue!);
  // lte: cutoffs rise as tiers get worse; gte: they fall
  if (c.some((v, i) => i > 0 && (op === 'lte' ? v <= c[i - 1] : v >= c[i - 1]))) return tiers;

  const last = cutoffs.length - 1;
  const band = new Map<T, { minValue: number | null; maxValue: number | null }>();
  cutoffs.forEach((t, i) => {
    const better = i === 0 ? null : c[i - 1]; // boundary shared with the next better tier
    const own = i === last ? null : c[i]; // own cutoff; the worst tier is open-ended
    band.set(t, op === 'lte' ? { minValue: better, maxValue: own } : { minValue: own, maxValue: better });
  });
  return tiers.map((t) => ({ ...t, ...band.get(t)! }));
}

/**
 * The value that reaches the next better tier (the largest tierOrder below `tierOrder`): its max when lower is
 * better (the value must come down to it), its min when higher is better, each falling back to the other bound.
 * Null at the best tier, for an unknown tier, or when the next tier has no bound. One rule for the server's
 * dashboard standing and the web's evaluateTierStanding.
 */
export function nextTierBoundary(
  tiers: Pick<TierBounds, 'tierOrder' | 'minValue' | 'maxValue'>[],
  tierOrder: number | null | undefined,
  lowerIsBetter: boolean,
): number | null {
  if (tierOrder == null) return null;
  const next = tiers.filter((t) => t.tierOrder < tierOrder).sort((a, b) => b.tierOrder - a.tierOrder)[0];
  if (!next) return null;
  return (lowerIsBetter ? (next.maxValue ?? next.minValue) : (next.minValue ?? next.maxValue)) ?? null;
}

/**
 * Boundary text for each tier, from its min/max only (same order as `tiers`): "4.6–4.8 s", or for an
 * open band "> 5.2 s" / "< 25 in" when a better tier owns that boundary (a shared boundary belongs to
 * the better tier), otherwise the inclusive "≤ 4.6 s" / "≥ 30 in". A tier with no bounds gets "". Duration metrics print
 * m:ss with no unit; other values are rounded to 2 decimals (or always shown with `decimals` places). `ascii` for WinAnsi-only PDF fonts.
 */
export function tierRangeLabels(
  tiers: TierBounds[],
  opts: { unit?: string | null; format?: MeasurementFormat | null; ascii?: boolean; decimals?: number } = {},
): string[] {
  const { unit, format, ascii, decimals } = opts;
  const duration = format?.displayFormat === 'duration';
  const num = (v: number) => (duration ? formatMeasurement(v, format!) : decimals == null ? String(Math.round(v * 100) / 100) : v.toFixed(decimals));
  const u = unit && !duration ? ` ${unit}` : '';
  // a better tier holds this value as its opposite bound, so the boundary itself is not in this tier
  // exact === is fine: bounds are copied from one cutoff or parsed from the same stored decimal, so equal values are identical doubles
  const ownedByBetter = (t: TierBounds, v: number, side: 'minValue' | 'maxValue') =>
    tiers.some((o) => o.tierOrder < t.tierOrder && o[side] === v);
  return tiers.map((t) => {
    if (t.minValue != null && t.maxValue != null) return `${num(t.minValue)}${ascii ? ' - ' : '–'}${num(t.maxValue)}${u}`;
    if (t.maxValue != null) return `${ownedByBetter(t, t.maxValue, 'minValue') ? '<' : ascii ? '<=' : '≤'} ${num(t.maxValue)}${u}`;
    if (t.minValue != null) return `${ownedByBetter(t, t.minValue, 'maxValue') ? '>' : ascii ? '>=' : '≥'} ${num(t.minValue)}${u}`;
    return '';
  });
}

// Benchmark ids are UUIDs (custom) or text slugs (seeded site benchmarks, e.g. d1-soc-dash40-d1-avg)
const BENCHMARK_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * True if the value is a well-formed benchmark id (UUID or seeded slug). Format only; existence is checked elsewhere.
 */
export function isValidBenchmarkId(value: string): boolean {
  return BENCHMARK_ID_PATTERN.test(value);
}

/** Whole-year age, or null when the birth date is missing, malformed or in the future (calculateAge throws). */
export function benchmarkAgeOn(birthDate: string | null | undefined): number | null {
  if (!birthDate) return null;
  try {
    return calculateAge(birthDate);
  } catch {
    return null;
  }
}

/** An `eq` target is met when the value is less than this far from it. */
export const EQ_TOLERANCE = 0.01;

/** The one "is the target met" rule for single-value benchmarks. */
export function meetsTarget(value: number, target: number, operator: 'lte' | 'gte' | 'eq'): boolean {
  switch (operator) {
    case 'lte':
      return value <= target;
    case 'gte':
      return value >= target;
    case 'eq':
      // rounded so that float noise cannot put a difference of exactly 0.01 inside the tolerance
      return Math.round(Math.abs(value - target) * 1e6) / 1e6 < EQ_TOLERANCE;
    default:
      throw new Error(`Invalid comparison operator: ${operator}`);
  }
}

/**
 * The one "does this benchmark apply to this athlete" test. A null gender / age bound / position applies to
 * everyone. Bounds are inclusive and 0 is a real bound. An unknown athlete age skips the age check; an unknown
 * athlete sex or position drops sex- or position-specific benchmarks. A position matches any of the athlete's.
 */
export function benchmarkApplies(
  benchmark: {
    gender?: string | null;
    ageMin?: number | null;
    ageMax?: number | null;
    position?: string | null;
    sport?: string | null;
  },
  athlete: { gender: string | null; age: number | null; positions?: string[] | null; sports?: string[] | null },
  // Team counts: an athlete of unknown age is not counted against an age-bounded benchmark
  { requireAge = false }: { requireAge?: boolean } = {},
): boolean {
  if (benchmark.gender != null && benchmark.gender.toLowerCase() !== athlete.gender?.toLowerCase()) return false;
  if (requireAge && athlete.age == null && (benchmark.ageMin != null || benchmark.ageMax != null)) return false;
  if (athlete.age != null) {
    if (benchmark.ageMin != null && athlete.age < benchmark.ageMin) return false;
    if (benchmark.ageMax != null && athlete.age > benchmark.ageMax) return false;
  }
  return (
    benchmark.position == null ||
    positionRank(benchmark.position, benchmark.sport, athlete.positions, mayAliasFootballFor(athlete.sports)) !== -1
  );
}

/**
 * Football synonyms (C -> OL) apply only to athletes who play football. No sports on file counts as unknown,
 * not "no", so football players who never filled in sports keep their aliases.
 */
export function mayAliasFootballFor(sports?: string[] | null): boolean {
  return !sports?.length || sports.some((s) => s.trim().toUpperCase() === 'FOOTBALL');
}

/** Football position synonyms -> the position codes the seeded football tier groups use. */
const FOOTBALL_POSITION_ALIASES: Record<string, string> = {
  CB: 'DB', S: 'DB', FS: 'DB', SS: 'DB',
  OT: 'OL', OG: 'OL', C: 'OL',
  DT: 'DL', NT: 'DL',
  ILB: 'LB', OLB: 'LB', MLB: 'LB',
};

/**
 * Index in the athlete's position list of the first position matching `rowPosition` (trimmed, case-insensitive),
 * or -1. On FOOTBALL rows a football synonym also matches (CB -> DB); the alias is not applied to other sports
 * (a basketball C is not an offensive lineman).
 */
export function positionRank(
  rowPosition: string,
  rowSport: string | null | undefined,
  athletePositions?: string[] | null,
  mayAliasFootball = true,
): number {
  const want = rowPosition.trim().toUpperCase();
  const football = mayAliasFootball && rowSport?.trim().toUpperCase() === 'FOOTBALL';
  return (athletePositions ?? []).findIndex((p) => {
    const have = p.trim().toUpperCase();
    return have === want || (football && FOOTBALL_POSITION_ALIASES[have] === want);
  });
}
