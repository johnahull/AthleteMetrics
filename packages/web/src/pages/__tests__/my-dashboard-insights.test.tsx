/**
 * My Dashboard: standing per metric card and the under-14 peer card rule.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import MyDashboardPage from '../my-dashboard';
import { AthleteOrgContext } from '@/lib/athlete-org-context';

const profile = vi.hoisted(() => ({ birthDate: null as string | null }));
const goalsState = vi.hoisted(() => ({ isSuccess: true }));
const standingHook = vi.hoisted(() => vi.fn());
const today = new Date().toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const dash = vi.hoisted(() => ({ metrics: ['VERTICAL_JUMP'] as string[], dates: {} as Record<string, string> }));
const metricsState = vi.hoisted(() => ({ metrics: [] as Array<{ code: string; label: string; unit: string; category?: string }>, isLoading: false }));
const auth = vi.hoisted(() => ({ organizationContext: null as string | null }));
const sessions = vi.hoisted(() => ({ available: true }));

vi.mock('@tanstack/react-query', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: undefined }),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', athleteId: 'a1', firstName: 'A', lastName: 'B' }, isLoading: false, organizationContext: auth.organizationContext }),
}));
vi.mock('@/lib/family-sessions-api', () => ({ useFamilySessionAccess: () => ({ data: { available: sessions.available } }) }));
vi.mock('@/hooks/useAthleteContext', () => ({ useAthleteContext: () => ({ athleteId: 'a1', isLoading: false }) }));
vi.mock('@/hooks/useAthleteDashboardData', () => ({
  useAthleteDashboardData: () => ({
    data: {
      measurements: dash.metrics.map((metric) => ({ metric, value: 27.5, date: dash.dates[metric] ?? new Date().toISOString().slice(0, 10) })),
      personalRecords: [],
      availableMetrics: dash.metrics,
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
vi.mock('@/hooks/useGoals', () => ({ useActiveGoals: () => ({ data: goalsState.isSuccess ? [] : undefined, isSuccess: goalsState.isSuccess }), GoalStatus: {}, GoalType: {} }));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => metricsState }));
vi.mock('@/hooks/useAthleteMetricExplanations', () => ({ useAthleteMetricExplanations: () => ({ explanations: {} }) }));
vi.mock('@/components/athlete/MetricProgressCard', () => ({
  MetricProgressCard: (p: { metric: string; standing?: { kind: string } }) => (
    <div data-testid={`card-${p.metric}`} data-standing={p.standing?.kind ?? ''} />
  ),
}));
vi.mock('@/components/athlete/PeerComparisonCard', () => ({ PeerComparisonCard: () => <div data-testid="peer-card" /> }));
vi.mock('@/components/athlete/AthleteHomeHero', () => ({ AthleteHomeHero: () => <div data-testid="hero" /> }));
vi.mock('@/components/athlete/FormReviewsCard', () => ({ FormReviewsCard: (p: { show: string }) => <div data-testid={`form-reviews-${p.show}`} /> }));
vi.mock('@/components/athlete/LastSessionCard', () => ({ LastSessionCard: () => <div data-testid="last-session" /> }));
vi.mock('@/components/athlete/FourWeekRecapCard', () => ({ FourWeekRecapCard: () => <div data-testid="four-week" /> }));
vi.mock('@/components/athlete/PendingTasksBanner', () => ({ PendingTasksBanner: () => <div data-testid="wellness-strip" /> }));
vi.mock('@/components/athlete/SprintRunsCard', () => ({ SprintRunsCard: () => null }));
vi.mock('@/components/athlete/AchievementsCard', () => ({
  AchievementsCard: (p: { organizationId: string }) => <div data-testid="achievements">{p.organizationId}</div>,
}));
vi.mock('@/components/athlete/AthleteRunCards', () => ({ AthleteRunCards: () => <div data-testid="runs" /> }));
vi.mock('@/components/athlete/GoalProgressCard', () => ({ GoalProgressCard: () => null }));

describe('MyDashboardPage insights', () => {
  beforeEach(() => {
    dash.metrics = ['VERTICAL_JUMP'];
    dash.dates = {};
    metricsState.metrics = [];
    sessions.available = true;
    auth.organizationContext = null;
    metricsState.isLoading = false;
    standingHook.mockReturnValue({ standings: { VERTICAL_JUMP: { kind: 'tier' } }, isYouth: false });
  });

  it('passes the standing to the metric card', () => {
    profile.birthDate = '2008-01-01';
    render(<MyDashboardPage />);
    expect(screen.getByTestId('card-VERTICAL_JUMP')).toHaveAttribute('data-standing', 'tier');
    expect(standingHook).toHaveBeenCalledWith(expect.objectContaining({ athleteId: 'a1', userId: 'u1', birthDate: '2008-01-01' }));
  });

  const follows = (a: string, b: string) =>
    screen.getByTestId(a).compareDocumentPosition(screen.getByTestId(b)) === Node.DOCUMENT_POSITION_FOLLOWING;

  it('orders the dashboard blocks', () => {
    profile.birthDate = '2008-01-01';
    auth.organizationContext = 'org-1';
    dash.metrics = ['VERTICAL_JUMP', 'DASH_40YD'];
    dash.dates = { DASH_40YD: addDays(today, -200) };
    render(<MyDashboardPage />);
    const order = [
      screen.getByTestId('hero'),
      screen.getByTestId('wellness-strip'),
      screen.getByTestId('form-reviews-new'),
      screen.getByTestId('last-session'),
      screen.getByTestId('four-week'),
      screen.getByRole('heading', { name: 'My Goals' }),
      screen.getByTestId('card-VERTICAL_JUMP'),
      screen.getByTestId('older-tests'),
      screen.getByTestId('runs'),
      screen.getByTestId('form-reviews-older'),
      screen.getByTestId('peer-card'),
      screen.getByTestId('achievements'),
      screen.getByText('Ready for your next session?'),
    ];
    order.slice(1).forEach((el, i) => expect(order[i].compareDocumentPosition(el)).toBe(Node.DOCUMENT_POSITION_FOLLOWING));
  });

  it('shows the wellness strip in the empty state', () => {
    profile.birthDate = '2008-01-01';
    dash.metrics = [];
    render(<MyDashboardPage />);
    expect(screen.getByText('No verified results yet')).toBeInTheDocument();
    const order = [
      screen.getByTestId('hero'),
      screen.getByTestId('wellness-strip'),
      screen.getByTestId('form-reviews-new'),
      screen.getByText('No verified results yet'),
      screen.getByTestId('form-reviews-older'),
    ];
    order.slice(1).forEach((el, i) => expect(order[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  });

  it('shows no goals as one row with a Set a Goal link', () => {
    profile.birthDate = '2008-01-01';
    render(<MyDashboardPage />);
    expect(screen.getByRole('link', { name: 'Set a Goal' })).toHaveAttribute('href', '/my-goals');
    expect(screen.queryByText('Set your first goal to track progress')).not.toBeInTheDocument();
  });

  it('renders no compact row when there is neither a peer card nor achievements', () => {
    profile.birthDate = '2015-01-01';
    render(<MyDashboardPage />);
    expect(screen.queryByTestId('compact-cards')).not.toBeInTheDocument();
  });

  it('links the session box to My sessions only when sessions are available', () => {
    profile.birthDate = '2008-01-01';
    const { unmount } = render(<MyDashboardPage />);
    expect(screen.getByRole('link', { name: /Ready for your next session/ })).toHaveAttribute('href', '/my-sessions');
    unmount();
    sessions.available = false;
    render(<MyDashboardPage />);
    expect(screen.queryByText(/Ready for your next session/)).not.toBeInTheDocument();
  });

  it('does not claim there are no goals before they have loaded', () => {
    profile.birthDate = '2008-01-01';
    goalsState.isSuccess = false;
    render(<MyDashboardPage />);
    expect(screen.queryByText(/no active goals/i)).not.toBeInTheDocument();
    goalsState.isSuccess = true;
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

  describe('metric cards by category', () => {
    const cfg = (code: string, category?: string) => ({ code, label: code, unit: '', category });
    const headings = () => screen.queryAllByRole('heading', { level: 2 }).map((h) => h.textContent);

    it('groups the cards under category headings, newest test first inside a group', () => {
      profile.birthDate = '2008-01-01';
      dash.metrics = ['VERTICAL_JUMP', 'DASH_40YD', 'FLY10_TIME', 'AGILITY_5105'];
      dash.dates = { DASH_40YD: addDays(today, -10), FLY10_TIME: today };
      metricsState.metrics = dash.metrics.map((c) => cfg(c, c === 'VERTICAL_JUMP' ? 'Power' : c === 'AGILITY_5105' ? 'agility' : 'speed'));
      render(<MyDashboardPage />);
      expect(headings()).toEqual(expect.arrayContaining(['Speed', 'Agility', 'Power']));
      expect(headings().filter((h) => ['Speed', 'Agility', 'Power'].includes(h!))).toEqual(['Speed', 'Agility', 'Power']);
      const speed = screen.getByTestId('metric-group-speed');
      expect([...speed.querySelectorAll('[data-testid^="card-"]')].map((n) => n.getAttribute('data-testid'))).toEqual(['card-FLY10_TIME', 'card-DASH_40YD']);
    });

    it('shows a flat grid without headings while the metric categories load', () => {
      profile.birthDate = '2008-01-01';
      dash.metrics = ['VERTICAL_JUMP', 'DASH_40YD'];
      metricsState.isLoading = true;
      render(<MyDashboardPage />);
      expect(screen.queryByTestId('metric-group-speed')).not.toBeInTheDocument();
      expect(screen.getByTestId('card-DASH_40YD')).toBeInTheDocument();
      expect(screen.getByTestId('card-VERTICAL_JUMP')).toBeInTheDocument();
    });
  });

  describe('organization the athlete looks at', () => {
    const two = [{ id: 'org-1', name: 'Alpha Club' }, { id: 'org-2', name: 'Beta School' }];
    const show = (filterMode: string, organizations = two, organizationContext: string | null = null) => {
      auth.organizationContext = organizationContext;
      profile.birthDate = '2008-01-01';
      render(
        <AthleteOrgContext.Provider value={{ filterMode, setFilterMode: () => {}, organizations }}>
          <MyDashboardPage />
        </AthleteOrgContext.Provider>,
      );
    };
    beforeEach(() => {
      auth.organizationContext = null;
    });

    it('shows the achievements of the chosen organization', () => {
      show('org-2');
      expect(screen.getByTestId('achievements')).toHaveTextContent('org-2');
      expect(screen.queryByText(/Choose an organization/)).not.toBeInTheDocument();
    });

    it.each(['all', 'personal'])('asks to choose an organization instead of the achievements under "%s"', (filterMode) => {
      show(filterMode);
      expect(screen.queryByTestId('achievements')).not.toBeInTheDocument();
      expect(screen.getByText(/Choose an organization/)).toBeInTheDocument();
    });

    it('a single-organization athlete on "Self-entered" keeps the achievements', () => {
      show('personal', [two[0]], 'org-1');
      expect(screen.getByTestId('achievements')).toHaveTextContent('org-1');
      expect(screen.queryByText(/Choose an organization/)).not.toBeInTheDocument();
    });
  });
});
