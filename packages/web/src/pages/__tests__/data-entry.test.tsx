/**
 * DataEntry page: the Run Entry tab holds the manual run form; Single Entry no longer has an Add Run button
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

let search = '';
vi.mock('wouter', () => ({ useSearch: () => search }));
const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/auth', () => ({ useAuth: () => auth.value }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/use-metric-labels', () => ({ useMetricLabels: () => ({ getLabel: (m: string) => m, formats: {} }) }));
vi.mock('@/hooks/use-media-query', () => ({ useMediaQuery: () => false }));
const queries = vi.hoisted(() => [] as Array<{ queryFn?: () => Promise<unknown> }>);
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn?: () => Promise<unknown> }) => (queries.push(options), { data: undefined }),
}));
vi.mock('@/components/measurement-form', () => ({ default: () => <div>measurement form</div> }));
vi.mock('@/components/run-entry/RunEntryForm', () => ({ RunEntryForm: () => <div>run entry form</div> }));
vi.mock('@/components/batch-measurement-entry/use-batch-measurement-form', () => ({
  useBatchMeasurementForm: () => ({
    form: { setValue: vi.fn() }, fields: [], addRow: vi.fn(), append: vi.fn(), deleteRow: vi.fn(),
    copyPreviousRow: vi.fn(), clearAll: vi.fn(), save: vi.fn(), saving: false, errors: [],
  }),
}));
vi.mock('@/components/batch-measurement-entry/batch-entry-grid', () => ({ BatchEntryGrid: () => null }));
vi.mock('@/components/batch-measurement-entry/batch-entry-card', () => ({ BatchEntryCard: () => null }));
vi.mock('@/components/batch-measurement-entry/batch-wizard', () => ({ BatchWizard: () => null }));
vi.mock('react-hook-form', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  FormProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import DataEntry from '../data-entry';

describe('DataEntry page', () => {
  beforeEach(() => {
    search = '';
    queries.length = 0;
    auth.value = { user: { id: 'u1', role: 'coach', isSiteAdmin: false } };
  });

  it('asks recent measurements of the coached organization, not the primary one', async () => {
    auth.value = {
      user: { id: 'u1', isSiteAdmin: false },
      organizationContext: null,
      userOrganizations: [{ organizationId: 'a', role: 'athlete' }, { organizationId: 'b', role: 'coach' }],
    };
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] }) as any;
    render(<DataEntry />);
    await queries.find((q) => q.queryFn)!.queryFn!();
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toBe('/api/measurements?organizationId=b');
  });

  it('opens the Run Entry tab from ?tab=run', () => {
    search = 'tab=run';
    render(<DataEntry />);
    expect(screen.getByRole('tab', { name: 'Run Entry' })).toHaveAttribute('data-state', 'active');
    expect(screen.getByText('run entry form')).toBeInTheDocument();
  });

  it('has no Add Run button on the Single Entry tab', () => {
    render(<DataEntry />);
    expect(screen.getByRole('tab', { name: 'Single Entry' })).toHaveAttribute('data-state', 'active');
    expect(screen.getByText('measurement form')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add run/i })).not.toBeInTheDocument();
  });
});
