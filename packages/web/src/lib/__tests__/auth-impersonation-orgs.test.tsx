/** Impersonation swaps the signed-in user: the previous user's organization and memberships must not apply. */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, waitFor, cleanup, screen, fireEvent } from '@testing-library/react';

vi.mock('wouter', () => ({ useLocation: () => ['/dashboard', vi.fn()] }));
// vitest.setup.ts mocks the auth module for every test; this one needs the real provider
vi.unmock('@/lib/auth');

const session = vi.hoisted(() => ({ userId: 'admin' }));
const users: Record<string, object> = {
  admin: { id: 'admin', isSiteAdmin: true },
  target: { id: 'target', isSiteAdmin: false },
};
vi.mock('../api', () => ({
  apiClient: {
    post: vi.fn(async (url: string) => {
      session.userId = url.includes('stop') ? 'admin' : 'target';
      return { user: users[session.userId], impersonationStatus: {}, message: 'ok' };
    }),
    clearCsrfTokenCache: vi.fn(),
  },
}));

import { AuthProvider, useAuth } from '../auth';
import { queryClient } from '../queryClient';

const Probe = () => {
  const {
    userOrganizations, organizationContext, setOrganizationContext, refetchOrganizations,
    startImpersonation, stopImpersonation,
  } = useAuth();
  return (
    <>
      <output>{`${organizationContext}|${userOrganizations?.map((o) => o.organizationId).join()}`}</output>
      <button onClick={() => startImpersonation('target')}>start</button>
      <button onClick={() => stopImpersonation()}>stop</button>
      <button onClick={() => setOrganizationContext(null)}>clear</button>
      <button onClick={() => refetchOrganizations()}>refetch</button>
    </>
  );
};

afterEach(() => {
  cleanup();
  session.userId = 'admin';
  vi.unstubAllGlobals();
});

describe('impersonation status', () => {
  it('is loaded for the impersonated user, who is not a site admin, so the banner can show', async () => {
    session.userId = 'target';
    const status = { isImpersonating: true, originalUser: users.admin, targetUser: users.target };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return Response.json({ user: users.target });
      if (url === '/api/admin/impersonation-status') return Response.json(status);
      return Response.json([]);
    }));
    const Status = () => <output>{String(useAuth().impersonationStatus?.isImpersonating)}</output>;
    render(<AuthProvider><Status /></AuthProvider>);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true'));
  });
});

describe('impersonation status after a failure', () => {
  it('is asked for again, so one failed request does not hide the stop button', async () => {
    session.userId = 'target';
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return Response.json({ user: users.target });
      if (url !== '/api/admin/impersonation-status') return Response.json([]);
      calls += 1;
      if (calls === 1) throw new TypeError('network');
      if (calls === 2) return new Response(null, { status: 503 });
      return Response.json({ isImpersonating: true });
    }));
    const Status = () => <output>{String(useAuth().impersonationStatus?.isImpersonating)}</output>;
    render(<AuthProvider><Status /></AuthProvider>);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true'), { timeout: 8000 });
  }, 10000);
});

describe('impersonation organization state', () => {
  const state = () => screen.getByRole('status').textContent;
  const renderProvider = () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return Response.json({ user: users[session.userId] });
      if (url === '/api/auth/me/organizations') {
        return Response.json([{ organizationId: `org-${session.userId}`, role: 'coach' }]);
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<AuthProvider><Probe /></AuthProvider>);
    return fetchMock;
  };

  it("gives the target its memberships and returns the admin to a fresh-login state", async () => {
    const reset = vi.spyOn(queryClient, 'resetQueries');
    renderProvider();
    await waitFor(() => expect(state()).toBe('org-admin|org-admin'));

    fireEvent.click(screen.getByText('start'));
    await waitFor(() => expect(state()).toBe('org-target|org-target'));
    expect(reset).toHaveBeenCalledTimes(1);

    // Only the initial load selects the single organization, never a refetch
    fireEvent.click(screen.getByText('clear'));
    fireEvent.click(screen.getByText('refetch'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state()).toBe('null|org-target');

    fireEvent.click(screen.getByText('stop'));
    // A site admin's memberships are not fetched after a login, so none here either
    await waitFor(() => expect(state()).toBe('null|undefined'));
    expect(reset).toHaveBeenCalledTimes(2);
  });
});
