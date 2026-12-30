/** Rows keep what was typed when copied, and a restored draft keeps its selects. */
import { describe, it, expect, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useForm, FormProvider } from 'react-hook-form';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BatchEntryGrid } from '../batch-entry-grid';
import { useBatchMeasurementForm } from '../use-batch-measurement-form';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/hooks/use-available-metrics', () => ({
  useAvailableMetrics: () => ({ metrics: [{ code: 'VERTICAL_JUMP', label: 'Vertical Jump' }], isLoading: false }),
}));

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('batch entry rows', () => {
  it('copies and continues from the typed values of the last row', () => {
    const { result } = renderHook(() => useBatchMeasurementForm(), {
      wrapper: ({ children }) => <QueryClientProvider client={client()}>{children}</QueryClientProvider>,
    });
    act(() => result.current.addRow());
    act(() => {
      result.current.form.setValue('measurements.0.metric', 'VERTICAL_JUMP');
      result.current.form.setValue('measurements.0.value', 27.5);
    });
    act(() => result.current.copyPreviousRow());
    act(() => result.current.addRow());

    const [, copy, added] = result.current.form.getValues('measurements');
    expect(copy).toMatchObject({ metric: 'VERTICAL_JUMP', value: 27.5 });
    expect(added.metric).toBe('VERTICAL_JUMP');
  });

  it('shows the chosen athlete of a row that exists before the athletes have loaded', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { queryFn: async () => [{ id: 'a1', fullName: 'Ada Lane' }] } },
    });
    const row = { athleteId: 'a1', date: '2026-10-01', metric: 'VERTICAL_JUMP', value: 1, notes: '' };
    function Harness() {
      const form = useForm({ defaultValues: { measurements: [row] } });
      return (
        <FormProvider {...form}>
          <BatchEntryGrid fields={[{ ...row, id: '0' }]} deleteRow={() => {}} />
        </FormProvider>
      );
    }
    render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByTestId('batch-athlete-0')).toHaveValue('a1'));
  });
});
