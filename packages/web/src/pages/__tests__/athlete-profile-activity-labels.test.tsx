/**
 * Athlete profile Recent Activity uses the metric labels from useMetricLabels, as the my-dashboard path does,
 * instead of the hard-coded fallback names (a FLY20_TIME showed as "FLY20 TIME").
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AthleteProfile from '@/pages/athlete-profile';
import { generateActivityTimeline } from '@/utils/athlete-dashboard-utils';

const LABEL = '20-Yard Fly, 20 yd run-in';

vi.mock('canvas-confetti', () => ({ default: vi.fn() }));
vi.mock('react-chartjs-2', () => ({ Line: () => <div data-testid="sparkline-chart" /> }));
// getLabel stays the raw code, so only a caller that passes `labels` can show LABEL
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({
    labels: { FLY20_TIME: '20-Yard Fly, 20 yd run-in' }, getLabel: (code: string) => code, getUnit: () => '',
    formats: {}, types: {}, isLoading: false,
  }),
}));
vi.mock('wouter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wouter')>()),
  useParams: () => ({ id: 'u1' }),
  useLocation: () => ['/athletes/u1', vi.fn()],
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'c1', role: 'coach' }, organizationContext: null }),
}));
const metricsState = vi.hoisted(() => ({ metrics: [] as Array<{ code: string; label: string; unit: string; category?: string }> }));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => metricsState }));
vi.mock('@/components/athlete-modal', () => ({ default: () => null }));
vi.mock('@/components/athlete-measurement-form', () => ({ default: () => null }));
vi.mock('@/components/athletes/LlmExportButton', () => ({ LlmExportButton: () => null }));
vi.mock('@/components/athlete/WellnessStatusCard', () => ({ WellnessStatusCard: () => null }));

const fly20 = {
  id: 'm1', userId: 'u1', submittedBy: 'c1', verifiedBy: 'c1', isVerified: true, date: '2026-12-03', age: 16,
  metric: 'FLY20_TIME', value: '2.2', units: 's', flyInDistance: null, auxiliaryValue: null, notes: null,
  mediaUrl: null, teamId: null, teamNameSnapshot: null, organizationId: 'o1', season: null, teamContextAuto: true,
};

describe('athlete profile Recent Activity labels', () => {
  it('shows the metric label from useMetricLabels', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, queryFn: async () => [] } } });
    client.setQueryData(['/api/athletes', 'u1'], { id: 'u1', firstName: 'Lucy', lastName: 'Ortiz', fullName: 'Lucy Ortiz', sports: [], teams: [] });
    client.setQueryData(['/api/measurements', { athleteId: 'u1' }], [fly20]);
    render(<QueryClientProvider client={client}><AthleteProfile /></QueryClientProvider>);
    expect(screen.getAllByText(LABEL).length).toBeGreaterThan(0);
  });

  it('without a label the timeline falls back as before', () => {
    expect(generateActivityTimeline([fly20 as any])[0].displayName).toBe('FLY20 TIME');
    expect(generateActivityTimeline([fly20 as any], { FLY20_TIME: LABEL })[0].displayName).toBe(LABEL);
  });
});

describe('athlete profile Performance Progress by category', () => {
  beforeEach(() => {
    metricsState.metrics = [];
  });

  const at = (metric: string, id: string) => ({ ...fly20, id, metric });
  const renderProfile = (measurements: unknown[]) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, queryFn: async () => [] } } });
    client.setQueryData(['/api/athletes', 'u1'], { id: 'u1', firstName: 'Lucy', lastName: 'Ortiz', fullName: 'Lucy Ortiz', sports: [], teams: [] });
    client.setQueryData(['/api/measurements', { athleteId: 'u1' }], measurements);
    render(<QueryClientProvider client={client}><AthleteProfile /></QueryClientProvider>);
  };

  it('groups the cards under category headings in the fixed group order', () => {
    metricsState.metrics = [
      { code: 'VERTICAL_JUMP', label: 'Vertical', unit: 'in', category: 'Power' },
      { code: 'DASH_40YD', label: '40', unit: 's', category: 'speed' },
      { code: 'AGILITY_5105', label: '5-10-5', unit: 's', category: 'agility' },
    ];
    renderProfile([at('VERTICAL_JUMP', 'm1'), at('DASH_40YD', 'm2'), at('AGILITY_5105', 'm3')]);
    expect(screen.getByRole('heading', { level: 2, name: 'Performance Progress' })).toBeInTheDocument();
    expect(screen.getAllByTestId(/^metric-group-/).map((g) => g.querySelector('h3')?.textContent)).toEqual(['Speed', 'Agility', 'Power']);
  });

  it('places a custom metric by its category, not by its code', () => {
    metricsState.metrics = [
      { code: 'DASH_40YD', label: '40', unit: 's', category: 'speed' },
      { code: 'CUSTOM_X', label: 'Custom X', unit: 'lb', category: 'strength' },
    ];
    renderProfile([at('DASH_40YD', 'm1'), at('CUSTOM_X', 'm2')]);
    const groups = screen.getAllByTestId(/^metric-group-/);
    expect(groups.map((g) => g.querySelector('h3')?.textContent)).toEqual(['Speed', 'Strength']);
    expect(within(screen.getByTestId('metric-group-strength')).getByText('CUSTOM_X')).toBeInTheDocument();
  });
});
