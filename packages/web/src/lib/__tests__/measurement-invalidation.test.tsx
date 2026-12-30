/** Editing or deleting a measurement must mark every measurement-derived screen stale, not only the lists. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useDeleteSelfMeasurement } from '@/hooks/useAthleteMeasurements';

const derived = [
  ['/api/measurements', { athleteId: 'a' }],
  ['/api/analytics/dashboard', 'org'],
  ['/api/analytics/at-risk', 'org'],
  ['/api/dashboard/trends', 'org'],
  ['athlete', 'a', 'profile'],
  ['last-set-context', 'a', 'FLY10_TIME'],
];

describe('measurement mutations', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('delete invalidates measurement-derived queries and nothing else', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    const client = new QueryClient();
    for (const key of [...derived, ['/api/teams']]) client.setQueryData(key, {});
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDeleteSelfMeasurement(), { wrapper });

    await act(() => result.current.mutateAsync('m1'));

    for (const key of derived) expect(client.getQueryState(key)?.isInvalidated, String(key[0])).toBe(true);
    expect(client.getQueryState(['/api/teams'])?.isInvalidated).toBe(false);
  });
});
