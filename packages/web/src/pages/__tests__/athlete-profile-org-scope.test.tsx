/** The API gives other athletes' rows per coached organization, so the profile asks each one and merges */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AthleteProfile from '@/pages/athlete-profile';

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/auth', () => ({ useAuth: () => auth.value }));
vi.mock('wouter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wouter')>()),
  useParams: () => ({ id: 'u1' }),
  useLocation: () => ['/athletes/u1', vi.fn()],
}));
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({ labels: {}, getLabel: (c: string) => c, getUnit: () => '', formats: {}, types: {} }),
}));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => ({ metrics: [] }) }));

const memberships = [
  { organizationId: 'a', role: 'athlete' },
  { organizationId: 'b', role: 'coach' },
  { organizationId: 'c', role: 'org_admin' },
];

const urlsFor = async (value: Record<string, unknown>) => {
  auth.value = value;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AthleteProfile /></QueryClientProvider>);
  const urls = () => vi.mocked(global.fetch).mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/measurements'));
  await waitFor(() => expect(urls().length).toBeGreaterThan(0));
  return urls().sort();
};

describe('athlete profile measurement scope', () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] }) as any;
  });

  it('asks every organization the viewer coaches in', async () => {
    expect(await urlsFor({ user: { id: 'v' }, userOrganizations: memberships })).toEqual([
      '/api/measurements?athleteId=u1&organizationId=b',
      '/api/measurements?athleteId=u1&organizationId=c',
    ]);
  });

  it.each([
    ['a site admin', { user: { id: 'v', isSiteAdmin: true }, userOrganizations: memberships }],
    ['the athlete themself', { user: { id: 'u1' }, userOrganizations: memberships }],
  ])('sends no organization for %s', async (_who, value) => {
    expect(await urlsFor(value)).toEqual(['/api/measurements?athleteId=u1']);
  });
});
