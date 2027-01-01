import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAchievements } from '../useAchievements';

describe('useAchievements', () => {
  it('asks for the given organization and keeps the organizations apart in the cache', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      new Response(JSON.stringify({ achievements: [{ id: new URL(url, 'http://x').searchParams.get('organizationId') }] })));
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient();
    const { result, rerender } = renderHook(({ org }) => useAchievements('u1', org), {
      initialProps: { org: 'org-1' },
      wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'org-1' }]));
    rerender({ org: 'org-2' });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'org-2' }]));
  });
});
