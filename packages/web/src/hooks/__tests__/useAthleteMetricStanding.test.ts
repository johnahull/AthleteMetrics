import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { AthleteOrgContext, type FilterMode } from '@/lib/athlete-org-context';
import { useAthleteMetricStanding } from '../useAthleteMetricStanding';

const mockFetch = vi.fn();
global.fetch = mockFetch;

const tierComparison = {
  benchmarkName: 'VJ', benchmarkValue: 27.5, athleteValue: 27.5, meetsOrExceeds: true, percentageDiff: 0,
  comparisonOperator: 'range', tierName: 'Good', nextTierName: 'Elite', distanceToNextTier: 2.5, isBestTier: false,
};

const empty = { comparison: null, nextTierBoundary: null, bestValue: null, bestDate: null, averageComparison: null };

function respond(urls: Record<string, unknown>) {
  mockFetch.mockImplementation(async (url: string) => {
    const key = Object.keys(urls).find((k) => String(url).includes(k));
    if (!key) return { ok: false, json: async () => ({ message: `unexpected ${url}` }) };
    return { ok: true, json: async () => urls[key] };
  });
}

const calls = (part: string) => mockFetch.mock.calls.map(([u]) => String(u)).filter((u) => u.includes(part));

const ONE_ORG = [{ id: 'org-9', name: 'Org 9' }];

function setup(
  filterMode: FilterMode,
  birthDate: string | null | undefined,
  metrics = ['VERTICAL_JUMP', 'FLY10_TIME'],
  organizations = ONE_ORG,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(AthleteOrgContext.Provider, { value: { filterMode, setFilterMode: () => {}, organizations } }, children),
    );
  return renderHook(() => useAthleteMetricStanding({ athleteId: 'ath-1', userId: 'user-1', metrics, birthDate }), { wrapper });
}

describe('useAthleteMetricStanding', () => {
  beforeEach(() => mockFetch.mockReset());

  it('14+: one batch call for the selected organization; tier where there is one, peer percentile for the rest', async () => {
    respond({
      '/api/analytics/benchmark-tiers': {
        comparisons: {
          VERTICAL_JUMP: { ...empty, comparison: tierComparison, nextTierBoundary: 30, bestValue: 27.5, bestDate: '2026-10-02' },
          FLY10_TIME: { ...empty, bestValue: 1.1, bestDate: '2026-09-01' },
        },
      },
      'peer-comparison-status': { optedIn: true, consentedAt: null },
      'peer-percentiles': { athleteId: 'ath-1', percentiles: [{ metric: 'FLY10_TIME', percentile: 80 }] },
    });
    const { result } = setup('org-9', '2008-01-01');

    await waitFor(() => expect(result.current.standings.FLY10_TIME).toBeDefined());
    expect(result.current.isYouth).toBe(false);
    expect(result.current.standings.VERTICAL_JUMP).toMatchObject({
      kind: 'tier', nextTierBoundary: 30, bestValue: 27.5, bestDate: '2026-10-02',
    });
    expect(result.current.standings.FLY10_TIME).toEqual({ kind: 'peer', percentile: 80, bestDate: '2026-09-01' });

    const tierCalls = calls('/api/analytics/benchmark-tiers');
    expect(tierCalls).toHaveLength(1);
    expect(tierCalls[0]).toContain('metrics=VERTICAL_JUMP%2CFLY10_TIME');
    expect(tierCalls[0]).toContain('organizationId=org-9');
    const peerCalls = calls('peer-percentiles');
    expect(peerCalls).toHaveLength(1);
    expect(peerCalls[0]).toContain('metrics=FLY10_TIME');
  });

  it('14+ not opted in: no peer percentiles', async () => {
    respond({
      '/api/analytics/benchmark-tiers': { comparisons: { VERTICAL_JUMP: empty, FLY10_TIME: empty } },
      'peer-comparison-status': { optedIn: false, consentedAt: null },
    });
    const { result } = setup('all', '2008-01-01');
    await waitFor(() => expect(calls('peer-comparison-status')).toHaveLength(1));
    expect(calls('/api/analytics/benchmark-tiers')[0]).not.toContain('organizationId');
    expect(calls('peer-percentiles')).toHaveLength(0);
    expect(result.current.standings).toEqual({});
  });

  it.each([
    ['under 14', '2015-01-01'],
    ['unknown birth date', null],
  ])('%s: above/below average only, never tiers or percentiles', async (_label, birthDate) => {
    respond({
      '/api/analytics/benchmark-tiers': {
        comparisons: {
          VERTICAL_JUMP: { ...empty, comparison: tierComparison, nextTierBoundary: 30, bestValue: 27.5, bestDate: '2026-10-02' },
          FLY10_TIME: { ...empty, bestValue: 1.1, bestDate: '2026-09-01', averageComparison: { status: 'below', averageValue: 1.0 } },
        },
      },
    });
    const { result } = setup('all', birthDate);
    await waitFor(() => expect(result.current.standings.FLY10_TIME).toBeDefined());
    expect(result.current.isYouth).toBe(true);
    expect(result.current.standings).toEqual({
      FLY10_TIME: { kind: 'average', status: 'below', bestDate: '2026-09-01' },
    });
    expect(calls('peer-')).toHaveLength(0);
  });

  it("'personal' filter: no tier request", async () => {
    respond({ 'peer-comparison-status': { optedIn: false, consentedAt: null } });
    setup('personal', '2008-01-01');
    await waitFor(() => expect(calls('peer-comparison-status')).toHaveLength(1));
    expect(calls('/api/analytics/benchmark-tiers')).toHaveLength(0);
  });

  it("'all' with more than one organization: no standing (the best result may not be the card's)", async () => {
    respond({
      '/api/analytics/benchmark-tiers': { comparisons: {} },
      'peer-comparison-status': { optedIn: true, consentedAt: null },
      'peer-percentiles': { athleteId: 'ath-1', percentiles: [{ metric: 'FLY10_TIME', percentile: 80 }] },
    });
    const { result } = setup('all', '2008-01-01', undefined, [...ONE_ORG, { id: 'org-2', name: 'Org 2' }]);
    await waitFor(() => expect(calls('peer-comparison-status')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls('/api/analytics/benchmark-tiers')).toHaveLength(0);
    expect(calls('peer-percentiles')).toHaveLength(0);
    expect(result.current.standings).toEqual({});
  });

  it("one selected organization of several: standing shown", async () => {
    respond({
      '/api/analytics/benchmark-tiers': {
        comparisons: { VERTICAL_JUMP: { ...empty, comparison: tierComparison, nextTierBoundary: 30, bestValue: 27.5, bestDate: '2026-10-02' } },
      },
      'peer-comparison-status': { optedIn: false, consentedAt: null },
    });
    const { result } = setup('org-9', '2008-01-01', ['VERTICAL_JUMP'], [...ONE_ORG, { id: 'org-2', name: 'Org 2' }]);
    await waitFor(() => expect(result.current.standings.VERTICAL_JUMP?.kind).toBe('tier'));
  });
});
