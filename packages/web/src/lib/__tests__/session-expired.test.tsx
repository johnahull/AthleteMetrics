/**
 * The server ends a session when the account is deactivated, its role or membership changes, or its password
 * changes elsewhere. The next query then answers 401: the signed-in client must drop its auth state and go to
 * /login instead of showing errors.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, waitFor, cleanup, screen, fireEvent } from '@testing-library/react';

const setLocation = vi.fn();
vi.mock('wouter', () => ({ useLocation: () => ['/dashboard', setLocation] }));
// vitest.setup.ts mocks the auth module for every test; this one needs the real provider
vi.unmock('@/lib/auth');
const clearFormStorageForUser = vi.fn();
vi.mock('../form-storage', () => ({ clearFormStorageForUser: (id: string) => clearFormStorageForUser(id) }));

import { queryClient, getQueryFn, setSessionExpiredHandler } from '../queryClient';
import { AuthProvider, useAuth } from '../auth';
import { getPendingJoinCode, savePendingJoinCode } from '../pending-join-code';

const LogoutButton = () => <button onClick={useAuth().logout}>Log out</button>;

const unauthorized = () => Object.assign(new Error('API Error: Unauthorized'), { status: 401 });
const run = (queryFn: () => Promise<unknown>) =>
  queryClient.fetchQuery({ queryKey: ['session-expired-test', Math.random()], queryFn }).catch(() => undefined);

afterEach(() => {
  cleanup();
  setSessionExpiredHandler(null);
  setLocation.mockReset();
  vi.unstubAllGlobals();
  queryClient.clear();
});

describe('queryClient 401 handling', () => {
  it('calls the session-expired handler when a query fails with status 401', async () => {
    const handler = vi.fn();
    setSessionExpiredHandler(handler);
    await run(async () => { throw unauthorized(); });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('calls it for the default query function (error message "401: ...")', async () => {
    const handler = vi.fn();
    setSessionExpiredHandler(handler);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"message":"Not authenticated"}', { status: 401 })));
    await run(async () => getQueryFn({ on401: 'throw' })({ queryKey: ['/api/teams'] } as any));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not call it for other errors, or when on401 is "returnNull"', async () => {
    const handler = vi.fn();
    setSessionExpiredHandler(handler);
    await run(async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 401 })));
    await run(async () => getQueryFn({ on401: 'returnNull' })({ queryKey: ['/api/x'] } as any));
    expect(handler).not.toHaveBeenCalled();
  });

  it('does nothing when no handler is registered (signed out)', async () => {
    await expect(run(async () => { throw unauthorized(); })).resolves.toBeUndefined();
  });
});

describe('AuthProvider', () => {
  /** Signed in at mount; later /api/auth/me calls answer `recheckStatus`, or reject ('reject'), or wait for `gate` */
  const signIn = async (recheckStatus: number | 'reject', gate?: Promise<void>) => {
    let meCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') {
        meCalls += 1;
        if (meCalls > 1 && gate) await gate;
        if (meCalls > 1 && recheckStatus === 'reject') throw new TypeError('Failed to fetch');
        if (meCalls > 1 && recheckStatus === 401) return new Response('{"message":"Not authenticated"}', { status: 401 });
        return new Response(JSON.stringify({ user: { id: 'u1', isSiteAdmin: false } }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<AuthProvider><LogoutButton /></AuthProvider>);
    // signed in once the provider has fetched /api/auth/me and registered its handler
    await waitFor(() => expect(fetchMock.mock.calls.map((c) => c[0])).toContain('/api/auth/me/organizations'));
    return { meCalls: () => meCalls, unmount: view.unmount };
  };

  it('a 401 from a query, confirmed by /api/auth/me, clears the user and goes to /login', async () => {
    await signIn(401);
    savePendingJoinCode('JOINBTA');
    await run(async () => { throw unauthorized(); });
    await waitFor(() => expect(setLocation).toHaveBeenCalledWith('/login'));
    // drafts saved on this device are cleared as on logout (shared devices)
    expect(clearFormStorageForUser).toHaveBeenCalledWith('u1');
    expect(getPendingJoinCode()).toBeNull();
  });

  it('logout forgets a stored join code (shared devices)', async () => {
    await signIn(200);
    savePendingJoinCode('JOINBTA');
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(setLocation).toHaveBeenCalledWith('/login'));
    expect(getPendingJoinCode()).toBeNull();
  });

  it('a 401 from a query while /api/auth/me still answers 200 is not treated as session expiry', async () => {
    const { meCalls } = await signIn(200);
    await run(async () => { throw unauthorized(); });
    await waitFor(() => expect(meCalls()).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(setLocation).not.toHaveBeenCalled();
    expect(clearFormStorageForUser).not.toHaveBeenCalled();
  });

  it('a re-check that fails to fetch is not proof: the user stays signed in', async () => {
    const { meCalls } = await signIn('reject');
    await run(async () => { throw unauthorized(); });
    await waitFor(() => expect(meCalls()).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(setLocation).not.toHaveBeenCalled();
    expect(clearFormStorageForUser).not.toHaveBeenCalled();
  });

  it('an unmount (or logout) during the re-check does not sign out afterwards', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { meCalls, unmount } = await signIn(401, gate);
    await run(async () => { throw unauthorized(); });
    await waitFor(() => expect(meCalls()).toBe(2));
    unmount();
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(setLocation).not.toHaveBeenCalled();
    expect(clearFormStorageForUser).not.toHaveBeenCalled();
  });
});
