import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useEntryOrganization, athletesKey } from '../use-entry-organization';
import { EntryOrganizationSelect } from '@/components/EntryOrganizationSelect';

let auth: any;
vi.mock('@/lib/auth', () => ({ useAuth: () => auth }));

const coachOf = (...ids: string[]) => ids.map((id) => ({ organizationId: id, organizationName: `Org ${id}`, role: 'coach' }));
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } })}>
    {children}
  </QueryClientProvider>
);
let n = 0;
beforeEach(() => {
  // A new user each time: the shared choice is kept per user
  auth = { user: { id: `u${n++}` }, organizationContext: null, userOrganizations: [] };
});

describe('useEntryOrganization', () => {
  it('takes the only organization the user may write in', () => {
    auth.userOrganizations = [...coachOf('a'), { organizationId: 'b', role: 'athlete' }];
    const { result } = renderHook(() => useEntryOrganization(), { wrapper });
    expect(result.current.organizationId).toBe('a');
  });

  it('guesses nothing with two organizations and none being viewed', () => {
    auth.userOrganizations = coachOf('a', 'b');
    const { result } = renderHook(() => useEntryOrganization(), { wrapper });
    expect(result.current.organizationId).toBeUndefined();
    expect(result.current.required).toBe(true);
  });

  it('starts from the organization being viewed and shares a change between screens', () => {
    auth.userOrganizations = coachOf('a', 'b');
    auth.organizationContext = 'b';
    const first = renderHook(() => useEntryOrganization(), { wrapper });
    const second = renderHook(() => useEntryOrganization(), { wrapper });
    expect(first.result.current.organizationId).toBe('b');
    act(() => first.result.current.setOrganizationId('a'));
    expect(second.result.current.organizationId).toBe('a');
  });

  it('asks athletes for nothing', () => {
    auth.userOrganizations = [{ organizationId: 'a', role: 'athlete' }];
    render(<EntryOrganizationSelect />, { wrapper });
    expect(screen.queryByTestId('entry-organization')).toBeNull();
  });

  it('tells staff to choose', () => {
    auth.userOrganizations = coachOf('a', 'b');
    render(<EntryOrganizationSelect />, { wrapper });
    expect(screen.getByText('Select an organization to enter measurements.')).toBeInTheDocument();
  });

  it('keys an athlete list under /api/athletes so invalidation reaches it', () => {
    expect(athletesKey('a')).toEqual(['/api/athletes', '?organizationId=a']);
    expect(athletesKey()).toEqual(['/api/athletes']);
  });
});
