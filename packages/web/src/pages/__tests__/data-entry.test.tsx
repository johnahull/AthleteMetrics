/**
 * DataEntry page: the Run Entry tab holds the manual run form; Single Entry no longer has an Add Run button
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

let search = '';
vi.mock('wouter', () => ({ useSearch: () => search }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'coach', isSiteAdmin: false } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/use-metric-labels', () => ({ useMetricLabels: () => ({ getLabel: (m: string) => m, formats: {} }) }));
vi.mock('@/hooks/use-media-query', () => ({ useMediaQuery: () => false }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: undefined }) }));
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
