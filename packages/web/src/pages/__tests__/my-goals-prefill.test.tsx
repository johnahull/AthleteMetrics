/**
 * /my-goals?metric=&target= opens the goal wizard prefilled ("Set as goal" on the dashboard).
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import MyGoalsPage from '../my-goals';

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', athleteId: 'a1' }, isLoading: false }),
}));
vi.mock('@/hooks/useAthleteContext', () => ({ useAthleteContext: () => ({ athleteId: 'a1', isLoading: false }) }));
const LOADED = { measurements: [], availableMetrics: ['VERTICAL_JUMP', 'FLY10_TIME'] };
let dashboardData: typeof LOADED | undefined = LOADED;
vi.mock('@/hooks/useAthleteDashboardData', () => ({
  useAthleteDashboardData: () => ({ data: dashboardData, isLoading: false }),
}));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => ({ metrics: [] }) }));
vi.mock('@/hooks/use-metric-labels', () => ({ useMetricLabels: () => ({ types: {}, isLoading: false, error: null }) }));
vi.mock('@/hooks/useGoals', () => ({
  useActiveGoals: () => ({ data: [], isLoading: false }),
  useGoals: () => ({ data: [], isLoading: false }),
  useUpdateGoalStatus: () => ({ mutate: vi.fn() }),
  useCreateGoal: () => ({ mutateAsync: vi.fn() }),
  GoalStatus: { ACHIEVED: 'achieved', MISSED: 'missed', ABANDONED: 'abandoned' },
  GoalType: {},
}));
vi.mock('@/components/athlete/GoalCreationWizard', () => ({
  // Like the real wizard, reads the prefill once, at its first render
  GoalCreationWizard: function Wizard(props: { initialMetric?: string; initialTarget?: number; onCancel: () => void }) {
    const [firstMetric] = React.useState(props.initialMetric ?? '');
    return (
      <div data-testid="wizard" data-metric={props.initialMetric ?? ''} data-target={props.initialTarget ?? ''} data-first-metric={firstMetric}>
        <button onClick={props.onCancel}>cancel</button>
      </div>
    );
  },
}));

function renderAt(url: string) {
  window.history.pushState({}, '', url);
  return render(<MyGoalsPage />);
}

describe('MyGoalsPage query-string prefill', () => {
  afterEach(() => {
    window.history.pushState({}, '', '/');
    dashboardData = LOADED;
  });

  it('opens the wizard with the metric and target', () => {
    renderAt('/my-goals?metric=VERTICAL_JUMP&target=30.5');
    const wizard = screen.getByTestId('wizard');
    expect(wizard).toHaveAttribute('data-metric', 'VERTICAL_JUMP');
    expect(wizard).toHaveAttribute('data-target', '30.5');
  });

  it.each([
    ['an unknown metric', '/my-goals?metric=NOPE&target=30'],
    ['a target that is not a number', '/my-goals?metric=VERTICAL_JUMP&target=abc'],
    ['a missing target', '/my-goals?metric=VERTICAL_JUMP'],
    ['an infinite target', '/my-goals?metric=VERTICAL_JUMP&target=Infinity'],
  ])('ignores %s', (_label, url) => {
    renderAt(url);
    expect(screen.queryByTestId('wizard')).not.toBeInTheDocument();
  });

  it('no query string: wizard closed', () => {
    renderAt('/my-goals');
    expect(screen.queryByTestId('wizard')).not.toBeInTheDocument();
  });

  it('closing the prefilled wizard clears the query string (replace, no new history entry)', () => {
    renderAt('/my-goals?metric=VERTICAL_JUMP&target=30.5');
    const before = window.history.length;
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(window.location.pathname).toBe('/my-goals');
    expect(window.location.search).toBe('');
    expect(window.history.length).toBe(before);
    expect(screen.queryByTestId('wizard')).not.toBeInTheDocument();
  });

  it('closing the prefilled wizard drops only metric and target and keeps other params', () => {
    renderAt('/my-goals?tab=archived&metric=VERTICAL_JUMP&target=30.5');
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(window.location.search).toBe('?tab=archived');
  });

  it('prefills when the metric list arrives after the first render, even if the wizard was opened before', () => {
    dashboardData = undefined;
    const { rerender } = renderAt('/my-goals?metric=VERTICAL_JUMP&target=30.5');
    fireEvent.click(screen.getAllByRole('button', { name: /set new goal/i })[0]);
    dashboardData = LOADED;
    rerender(<MyGoalsPage />);
    expect(screen.getByTestId('wizard')).toHaveAttribute('data-first-metric', 'VERTICAL_JUMP');
  });
});
