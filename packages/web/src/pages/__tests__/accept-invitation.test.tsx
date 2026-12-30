/**
 * Accept-invitation page: an invitation for an existing account is accepted while signed in.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import AcceptInvitation from '../accept-invitation';

let mockUser: { id: string; username: string } | null = null;

vi.mock('@/lib/auth', () => ({
  useAuth: vi.fn(() => ({ user: mockUser, isLoading: false })),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useContextualLabels', () => ({ useContextualLabels: () => ({ teams: 'Teams' }) }));
vi.mock('wouter', () => ({
  useLocation: () => ['/accept-invitation', vi.fn()],
  Link: ({ href, children, ...props }: { href: string; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

const fetchMock = vi.fn();

function respondWith(invitation: Record<string, unknown>) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return { ok: true, json: async () => ({ success: true, redirectUrl: '/' }) };
    }
    return { ok: true, json: async () => invitation };
  });
}

describe('AcceptInvitation page', () => {
  beforeEach(() => {
    mockUser = null;
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    window.history.pushState({}, '', '/accept-invitation?token=abc123');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks a signed-out invitee with an existing account to sign in, returning to the invitation', async () => {
    respondWith({ email: 'a@example.com', role: 'coach', organizationId: 'o1', requiresSignIn: true });

    render(<AcceptInvitation />);

    const link = await screen.findByRole('link', { name: /sign in/i });
    expect(link).toHaveAttribute('href', `/login?redirect=${encodeURIComponent('/accept-invitation?token=abc123')}`);
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
  });

  it('lets the signed-in invitee accept without choosing a username or password', async () => {
    mockUser = { id: 'u1', username: 'existing' };
    respondWith({ email: 'a@example.com', role: 'coach', organizationId: 'o1', requiresSignIn: true });

    render(<AcceptInvitation />);

    await screen.findByText(/signed in as/i);
    expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('checkbox-terms-accepted'));
    fireEvent.click(screen.getByTestId('button-accept-invitation'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/invitations/abc123/accept', expect.anything()));
    const body = JSON.parse((fetchMock.mock.calls.find(c => c[1]?.method === 'POST')![1] as RequestInit).body as string);
    expect(body.username).toBeUndefined();
    expect(body.password).toBeUndefined();
    expect(body.legalAcceptedAt).toBeDefined();
  });

  it('shows the account form for a new invitee', async () => {
    respondWith({ email: 'new@example.com', role: 'athlete', organizationId: 'o1', requiresSignIn: false });

    render(<AcceptInvitation />);

    expect(await screen.findByTestId('input-username')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /already have an account/i }))
      .toHaveAttribute('href', `/login?redirect=${encodeURIComponent('/accept-invitation?token=abc123')}`);
  });

  it('reloads the app for a new parent, so their session is loaded before the parent page opens', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => init?.method === 'POST'
        ? { success: true, redirectUrl: '/parent-dashboard' }
        : { email: 'p@example.com', role: 'parent', organizationId: 'o1', requiresSignIn: false },
    }));
    const assigned: string[] = [];
    vi.stubGlobal('location', new Proxy(window.location, {
      get: (t, k) => { const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; },
      set: (_t, k, v) => { if (k === 'href') assigned.push(v); return true; },
    }));
    render(<AcceptInvitation />);

    fireEvent.change(await screen.findByTestId('input-username'), { target: { value: 'newparent' } });
    fireEvent.change(screen.getByTestId('input-first-name'), { target: { value: 'P' } });
    fireEvent.change(screen.getByTestId('input-last-name'), { target: { value: 'Q' } });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1985-01-01' } });
    fireEvent.change(screen.getByTestId('input-password'), { target: { value: 'RealPass123!x' } });
    fireEvent.change(screen.getByTestId('input-confirm-password'), { target: { value: 'RealPass123!x' } });
    fireEvent.click(screen.getByTestId('checkbox-terms-accepted'));
    fireEvent.click(screen.getByTestId('button-accept-invitation'));

    await waitFor(() => expect(assigned).toEqual(['/parent-dashboard']));
  });

  it('lets a child under 13 leave the parent email blank when the coach already gave one', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => init?.method === 'POST'
        ? { success: true, requiresParentalConsent: true }
        : { email: 'kid@example.com', role: 'athlete', organizationId: 'o1', requiresSignIn: false, parentEmailOnFile: true },
    }));
    render(<AcceptInvitation />);

    fireEvent.change(await screen.findByTestId('input-username'), { target: { value: 'newkid' } });
    fireEvent.change(screen.getByTestId('input-first-name'), { target: { value: 'K' } });
    fireEvent.change(screen.getByTestId('input-last-name'), { target: { value: 'Q' } });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: `${new Date().getFullYear() - 11}-01-01` } });
    fireEvent.change(screen.getByTestId('input-password'), { target: { value: 'RealPass123!x' } });
    fireEvent.change(screen.getByTestId('input-confirm-password'), { target: { value: 'RealPass123!x' } });
    fireEvent.click(screen.getByTestId('checkbox-terms-accepted'));
    fireEvent.click(screen.getByTestId('button-accept-invitation'));

    expect(await screen.findByText(/consent request has been sent to/i)).toHaveTextContent('sent to your parent or guardian.');
  });

  it('does not call a username taken, or block submit, when the availability check is rate limited', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/users/check-username')) {
        return { ok: false, status: 429, json: async () => ({ message: 'Too many username checks, please try again later.' }) };
      }
      if (init?.method === 'POST') return { ok: true, json: async () => ({ success: true, redirectUrl: '/' }) };
      return { ok: true, json: async () => ({ email: 'new@example.com', role: 'athlete', organizationId: 'o1', requiresSignIn: false }) };
    });

    render(<AcceptInvitation />);

    fireEvent.change(await screen.findByTestId('input-username'), { target: { value: 'newathlete' } });
    await waitFor(
      () => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('check-username')),
      { timeout: 2000 },
    );
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.queryByText(/already taken/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('input-first-name'), { target: { value: 'N' } });
    fireEvent.change(screen.getByTestId('input-last-name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1985-01-01' } });
    fireEvent.change(screen.getByTestId('input-password'), { target: { value: 'RealPass123!x' } });
    fireEvent.change(screen.getByTestId('input-confirm-password'), { target: { value: 'RealPass123!x' } });
    fireEvent.click(screen.getByTestId('checkbox-terms-accepted'));
    fireEvent.click(screen.getByTestId('button-accept-invitation'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/invitations/abc123/accept', expect.anything()));
  });
});
