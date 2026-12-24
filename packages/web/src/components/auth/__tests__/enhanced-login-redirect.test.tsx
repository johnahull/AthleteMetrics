import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { EnhancedLoginForm } from '../enhanced-login-form';

vi.mock('wouter', () => ({ useLocation: () => ['/login', vi.fn()] }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ login: vi.fn() }) }));
vi.mock('../oauth-buttons', () => ({ OAuthButtons: () => null }));

async function signIn(search: string, redirectUrl = '/dashboard') {
  const loc = { search, pathname: '/login', origin: 'http://localhost', href: 'http://localhost/login' };
  vi.stubGlobal('location', loc);
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: { id: 'u1' }, redirectUrl }) }),
  );
  render(<EnhancedLoginForm />);
  fireEvent.change(screen.getByLabelText('Username or Email'), { target: { value: 'lucy' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
  fireEvent.click(screen.getByTestId('button-login'));
  await waitFor(() => expect(loc.href).not.toBe('http://localhost/login'));
  return loc.href;
}

describe('EnhancedLoginForm ?redirect', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('a safe ?redirect wins over the backend redirectUrl', async () => {
    expect(await signIn('?redirect=/join/JOINBTA')).toBe('/join/JOINBTA');
  });

  it('returns to the invitation after signing in (the accept-invitation page link format)', async () => {
    const search = `?redirect=${encodeURIComponent(`/accept-invitation?token=${encodeURIComponent('abc-123')}`)}`;
    expect(await signIn(search)).toBe('/accept-invitation?token=abc-123');
  });

  it('an unsafe ?redirect falls back to the backend redirectUrl', async () => {
    expect(await signIn('?redirect=//evil.com', '/my-dashboard')).toBe('/my-dashboard');
  });

  it('no ?redirect keeps the backend redirectUrl', async () => {
    expect(await signIn('', '/admin')).toBe('/admin');
  });
});

describe('EnhancedLoginForm "Sign up" link', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const signUpHref = (search: string) => {
    vi.stubGlobal('location', { search, pathname: '/login', origin: 'http://localhost' });
    render(<EnhancedLoginForm />);
    return screen.getByRole('link', { name: 'Sign up' }).getAttribute('href');
  };

  it('keeps ?redirect so a join link survives the detour through login', () => {
    expect(signUpHref('?redirect=%2Fjoin%2FJOINBTA')).toBe('/register?redirect=%2Fjoin%2FJOINBTA');
  });

  it('is plain /register without a redirect', () => {
    expect(signUpHref('')).toBe('/register');
  });
});
