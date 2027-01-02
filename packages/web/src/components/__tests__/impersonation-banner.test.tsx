import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ImpersonationBanner from '../impersonation-banner';
import { useAuth } from '@/lib/auth';

const stopImpersonation = vi.fn(async () => ({ success: true }));
// vitest.setup.ts mocks the auth module with a plain function; this test needs to set the status
vi.mock('@/lib/auth', () => ({ useAuth: vi.fn() }));
const status = {
  isImpersonating: true,
  originalUser: { firstName: 'Site', lastName: 'Admin' },
  targetUser: { firstName: 'Lucy', lastName: 'Ortiz', email: 'lucy@example.com' },
};

afterEach(cleanup);

describe('ImpersonationBanner', () => {
  const renderWith = (impersonationStatus: unknown) => {
    vi.mocked(useAuth).mockReturnValue({ impersonationStatus, stopImpersonation } as any);
    render(<ImpersonationBanner />);
  };

  it('names the impersonated user and stops on click', () => {
    renderWith(status);
    expect(screen.getByText('Lucy Ortiz')).toBeVisible();
    expect(screen.getByTestId('stop-impersonation-button')).toBeVisible();
    fireEvent.click(screen.getByTestId('stop-impersonation-button'));
    expect(stopImpersonation).toHaveBeenCalledTimes(1);
  });

  it('shows nothing when not impersonating', () => {
    renderWith({ isImpersonating: false, originalUser: null, targetUser: null });
    expect(screen.queryByTestId('stop-impersonation-button')).toBeNull();
  });
});
