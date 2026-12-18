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

  it('explains ?error=account_deactivated (OAuth sign-in of a deactivated account)', () => {
    vi.stubGlobal('location', { search: '?error=account_deactivated', pathname: '/login', origin: 'http://localhost', href: 'http://localhost/login' });
    render(<EnhancedLoginForm />);
    expect(screen.getByText('This account has been deactivated. Please contact your administrator.')).toBeInTheDocument();
  });
});
