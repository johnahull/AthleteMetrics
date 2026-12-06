/**
 * My Dashboard: standing per metric card and the under-14 peer card rule.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import MyDashboardPage from '../my-dashboard';

const profile = vi.hoisted(() => ({ birthDate: null as string | null }));
const standingHook = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-query', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: undefined }),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', athleteId: 'a1', firstName: 'A', lastName: 'B' }, isLoading: false, organizationContext: null }),
}));
vi.mock('@/hooks/useAthleteContext', () => ({ useAthleteContext: () => ({ athleteId: 'a1', isLoading: false }) }));
vi.mock('@/hooks/useAthleteDashboardData', () => ({
  useAthleteDashboardData: () => ({
    data: {
      measurements: [{ metric: 'VERTICAL_JUMP', value: 27.5, date: new Date().toISOString().slice(0, 10) }],
      personalRecords: [],
      availableMetrics: ['VERTICAL_JUMP'],
      measurementsThisMonth: 1,
      lastMeasurementDate: null,
    },
    isLoading: false,
    isError: false,
  }),
}));
vi.mock('@/hooks/useAthleteProfile', () => ({
  useAthleteProfile: () => ({ data: { id: 'a1', firstName: 'A', lastName: 'B', fullName: 'A B', birthDate: profile.birthDate } }),
}));
vi.mock('@/hooks/useAthleteMetricStanding', () => ({ useAthleteMetricStanding: standingHook }));
vi.mock('@/hooks/useAthleteWellnessStatus', () => ({ useAthleteWellnessStatus: () => ({ data: null }) }));
vi.mock('@/hooks/useGoals', () => ({ useActiveGoals: () => ({ data: [] }), GoalStatus: {}, GoalType: {} }));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => ({ metrics: [] }) }));
vi.mock('@/hooks/useAthleteMetricExplanations', () => ({ useAthleteMetricExplanations: () => ({ explanations: {} }) }));
vi.mock('@/components/athlete/MetricProgressCard', () => ({
  MetricProgressCard: (p: { metric: string; standing?: { kind: string } }) => (
    <div data-testid={`card-${p.metric}`} data-standing={p.standing?.kind ?? ''} />
  ),
}));
vi.mock('@/components/athlete/PeerComparisonCard', () => ({ PeerComparisonCard: () => <div data-testid="peer-card" /> }));
vi.mock('@/components/athlete/AthleteHomeHero', () => ({ AthleteHomeHero: () => null }));
vi.mock('@/components/athlete/FormReviewsCard', () => ({ FormReviewsCard: () => null }));
vi.mock('@/components/athlete/LastSessionCard', () => ({ LastSessionCard: () => null }));
vi.mock('@/components/athlete/FourWeekRecapCard', () => ({ FourWeekRecapCard: () => null }));
vi.mock('@/components/athlete/WellnessStatusCard', () => ({ WellnessStatusCard: () => null }));
vi.mock('@/components/athlete/PendingTasksBanner', () => ({ PendingTasksBanner: () => null }));
vi.mock('@/components/athlete/SprintRunsCard', () => ({ SprintRunsCard: () => null }));
vi.mock('@/components/athlete/AchievementsCard', () => ({ AchievementsCard: () => null }));
vi.mock('@/components/athlete/GoalProgressCard', () => ({ GoalProgressCard: () => null }));

describe('MyDashboardPage insights', () => {
  beforeEach(() => {
    standingHook.mockReturnValue({ standings: { VERTICAL_JUMP: { kind: 'tier' } }, isYouth: false });
  });

  it('passes the standing to the metric card', () => {
    profile.birthDate = '2008-01-01';
    render(<MyDashboardPage />);
    expect(screen.getByTestId('card-VERTICAL_JUMP')).toHaveAttribute('data-standing', 'tier');
    expect(standingHook).toHaveBeenCalledWith(expect.objectContaining({ athleteId: 'a1', userId: 'u1', birthDate: '2008-01-01' }));
  });

  it('shows the peer card at 14+', () => {
    profile.birthDate = '2008-01-01';
    render(<MyDashboardPage />);
    expect(screen.getByTestId('peer-card')).toBeInTheDocument();
  });

  it.each([['under 14', '2015-01-01'], ['unknown birth date', null]])('hides the peer card: %s', (_l, birthDate) => {
    profile.birthDate = birthDate;
    render(<MyDashboardPage />);
    expect(screen.queryByTestId('peer-card')).not.toBeInTheDocument();
  });
});
