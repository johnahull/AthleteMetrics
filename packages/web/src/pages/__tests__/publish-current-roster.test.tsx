import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Publish from '../publish';

// Mock useAuth hook
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'test-user', username: 'testuser', isSiteAdmin: true },
    isAuthenticated: true,
  }),
}));

// Mock useMetricConfig hook
vi.mock('@/hooks/use-metric-config', () => ({
  useMetricConfig: () => ({
    getMetricConfig: (code: string) => ({
      code,
      label: code === 'FLY10_TIME' ? 'Fly-10 Time' : code,
      unit: 's',
      category: 'Speed',
      displayOrder: 1,
    }),
  }),
}));

// Mock useAvailableMetrics hook
vi.mock('@/hooks/use-available-metrics', () => ({
  useAvailableMetrics: () => ({
    metrics: [
      { code: 'FLY10_TIME', label: 'Fly-10 Time', unit: 's', category: 'Speed' },
      { code: 'VERTICAL_JUMP', label: 'Vertical Jump', unit: 'in', category: 'Power' },
      { code: 'DASH_40YD', label: '40-Yard Dash', unit: 's', category: 'Speed' },
      // Not in the hard-coded lower-is-better list: only metricType says lower is better
      { code: 'MILE_RUN', label: 'Mile Run', unit: 's', category: 'Speed', metricType: 'lower_is_better' },
    ],
    isLoading: false,
  }),
}));

const row = (id: string, name: string, teamNameSnapshot: string | null) => ({
  id, value: '1.50', date: '2024-03-15', metric: 'FLY10_TIME', teamNameSnapshot,
  user: { id: `athlete-${id}`, fullName: name, birthYear: 2005, sports: [], teams: [] },
});

describe('Publish Page - current roster', () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [row('m1', 'Alice Anderson', 'JV Football'), row('m2', 'Bob Brown', null)],
    }) as any;
  });

  it('labels the results and warns that delete is everywhere, showing the recorded team', async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } });
    render(<QueryClientProvider client={client}><Publish /></QueryClientProvider>);

    // No team chosen: the roster rule does not apply, so the label does not claim it
    expect(screen.getByText('Verified results only')).toBeInTheDocument();

    await user.click(screen.getByTestId('select-metric'));
    await user.click(await screen.findByRole('option', { name: 'Fly-10 Time' }));
    await user.click(await screen.findByLabelText('Select all measurements'));
    await user.click(screen.getByRole('button', { name: /delete selected/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('permanently deleted everywhere, not only from this list');
    expect(dialog).toHaveTextContent('Recorded for: JV Football');
    expect(dialog).toHaveTextContent('No team recorded');
  });

  it('drops the selection when a filter changes, so delete cannot remove unlisted rows', async () => {
    const user = userEvent.setup();
    const teams = [{ id: 'team-1', name: 'College and Pro' }];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => teams } } });
    render(<QueryClientProvider client={client}><Publish /></QueryClientProvider>);

    await user.click(screen.getByTestId('select-metric'));
    await user.click(await screen.findByRole('option', { name: 'Fly-10 Time' }));
    await user.click(await screen.findByLabelText('Select all measurements'));
    expect(screen.getByRole('button', { name: /delete selected/i })).toBeInTheDocument();

    await user.click(screen.getByTestId('select-team'));
    await user.click(await screen.findByRole('option', { name: 'College and Pro' }));

    expect(screen.queryByRole('button', { name: /delete selected/i })).not.toBeInTheDocument();
    expect(screen.getByText('Current roster, verified results')).toBeInTheDocument();
  });
});
