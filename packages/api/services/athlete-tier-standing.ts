/**
 * Where an athlete stands per metric in one organization: the tier comparison of their best verified result
 * (GET /api/analytics/benchmark-tiers), loaded for many metric codes with one query per table.
 */

import { and, eq, inArray } from 'drizzle-orm';
import { customBenchmarks, measurements, organizationBenchmarks, siteBenchmarks, users } from '@shared/schema';
import type { BenchmarkComparison } from '@shared/benchmark-types';
import { nextTierBoundary } from '@shared/benchmark-utils';
import { calculateAge, isUnderAgeOrUnknownDob } from '@shared/coppa-utils';
import { db } from '../db';
import { getMetricTypes } from '../utils/metric-type';
import { evaluateTierBenchmark, filterTierRowsForAthlete, selectTierGroup } from './benchmark-tiers';
import { matchTierGroup, type TierCandidateRow } from './eval-report/tier-match';

export interface MetricTierStanding {
  comparison: BenchmarkComparison | null;
  /** The value that reaches the next better tier; null at the top tier or without a tier comparison */
  nextTierBoundary: number | null;
  bestValue: number | null;
  /** YYYY-MM-DD of the best result (the latest day when the best value repeats) */
  bestDate: string | null;
  /** Single age-group "Average" row (no tier names), at the athlete's age on bestDate */
  averageComparison: { status: 'at_or_better' | 'below'; averageValue: number } | null;
}

const EMPTY: MetricTierStanding = {
  comparison: null, nextTierBoundary: null, bestValue: null, bestDate: null, averageComparison: null,
};

/** Whole-year age, or null when the birth date is missing, malformed or in the future (calculateAge throws). */
export function athleteAge(birthDate: string | null | undefined): number | null {
  if (!birthDate) return null;
  try {
    return calculateAge(birthDate);
  } catch {
    return null;
  }
}

/**
 * Standing per code for the athlete in `organizationId` (null: no organization, every code empty).
 * `requesterIsAthlete`: an athlete under 14 (or with no birth date) reading their own standing gets no tier
 * comparison or boundary (no tier names), only the average, best value and date.
 * Tier rows are the site benchmarks enabled for the organization plus its own custom benchmarks; results are
 * the athlete's verified measurements in that organization only.
 */
export async function getAthleteTierStandings(
  athleteId: string,
  organizationId: string | null,
  codes: string[],
  { requesterIsAthlete = false }: { requesterIsAthlete?: boolean } = {},
): Promise<Record<string, MetricTierStanding>> {
  const result: Record<string, MetricTierStanding> = Object.fromEntries(codes.map((c) => [c, { ...EMPTY }]));
  if (!organizationId || codes.length === 0) return result;

  const [siteRows, customRows, [athleteRow], measurementRows, metricTypes] = await Promise.all([
    db
      .select({ b: siteBenchmarks })
      .from(siteBenchmarks)
      .innerJoin(
        organizationBenchmarks,
        and(
          eq(organizationBenchmarks.benchmarkId, siteBenchmarks.id),
          eq(organizationBenchmarks.benchmarkType, 'site'),
          eq(organizationBenchmarks.organizationId, organizationId),
          eq(organizationBenchmarks.isEnabled, true),
        ),
      )
      .where(and(eq(siteBenchmarks.isActive, true), inArray(siteBenchmarks.metricCode, codes))),
    db
      .select({ b: customBenchmarks })
      .from(customBenchmarks)
      .innerJoin(
        organizationBenchmarks,
        and(
          eq(organizationBenchmarks.benchmarkId, customBenchmarks.id),
          eq(organizationBenchmarks.benchmarkType, 'custom'),
          eq(organizationBenchmarks.organizationId, organizationId),
          eq(organizationBenchmarks.isEnabled, true),
        ),
      )
      .where(
        and(
          eq(customBenchmarks.organizationId, organizationId),
          eq(customBenchmarks.isActive, true),
          inArray(customBenchmarks.metricCode, codes),
        ),
      ),
    db
      .select({ gender: users.gender, birthDate: users.birthDate, positions: users.positions, sports: users.sports })
      .from(users)
      .where(eq(users.id, athleteId)),
    // Verified only (the report path does not filter by verified, so a report may show another tier)
    db
      .select({ metric: measurements.metric, value: measurements.value, date: measurements.date })
      .from(measurements)
      .where(
        and(
          eq(measurements.userId, athleteId),
          inArray(measurements.metric, codes),
          eq(measurements.isVerified, true),
          eq(measurements.organizationId, organizationId),
        ),
      ),
    getMetricTypes(codes, organizationId),
  ]);

  const allRows = [
    ...siteRows.map(({ b }) => ({ ...b, _source: 'site' })),
    ...customRows.map(({ b }) => ({ ...b, _source: 'custom' })),
  ];
  const athlete = {
    gender: athleteRow?.gender ?? null,
    age: athleteAge(athleteRow?.birthDate),
    positions: athleteRow?.positions ?? null,
    sports: athleteRow?.sports ?? null,
  };
  const hideTiers = requesterIsAthlete && isUnderAgeOrUnknownDob(athleteRow?.birthDate ?? null, 14);

  for (const code of codes) {
    const lowerIsBetter = metricTypes[code] === 'lower_is_better';
    let best: { value: number; date: string } | null = null;
    for (const row of measurementRows) {
      const value = parseFloat(String(row.value));
      if (row.metric !== code || Number.isNaN(value)) continue;
      const better = best === null || (lowerIsBetter ? value < best.value : value > best.value);
      if (better || (value === best!.value && row.date > best!.date)) best = { value, date: row.date };
    }
    if (!best) continue;

    const rows = allRows.filter((r) => r.metricCode === code);
    // Narrow to the athlete's own sex / age / position groups first, so age-group sets pick the right group
    const tiers = selectTierGroup(filterTierRowsForAthlete(rows.filter((r) => r.tierGroupId != null), athlete));
    const comparison = tiers.length === 0 || hideTiers ? null : evaluateTierBenchmark(best.value, lowerIsBetter, tiers);

    // Age-group "Average" rows carry no tier group; matchTierGroup applies the eval report's strict rules
    // (Male/Female, sport, age 11-18 on the test date, both age bounds). First of the athlete's sports that matches.
    const averageRows = rows.filter((r) => r.tierGroupId == null) as TierCandidateRow[];
    let averageComparison: MetricTierStanding['averageComparison'] = null;
    for (const sport of averageRows.length > 0 ? athlete.sports ?? [] : []) {
      const match = matchTierGroup({
        metricCode: code,
        value: best.value,
        lowerIsBetter,
        athlete: { gender: athlete.gender, birthDate: athleteRow?.birthDate ?? null, sport },
        eventDate: best.date,
        candidates: averageRows,
      });
      if (match?.kind === 'average') {
        averageComparison = { status: match.status, averageValue: match.averageValue };
        break;
      }
    }

    result[code] = {
      comparison,
      nextTierBoundary: comparison ? nextTierBoundary(comparison.allTiers ?? [], comparison.tierOrder, lowerIsBetter) : null,
      bestValue: best.value,
      bestDate: best.date,
      averageComparison,
    };
  }
  return result;
}
