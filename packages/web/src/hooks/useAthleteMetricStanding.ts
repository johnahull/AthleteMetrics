/**
 * Where the athlete stands per metric, for the dashboard cards (verified results only).
 *
 * One batch call to /api/analytics/benchmark-tiers for the organization picked in the org switcher (none for
 * 'personal', the server's default organization for 'all'). No standing at all for 'all' when the athlete has
 * more than one organization: the standing's best result is from one organization, the card's from all of them.
 * - 14+: the tier of the best result; metrics without a tier fall back to the peer percentile, only when the
 *   athlete opted in to peer comparison.
 * - Under 14 or unknown birth date (fails closed): above / below the age-group average only. No tier names,
 *   no percentiles.
 */

import { useContext, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { BenchmarkComparison } from '@shared/benchmark-types';
import { isUnderAgeOrUnknownDob } from '@shared/coppa-utils';
import { AthleteOrgContext } from '@/lib/athlete-org-context';
import { usePeerComparisonStatus, usePeerPercentiles } from './usePeerComparison';

/** Server limit per request; shortcut: extra metrics get no standing, raise when a dashboard shows more than 30 */
const MAX_METRICS = 30;

interface TierStandingResponse {
  comparisons: Record<string, {
    comparison: BenchmarkComparison | null;
    nextTierBoundary: number | null;
    bestValue: number | null;
    bestDate: string | null;
    averageComparison: { status: 'at_or_better' | 'below'; averageValue: number } | null;
  }>;
}

export type MetricStanding =
  | { kind: 'tier'; comparison: BenchmarkComparison; nextTierBoundary: number | null; bestValue: number; bestDate: string }
  | { kind: 'average'; status: 'at_or_better' | 'below'; bestDate: string }
  | { kind: 'peer'; percentile: number; bestDate: string | null };

export function useAthleteMetricStanding({
  athleteId,
  userId,
  metrics: allMetrics,
  birthDate,
}: {
  athleteId: string | undefined;
  userId: string | undefined;
  metrics: string[];
  birthDate: string | null | undefined;
}): { standings: Record<string, MetricStanding>; isYouth: boolean } {
  const isYouth = isUnderAgeOrUnknownDob(birthDate, 14);
  const orgContext = useContext(AthleteOrgContext);
  const filterMode = orgContext?.filterMode ?? 'all';
  const mixedOrgs = filterMode === 'all' && (orgContext?.organizations.length ?? 0) > 1;
  const metrics = useMemo(() => (mixedOrgs ? [] : allMetrics), [mixedOrgs, allMetrics]);
  const skipTiers = filterMode === 'personal';
  const organizationId = filterMode !== 'all' && filterMode !== 'personal' ? filterMode : undefined;
  const codes = metrics.slice(0, MAX_METRICS);

  const tiers = useQuery<TierStandingResponse>({
    queryKey: ['/api/analytics/benchmark-tiers', athleteId, codes, organizationId],
    queryFn: async () => {
      const params = new URLSearchParams({ athleteId: athleteId!, metrics: codes.join(',') });
      if (organizationId) params.set('organizationId', organizationId);
      const response = await fetch(`/api/analytics/benchmark-tiers?${params}`, { credentials: 'include' });
      if (!response.ok) throw new Error('Failed to fetch benchmark tiers');
      return response.json();
    },
    enabled: !!athleteId && codes.length > 0 && !skipTiers,
    staleTime: 5 * 60 * 1000,
  });
  const comparisons = useMemo(() => tiers.data?.comparisons ?? {}, [tiers.data]);
  const tiersSettled = skipTiers || tiers.isSuccess || tiers.isError;

  const status = usePeerComparisonStatus(userId, { enabled: !isYouth });
  const peerCodes = useMemo(
    () => (tiersSettled ? metrics.filter((code) => !comparisons[code]?.comparison) : []),
    [metrics, tiersSettled, comparisons],
  );
  const peers = usePeerPercentiles(athleteId, peerCodes, undefined, {
    enabled: !isYouth && status.data?.optedIn === true && peerCodes.length > 0,
  });

  const standings = useMemo(() => {
    const out: Record<string, MetricStanding> = {};
    for (const code of metrics) {
      const c = comparisons[code];
      if (isYouth) {
        if (c?.averageComparison && c.bestDate) out[code] = { kind: 'average', status: c.averageComparison.status, bestDate: c.bestDate };
      } else if (c?.comparison && c.bestValue != null && c.bestDate) {
        out[code] = { kind: 'tier', comparison: c.comparison, nextTierBoundary: c.nextTierBoundary, bestValue: c.bestValue, bestDate: c.bestDate };
      }
    }
    if (!isYouth) {
      for (const p of peers.data?.percentiles ?? []) {
        // A negative percentile means not enough peers
        if (p.percentile >= 0 && peerCodes.includes(p.metric)) {
          out[p.metric] = { kind: 'peer', percentile: p.percentile, bestDate: comparisons[p.metric]?.bestDate ?? null };
        }
      }
    }
    return out;
  }, [metrics, isYouth, comparisons, peers.data, peerCodes]);

  return { standings, isYouth };
}
