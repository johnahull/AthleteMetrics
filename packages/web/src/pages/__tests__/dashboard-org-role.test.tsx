/**
 * Organization analytics on /dashboard are for coaches and org admins of the CURRENT organization.
 * The role there decides, never the session role (the role in the first organization by name).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import Dashboard from '../dashboard';

const state = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  orgRole: 'athlete',
  enabled: {} as Record<string, boolean>,
  trendsOrg: undefined as string | null | undefined,
  setLocation: vi.fn(),
  memberships: undefined as null | undefined,
  organizationsError: false,
  organizationsLoading: false,
  refetch: vi.fn(),
}));

vi.mock('@tanstack/react-query', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-query')>()),
  useQuery: ({ queryKey, enabled }: { queryKey: unknown[]; enabled?: boolean }) => {
    state.enabled[String(queryKey[0])] = enabled !== false;
    return { data: undefined, isLoading: false, error: null };
  },
}));
vi.mock('wouter', () => ({ useLocation: () => ['/dashboard', state.setLocation] }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: state.user,
    organizationContext: 'org-2',
    userOrganizations: state.memberships === null ? null : [
      { organizationId: 'org-1', role: state.user.role },
      ...(state.orgRole ? [{ organizationId: 'org-2', role: state.orgRole }] : []),
    ],
    organizationsError: state.organizationsError,
    organizationsLoading: state.organizationsLoading,
    refetchOrganizations: state.refetch,
  }),
}));
vi.mock('@/components/athlete/add-note-dialog-provider', () => ({ useAddNoteDialog: () => ({ openAddNote: vi.fn() }) }));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => ({ metrics: [], isLoading: false }) }));
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({ getLabel: (c: string) => c, getUnit: () => '', formats: {} }),
}));
vi.mock('@/hooks/useAthleteProfile', () => ({ useAthleteProfile: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAthleteDashboardData', () => ({ useAthleteDashboardData: () => ({ data: null }) }));
vi.mock('@/hooks/use-dashboard-trends', () => ({
  useDashboardTrends: (organizationId: string | null) => {
    state.trendsOrg = organizationId;
    return { data: null, isLoading: false };
  },
}));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useContextualLabels', () => ({ useContextualLabels: () => ({}) }));
vi.mock('@/hooks/useDashboardScope', () => ({
  useDashboardScope: () => ({
    scope: { view: 'organization', teamId: null, athleteId: null, timeframe: '30d' },
    getQueryParams: () => ({}),
  }),
}));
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

describe('Dashboard organization role gate', () => {
  beforeEach(() => {
    state.enabled = {};
    state.trendsOrg = undefined;
    state.setLocation.mockClear();
    state.refetch.mockClear();
    state.memberships = undefined;
    state.organizationsError = false;
    state.organizationsLoading = false;
  });

  it('asks for no organization analytics when a coach elsewhere is an athlete here', () => {
    state.user = { id: 'u1', role: 'coach', isSiteAdmin: false };
    state.orgRole = 'athlete';
    render(<Dashboard />);
    expect(state.enabled['/api/analytics/dashboard']).toBe(false);
    expect(state.enabled['/api/measurements']).toBe(false);
    expect(state.trendsOrg).toBeNull();
    expect(state.setLocation).toHaveBeenCalledWith('/athletes/u1');
    expect(screen.queryByText('Dashboard Overview')).not.toBeInTheDocument();
  });

  it('shows the dashboard when an athlete elsewhere is a coach here', () => {
    state.user = { id: 'u1', role: 'athlete', athleteId: 'u1', isSiteAdmin: false };
    state.orgRole = 'coach';
    render(<Dashboard />);
    expect(state.enabled['/api/analytics/dashboard']).toBe(true);
    expect(state.trendsOrg).toBe('org-2');
    expect(state.setLocation).not.toHaveBeenCalled();
    expect(screen.getByText('Dashboard Overview')).toBeInTheDocument();
  });

  it('sends a parent of this organization who can use parent pages to the parent dashboard', () => {
    state.user = { id: 'u1', role: 'coach', isSiteAdmin: false, hasLinkedChildren: true };
    state.orgRole = 'parent';
    render(<Dashboard />);
    expect(state.enabled['/api/analytics/dashboard']).toBe(false);
    expect(state.setLocation).toHaveBeenCalledWith('/parent-dashboard');
  });

  it('does not loop a parent without parent pages: shows no access instead', () => {
    state.user = { id: 'u1', role: 'coach', isSiteAdmin: false };
    state.orgRole = 'parent';
    render(<Dashboard />);
    expect(state.setLocation).not.toHaveBeenCalled();
    expect(screen.getByText(/no access to this organization/i)).toBeInTheDocument();
  });

  it('lets a guest of this organization view', () => {
    state.user = { id: 'u1', role: 'athlete', isSiteAdmin: false };
    state.orgRole = 'guest';
    render(<Dashboard />);
    expect(state.enabled['/api/analytics/dashboard']).toBe(true);
    expect(state.setLocation).not.toHaveBeenCalled();
    expect(screen.getByText('Dashboard Overview')).toBeInTheDocument();
  });

  it('says there is no access to an organization the user is not a member of', () => {
    state.user = { id: 'u1', role: 'coach', isSiteAdmin: false };
    state.orgRole = '';
    render(<Dashboard />);
    expect(state.enabled['/api/analytics/dashboard']).toBe(false);
    expect(state.enabled['/api/measurements']).toBe(false);
    expect(screen.getByText(/no access to this organization/i)).toBeInTheDocument();
  });

  it('shows a skeleton, without redirecting, while memberships load', () => {
    state.user = { id: 'u1', role: 'athlete', isSiteAdmin: false };
    state.memberships = null;
    state.organizationsLoading = true;
    render(<Dashboard />);
    expect(screen.getByTestId('dashboard-skeleton')).toBeInTheDocument();
    expect(state.enabled['/api/analytics/dashboard']).toBe(false);
    expect(state.setLocation).not.toHaveBeenCalled();
  });

  it('shows an error with retry when memberships fail to load', () => {
    state.user = { id: 'u1', role: 'athlete', isSiteAdmin: false };
    state.memberships = null;
    state.organizationsError = true;
    render(<Dashboard />);
    expect(state.enabled['/api/measurements']).toBe(false);
    expect(state.setLocation).not.toHaveBeenCalled();
    screen.getByRole('button', { name: /try again/i }).click();
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });
});
