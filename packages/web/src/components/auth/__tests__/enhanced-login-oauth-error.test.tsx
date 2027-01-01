import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import { EnhancedLoginForm } from '../enhanced-login-form';

vi.mock('wouter', () => ({ useLocation: () => ['/login', vi.fn()] }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ login: vi.fn() }) }));
vi.mock('../oauth-buttons', () => ({ OAuthButtons: () => null }));

describe('EnhancedLoginForm OAuth error messages', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps ?redirect when it clears the message, so signing in another way still returns there', () => {
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    vi.stubGlobal('location', { search: '?error=oauth_failed&redirect=%2Fmy-sessions%2Fs1', pathname: '/login', origin: 'http://localhost', href: 'http://localhost/login' });
    render(<EnhancedLoginForm />);
    expect(replaceState).toHaveBeenCalledWith({}, '', '/login?redirect=%2Fmy-sessions%2Fs1');
    replaceState.mockRestore();
  });

  it('explains ?error=account_deactivated (OAuth sign-in of a deactivated account)', () => {
    vi.stubGlobal('location', { search: '?error=account_deactivated', pathname: '/login', origin: 'http://localhost', href: 'http://localhost/login' });
    render(<EnhancedLoginForm />);
    expect(screen.getByText('This account has been deactivated. Please contact your administrator.')).toBeInTheDocument();
  });

  it.each([
    ['coppa_pending_consent', /awaiting parental consent/],
    ['coppa_consent_revoked', /access has been restricted/],
    ['organizations_deactivated', /All your organizations have been deactivated/],
  ])('explains ?error=%s (refused OAuth sign-in)', (error, text) => {
    vi.stubGlobal('location', { search: `?error=${error}`, pathname: '/login', origin: 'http://localhost', href: 'http://localhost/login' });
    render(<EnhancedLoginForm />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
