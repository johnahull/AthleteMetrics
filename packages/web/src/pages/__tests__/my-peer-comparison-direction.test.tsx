import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', athleteId: 'a1' }, isLoading: false, organizationContext: null }),
}));
vi.mock('@/hooks/useAthleteContext', () => ({ useAthleteContext: () => ({ athleteId: 'a1', isLoading: false }) }));
vi.mock('@/hooks/useAthleteDashboardData', () => ({
  useAthleteDashboardData: () => ({ data: { availableMetrics: ['MILE_RUN', 'FLY10_TIME'] }, isLoading: false }),
}));
vi.mock('@/hooks/useAthleteProfile', () => ({ useAthleteProfile: () => ({ data: null }) }));
vi.mock('@/hooks/usePeerComparison', () => ({
  usePeerComparisonStatus: () => ({ data: { optedIn: true }, isLoading: false }),
  usePeerPercentiles: () => ({
    data: { percentiles: [{ metric: 'MILE_RUN', percentile: 80 }, { metric: 'FLY10_TIME', percentile: 60 }] },
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock('@/hooks/useAthleteMetricExplanations', () => ({ useAthleteMetricExplanations: () => ({ explanations: {} }) }));
// MILE_RUN is not in the hard-coded lower-is-better list: only its type says lower is better
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({ labels: {}, getLabel: (c: string) => c, formats: {}, types: { MILE_RUN: 'lower_is_better' }, isLoading: false }),
}));
vi.mock('@/components/athlete/PeerComparisonFilters', () => ({ PeerComparisonFilters: () => null }));
vi.mock('@/components/athlete/PeerMetricCard', () => ({
  PeerMetricCard: ({ result, lowerIsBetter, benchmark }: { result: { metric: string }; lowerIsBetter?: boolean; benchmark?: { benchmarkName: string } }) => (
    <div data-testid={`card-${result.metric}`}>{lowerIsBetter ? 'lower' : 'higher'} {benchmark?.benchmarkName}</div>
  ),
}));

import MyPeerComparisonPage from '../my-peer-comparison';
import { AthleteOrgContext } from '@/lib/athlete-org-context';

describe('MyPeerComparisonPage: metric direction', () => {
  it('takes lower-is-better from the metric list for a metric outside the built-in list', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MyPeerComparisonPage />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('card-MILE_RUN')).toHaveTextContent('lower');
    expect(screen.getByTestId('card-FLY10_TIME')).toHaveTextContent('lower');
  });
});

describe('MyPeerComparisonPage: organization the athlete looks at', () => {
  const organizations = [{ id: 'org-1', name: 'Alpha Club' }, { id: 'org-2', name: 'Beta School' }];
  const show = (filterMode: string) => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify([{ metricCode: 'MILE_RUN', benchmarkName: 'Varsity mile' }])));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AthleteOrgContext.Provider value={{ filterMode, setFilterMode: () => {}, organizations }}>
          <MyPeerComparisonPage />
        </AthleteOrgContext.Provider>
      </QueryClientProvider>,
    );
    return fetchMock;
  };

  it('shows the benchmark status of the chosen organization', async () => {
    const fetchMock = show('org-2');
    expect(await screen.findByText(/Varsity mile/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/organizations/org-2/athletes/a1/benchmark-status');
    expect(screen.queryByText(/Choose an organization/)).not.toBeInTheDocument();
  });

  it('asks to choose an organization under "All Organizations" and reads no benchmark status', () => {
    const fetchMock = show('all');
    expect(screen.getByText(/Choose an organization/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
