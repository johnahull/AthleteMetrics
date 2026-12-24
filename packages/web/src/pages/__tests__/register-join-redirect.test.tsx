/**
 * /join/:code sends logged-out users to /register?redirect=/join/CODE. The page sends the code with the
 * registration; the server creates the membership request and its answer is shown (also to an under-13 user,
 * who gets no session).
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import Register from '../register';
import { getPendingJoinCode, savePendingJoinCode } from '@/lib/pending-join-code';

vi.mock('wouter', () => ({ useLocation: () => ['/register', vi.fn()] }));
vi.mock('@/components/auth/oauth-buttons', () => ({ OAuthButtons: () => null }));

const fetchMock = vi.fn();

/** Registers and returns the body sent to /api/auth/register */
async function registerWith(search: string, registerResponse: object = { success: true }) {
  vi.stubGlobal('location', { search, origin: 'http://localhost', pathname: '/register' });
  fetchMock.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/auth/check-')) return { ok: true, json: async () => ({ available: true }) };
    return { ok: true, json: async () => registerResponse };
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<Register />);
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type('First Name', 'Lucy');
  type('Last Name', 'Ortiz');
  type('Date of Birth', '1990-01-01');
  type('Email', 'lucy@example.com');
  type('Username', 'lucyortiz');
  type('Password', 'Str0ng!Passw0rd');
  type('Confirm Password', 'Str0ng!Passw0rd');
  fireEvent.click(screen.getByTestId('checkbox-terms-accepted'));
  // let the debounced availability checks resolve
  await waitFor(() => expect(screen.getByRole('button', { name: /create account/i })).toBeEnabled(), { timeout: 3000 });
  fireEvent.click(screen.getByRole('button', { name: /create account/i }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/register', expect.anything()));
  const call = fetchMock.mock.calls.find(([url]) => url === '/api/auth/register')!;
  return JSON.parse(call[1].body);
}

describe('Register page — join link signup', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  const pending = { status: 'pending', organizationName: 'Big Time Athletes' };

  it('sends the code from ?redirect with the registration and makes no second call', async () => {
    savePendingJoinCode('JOINBTA');
    const body = await registerWith('?redirect=/join/JOINBTA', { success: true, join: { ...pending, status: 'approved' } });
    expect(body.joinCode).toBe('JOINBTA');
    expect(await screen.findByText(/you've joined big time athletes/i)).toBeInTheDocument();
    const urls = fetchMock.mock.calls.map(([url]) => url as string).filter((url) => !url.startsWith('/api/auth/check-'));
    expect(urls).toEqual(['/api/auth/register']);
    expect(getPendingJoinCode()).toBeNull(); // used: the next sign-in must not ask again
  });

  it('says the request is pending when the org needs approval', async () => {
    await registerWith('?redirect=/join/JOINBTA', { success: true, join: pending });
    expect(await screen.findByText(/request to join big time athletes was submitted/i)).toBeInTheDocument();
  });

  it('tells the user they will be added once their email is verified', async () => {
    await registerWith('?redirect=/join/JOINBTA', { success: true, join: { ...pending, awaitingEmailVerification: true } });
    expect(
      await screen.findByText(/verify your email and you'll be added to big time athletes automatically/i),
    ).toBeInTheDocument();
  });

  it('keeps the new account and links back to the join page when joining fails', async () => {
    await registerWith('?redirect=/join/JOINBTA', {
      success: true, join: { error: 'Organization does not accept membership requests' },
    });
    expect(await screen.findByText(/check your email/i)).toBeInTheDocument();
    expect(await screen.findByText(/does not accept membership requests/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /try joining again/i })).toHaveAttribute('href', '/join/JOINBTA');
  });

  it('does not stay silent when the server returns no join result for a code', async () => {
    await registerWith('?redirect=/join/JOINBTA');
    expect(await screen.findByText(/could not join the organization/i)).toBeInTheDocument();
  });

  it.each([['no redirect', ''], ['an unsafe redirect', '?redirect=//evil.com/join/JOINBTA']])(
    'sends no code for %s',
    async (_label, search) => {
      const body = await registerWith(search);
      expect(body).not.toHaveProperty('joinCode');
      expect(await screen.findByText(/check your email/i)).toBeInTheDocument();
      expect(screen.queryByText(/could not join/i)).not.toBeInTheDocument();
    },
  );

  it('the consent-sent screen says the request waits for the parent', async () => {
    await registerWith('?redirect=/join/JOINBTA', {
      success: true, requiresParentalConsent: true, join: { ...pending, awaitingParentalConsent: true },
    });
    expect(await screen.findByText('Consent Email Sent')).toBeInTheDocument();
    expect(
      screen.getByText(/request to join big time athletes is saved.*once a parent or guardian approves/i),
    ).toBeInTheDocument();
  });

  it('the consent-sent screen shows a join failure without a link (the child cannot sign in yet)', async () => {
    await registerWith('?redirect=/join/JOINBTA', {
      success: true, requiresParentalConsent: true, join: { error: 'Organization not found or join code is invalid' },
    });
    expect(await screen.findByText('Consent Email Sent')).toBeInTheDocument();
    expect(screen.getByText(/join code is invalid/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /try joining again/i })).not.toBeInTheDocument();
  });
});

describe('Register page — "Sign in" link', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const signInHref = (search: string) => {
    vi.stubGlobal('location', { search, origin: 'http://localhost', pathname: '/register' });
    render(<Register />);
    return screen.getByRole('link', { name: 'Sign in' }).getAttribute('href');
  };

  it('keeps the join link', () => {
    expect(signInHref('?redirect=/join/JOINBTA')).toBe('/login?redirect=/join/JOINBTA');
  });

  it('is plain /login without one', () => {
    expect(signInHref('')).toBe('/login');
  });
});
