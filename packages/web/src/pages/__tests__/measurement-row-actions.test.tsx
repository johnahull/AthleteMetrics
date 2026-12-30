/** Editing and deleting a result works the same in the athlete profile and in the analytics list */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AthleteProfile from '../athlete-profile';
import Analytics from '../analytics';

const { toast, auth } = vi.hoisted(() => ({ toast: vi.fn(), auth: { value: {} as Record<string, unknown> } }));
vi.mock('@/lib/auth', () => ({ useAuth: () => auth.value }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('wouter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wouter')>()),
  useParams: () => ({ id: 'u1' }),
  useLocation: () => ['/', vi.fn()],
}));
vi.mock('@/hooks/use-metric-labels', () => ({
  useMetricLabels: () => ({ labels: {}, getLabel: (c: string) => c, getUnit: () => '', formats: { MILE: { unit: 's', displayFormat: 'duration' } }, types: {} }),
}));
vi.mock('@/hooks/use-available-metrics', () => ({ useAvailableMetrics: () => ({ metrics: [] }) }));
vi.mock('react-chartjs-2', () => ({ Line: () => null, Chart: () => null, Bar: () => null, Scatter: () => null }));
vi.mock('@/components/charts/distribution-chart', () => ({ default: () => null }));
vi.mock('@/components/charts/scatter-chart', () => ({ default: () => null }));
vi.mock('@/components/analytics/StatisticsSummaryCard', () => ({ StatisticsSummaryCard: () => null }));

const person = { id: 'u1', fullName: 'Ann Lee', birthYear: 2008, teams: [] };
const row = { user: person, date: '2026-01-05', age: 17, notes: 'windy' };
const rows = [
  { ...row, id: 'm1', metric: 'VERTICAL_JUMP', value: '28.50', units: 'in' },
  { ...row, id: 'm2', metric: 'MILE', value: '402.500', units: 's' },
];
let writes: Array<{ url: string; method: string; body?: unknown }>;
let writeStatus: number;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const pages = [
  ['athlete profile', AthleteProfile, { user: { id: 'v', role: 'coach', isSiteAdmin: false }, userOrganizations: [{ organizationId: 'o', role: 'coach' }] }],
  // Coaches and athletes are sent on from /analytics; only a parent stays there
  ['analytics', Analytics, { user: { id: 'v', role: 'parent', isSiteAdmin: false }, organizationContext: 'o', userOrganizations: [{ organizationId: 'o', role: 'parent' }] }],
] as const;

describe.each(pages)('measurement row actions: %s', (_name, Page, authValue) => {
  beforeEach(async () => {
    toast.mockClear();
    writes = [];
    writeStatus = 200;
    auth.value = authValue as unknown as Record<string, unknown>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        writes.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return json(writeStatus === 200 ? { success: true } : { message: 'Not allowed' }, writeStatus);
      }
      if (url.includes('csrf')) return json({ csrfToken: 't' });
      if (url.startsWith('/api/measurements')) return json(rows);
      if (url === '/api/athletes/u1') return json(person);
      if (/form-reviews|notes/.test(url)) return json({ reviews: [], notes: [], writableOrganizations: [] });
      return json([]);
    }) as typeof fetch;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (await fetch(String(queryKey[0]))).json() } },
    });
    render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
    await screen.findByTestId('button-edit-measurement-m1');
  });

  it('shows the value with its unit, or in its duration format', () => {
    const valueOf = (id: string) => screen.getByTestId(`button-edit-measurement-${id}`).closest('tr')!.textContent;
    expect(valueOf('m1')).toContain('28.50 in');
    expect(valueOf('m2')).toContain('6:42.5');
  });

  it('saves an edit and closes the dialog', async () => {
    fireEvent.click(screen.getByTestId('button-edit-measurement-m1'));
    expect(screen.getByTestId('input-edit-value')).toHaveValue('28.50');
    expect(screen.getByTestId('input-edit-date')).toHaveValue('2026-01-05');
    // The server works the age out from the birth date and the result date
    expect(screen.queryByText('Age', { selector: 'label' })).toBeNull();
    expect(screen.getByTestId('input-edit-notes')).toHaveValue('windy');
    fireEvent.change(screen.getByTestId('input-edit-value'), { target: { value: '30' } });
    fireEvent.change(screen.getByTestId('input-edit-notes'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('button-save-edit'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'Success', description: 'Measurement updated successfully' }));
    expect(writes).toEqual([{ url: '/api/measurements/m1', method: 'PUT', body: { value: 30, date: '2026-01-05', notes: '' } }]);
    await waitFor(() => expect(screen.queryByTestId('input-edit-value')).toBeNull());
  });

  it('refuses a value that is not a positive number', async () => {
    fireEvent.click(screen.getByTestId('button-edit-measurement-m1'));
    fireEvent.change(screen.getByTestId('input-edit-value'), { target: { value: '-1' } });
    fireEvent.click(screen.getByTestId('button-save-edit'));
    expect(await screen.findByText('Value must be a positive number')).toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  it('deletes only after the confirmation', async () => {
    fireEvent.click(screen.getByTestId('button-delete-measurement-m2'));
    expect(within(screen.getByRole('alertdialog')).getByText('Delete Measurement')).toBeInTheDocument();
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByTestId('button-confirm-delete'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'Success', description: 'Measurement deleted successfully' }));
    expect(writes).toEqual([{ url: '/api/measurements/m2', method: 'DELETE', body: undefined }]);
  });

  it('shows the message of a refused delete', async () => {
    writeStatus = 403;
    fireEvent.click(screen.getByTestId('button-delete-measurement-m1'));
    fireEvent.click(screen.getByTestId('button-confirm-delete'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'Error', description: 'Not allowed', variant: 'destructive' }));
  });
});
