import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useBatchMeasurementForm } from '../use-batch-measurement-form';

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'u1' },
    organizationContext: null,
    userOrganizations: [{ organizationId: 'org-1', organizationName: 'One', role: 'coach' }],
  }),
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } })}>
    {children}
  </QueryClientProvider>
);
const row = (athleteId: string) => ({ athleteId, date: '2026-10-01', metric: 'VERTICAL_JUMP', value: 20, notes: '', teamId: '' });
const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe('batch save', () => {
  it('sends the chosen organization in chunks of 100 and keeps only the rows that failed', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(answer(207, { created: 99, errors: [{ index: 1, message: 'Not a member' }] }))
      .mockResolvedValueOnce(answer(201, { created: 1, errors: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useBatchMeasurementForm(), { wrapper });
    act(() => result.current.append(Array.from({ length: 101 }, (_, i) => row(`a${i}`))));

    let outcome: any;
    await act(async () => { outcome = await result.current.save(); });

    const bodies = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body));
    expect(bodies.map((b) => [b.organizationId, b.measurements.length])).toEqual([['org-1', 100], ['org-1', 1]]);
    expect(outcome.errors).toEqual(['100 saved, 1 not saved (kept below)', 'Row 1: Not a member']);
    expect(result.current.form.getValues('measurements').map((m) => m.athleteId)).toEqual(['a1']);
  });
});
