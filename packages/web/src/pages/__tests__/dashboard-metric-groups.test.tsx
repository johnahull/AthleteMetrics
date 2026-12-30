/**
 * Coach dashboard, team/org view: the "best in last 30 days" cards sit under category headings.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import Dashboard from '../dashboard';

const metricsState = vi.hoisted(() => ({
  metrics: [] as Array<{ code: string; label: string; unit: string; category?: string; metricType?: string }>,
  isLoading: false,
}));
const stats = vi.hoisted(() => ({
  totalAthletes: 1, activeAthletes: 1, totalTeams: 1,
  bestDASH_40YDLast30Days: { value: '4.88', userName: 'Ann Fast' },
  bestVERTICAL_JUMPLast30Days: { value: '26.5', userName: 'Bo High' },
  bestTRACK_XLast30Days: { value: '9', userName: 'Cy Track' },
} as Record<string, unknown>));

vi.mock('@tanstack/react-query', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-query')>()),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) =>
    queryKey[0] === '/api/analytics/dashboard'
      ? { data: stats, isLoading: false, error: null }
      : { data: undefined, isLoading: false, error: null },
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'c1', role: 'coach', isSiteAdmin: false },
    organizationContext: 'org-1',
    userOrganizations: [{ organizationId: 'org-1', role: 'coach' }],
  }),
}));
vi.mock('@/lib/org-roles', async (orig) => ({ ...(await orig<typeof import('@/lib/org-roles')>()), anyOrgGrants: () => false }));
vi.mock('@/components/athlete/add-note-dialog-provider', () => ({ useAddNoteDialog: () => ({ openAddNote: vi.fn() }) }));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => metricsState }));
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({ getLabel: (c: string) => c, getUnit: () => '', formats: {}, types: {}, labels: {}, isLoading: false }),
}));
vi.mock('@/hooks/useAthleteDashboardData', () => ({ useAthleteDashboardData: () => ({ data: null, isLoading: false }) }));
vi.mock('@/hooks/use-dashboard-trends', () => ({ useDashboardTrends: () => ({ data: null, isLoading: false }) }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useContextualLabels', () => ({ useContextualLabels: () => ({}) }));
vi.mock('@/hooks/useDashboardScope', () => ({
  useDashboardScope: () => ({
    scope: { view: 'organization', teamId: null, athleteId: null, timeframe: '30d' },
    setTeamScope: vi.fn(), setAthleteScope: vi.fn(), setTimeframe: vi.fn(), resetScope: vi.fn(),
    getQueryParams: () => ({}),
  }),
}));
// Widgets that are not under test render nothing
vi.mock('@/components/kpi-card-with-trend', () => ({ KPICardWithTrend: () => null }));
vi.mock('@/components/measurements-timeline', () => ({ MeasurementsTimeline: () => null }));
vi.mock('@/components/dashboard/DashboardScopeSelector', () => ({ DashboardScopeSelector: () => null }));
vi.mock('@/components/dashboard/DashboardTimeframeFilter', () => ({ DashboardTimeframeFilter: () => null }));
vi.mock('@/components/dashboard/DashboardWellnessSection', () => ({ DashboardWellnessSection: () => null }));
vi.mock('@/components/dashboard/LeaderboardWidget', () => ({ LeaderboardWidget: () => null }));
vi.mock('@/components/dashboard/MostImprovedCard', () => ({ MostImprovedCard: () => null }));
vi.mock('@/components/dashboard/AtRiskAthletesAlert', () => ({ AtRiskAthletesAlert: () => null }));
vi.mock('@/components/dashboard/DashboardTrendsChart', () => ({ DashboardTrendsChart: () => null }));
vi.mock('@/components/dashboard/ParentLinkRequestsWidget', () => ({ ParentLinkRequestsWidget: () => null }));
vi.mock('@/components/athlete/AthleteRunCards', () => ({ AthleteRunCards: () => null }));

const cfg = (code: string, category: string, metricType = 'lower_is_better') => ({ code, label: code, unit: '', category, metricType });

describe('Dashboard team view metric cards by category', () => {
  beforeEach(() => {
    metricsState.isLoading = false;
    metricsState.metrics = [cfg('VERTICAL_JUMP', 'Power', 'higher_is_better'), cfg('TRACK_X', 'power', 'tracking'), cfg('DASH_40YD', 'speed')];
  });

  it('groups the best-in-30-days cards under headings and leaves tracking metrics out', () => {
    render(<Dashboard />);
    const groups = screen.getAllByTestId(/^metric-group-/);
    expect(groups.map((g) => g.querySelector('h2')?.textContent)).toEqual(['Speed', 'Power']);
    expect(within(groups[0]).getByTestId('stat-best-dash_40yd')).toHaveTextContent('4.88');
    expect(within(groups[0]).getByTestId('stat-best-dash_40yd-athlete')).toHaveTextContent('Ann Fast');
    expect(within(groups[1]).getByTestId('stat-best-vertical_jump')).toHaveTextContent('26.5');
    expect(screen.queryByTestId('stat-best-track_x')).not.toBeInTheDocument();
  });

  it('shows four skeleton cards and no headings while the metrics load', () => {
    metricsState.isLoading = true;
    metricsState.metrics = [];
    const { container } = render(<Dashboard />);
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(4);
    expect(screen.queryByTestId(/^metric-group-/)).not.toBeInTheDocument();
  });
});
