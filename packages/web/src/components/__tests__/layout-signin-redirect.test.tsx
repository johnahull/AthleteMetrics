/**
 * Layout: a signed-out visitor on a protected page is sent to /login with a return path
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render } from '@testing-library/react';
import Layout from '../layout';
import * as authModule from '@/lib/auth';
import { getPendingJoinCode, savePendingJoinCode } from '@/lib/pending-join-code';

const mockSetLocation = vi.fn();
let mockLocation = '/wellness/my-requests';

vi.mock('wouter', () => ({ useLocation: () => [mockLocation, mockSetLocation] }));
vi.mock('@/lib/auth', () => ({ useAuth: vi.fn() }));
vi.mock('@/hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: vi.fn() }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/lib/background-sync', () => ({ backgroundSync: { start: vi.fn(), stop: vi.fn() } }));
vi.mock('../sidebar', () => ({ default: () => sidebarMock() }));
vi.mock('../impersonation-banner', () => ({ default: () => null }));
vi.mock('../keyboard-shortcuts-dialog', () => ({ KeyboardShortcutsDialog: () => null }));
vi.mock('../measurement-form', () => ({ default: () => null }));
vi.mock('../mobile-bottom-nav', () => ({ MobileBottomNav: () => null }));
vi.mock('../offline-status-indicator', () => ({ OfflineStatusIndicator: () => null }));
vi.mock('../footer', () => ({ Footer: () => null }));

const sidebarMock = vi.fn(() => null);

function renderAs(user: object | null, location: string) {
  mockLocation = location;
  window.history.replaceState(null, '', location);
  vi.mocked(authModule.useAuth).mockReturnValue({
    user, userOrganizations: [], isLoading: false, logout: vi.fn(),
  } as any);
  render(<Layout><div /></Layout>);
}

function renderSignedOut(location: string, search = '') {
  mockLocation = location;
  window.history.replaceState(null, '', location + search);
  vi.mocked(authModule.useAuth).mockReturnValue({
    user: null,
    userOrganizations: [],
    isLoading: false,
    logout: vi.fn(),
  } as any);
  render(<Layout><div /></Layout>);
}

describe('Layout signed-out redirect', () => {
  beforeEach(() => {
    mockSetLocation.mockReset();
    sidebarMock.mockClear();
    localStorage.clear();
  });

  it('keeps the app shell for a signed-in user on a join link', () => {
    renderAs({ id: 'u1' }, '/join/JOINBTA');
    expect(sidebarMock).toHaveBeenCalled();
    expect(mockSetLocation).not.toHaveBeenCalled();
  });

  it('still sends an incomplete profile from a join link to complete-profile', () => {
    renderAs({ id: 'u1', missingProfileFields: ['birthDate'] }, '/join/JOINBTA');
    expect(mockSetLocation).toHaveBeenCalledWith('/complete-profile');
    expect(getPendingJoinCode()).toBe('JOINBTA');
  });

  it('still protects bare /join', () => {
    renderSignedOut('/join');
    expect(mockSetLocation).toHaveBeenCalledWith('/login?redirect=%2Fjoin');
  });

  it('carries the protected path to /login as ?redirect', () => {
    renderSignedOut('/wellness/my-requests', '?tab=history');
    expect(mockSetLocation).toHaveBeenCalledWith(
      `/login?redirect=${encodeURIComponent('/wellness/my-requests?tab=history')}`
    );
  });

  it.each(['/login', '/schedule/big-org'])('does not redirect from the public route %s', (path) => {
    renderSignedOut(path);
    expect(mockSetLocation).not.toHaveBeenCalled();
  });

  it.each([
    ['/my-sessions/s1', `/complete-profile?redirect=${encodeURIComponent('/my-sessions/s1')}`],
    ['/athletes', '/complete-profile'],
  ])('an unfinished profile keeps the way back to a session only: %s', (path, target) => {
    mockLocation = path;
    window.history.replaceState(null, '', mockLocation);
    vi.mocked(authModule.useAuth).mockReturnValue({ user: { id: 'u1', missingProfileFields: ['birthDate'] }, userOrganizations: [], isLoading: false, logout: vi.fn() } as any);
    render(<Layout><div /></Layout>);
    expect(mockSetLocation).toHaveBeenCalledWith(target);
  });

  it('lets a signed-out visitor see a join link page', () => {
    renderSignedOut('/join/JOINBTA');
    expect(mockSetLocation).not.toHaveBeenCalled();
    expect(getPendingJoinCode()).toBe('JOINBTA');
  });

  describe('stored join code', () => {
    beforeEach(() => savePendingJoinCode('JOINBTA'));

    it('takes a signed-in user to the join page once', () => {
      renderAs({ id: 'u1' }, '/my-dashboard');
      expect(mockSetLocation).toHaveBeenCalledTimes(1);
      expect(mockSetLocation).toHaveBeenCalledWith('/join/JOINBTA');
      mockSetLocation.mockReset();
      renderAs({ id: 'u1' }, '/my-dashboard');
      expect(mockSetLocation).not.toHaveBeenCalled();
    });

    it('is used up when the user is already on a join page', () => {
      renderAs({ id: 'u1' }, '/join/OTHER1');
      expect(mockSetLocation).not.toHaveBeenCalled();
      expect(getPendingJoinCode()).toBeNull();
    });

    it.each([
      ['an incomplete profile', { missingProfileFields: ['birthDate'] }, '/complete-profile'],
      ['pending consent', { coppaStatus: 'pending_consent' }, '/parental-consent'],
      ['revoked consent', { coppaStatus: 'consent_revoked' }, '/login'],
    ])('waits for %s', (_label, extra, target) => {
      renderAs({ id: 'u1', ...extra }, '/my-dashboard');
      expect(mockSetLocation).toHaveBeenCalledTimes(1);
      expect(mockSetLocation).toHaveBeenCalledWith(target);
      expect(getPendingJoinCode()).toBe('JOINBTA');
    });

    it.each(['/dashboard', '/admin'])('is also used on the default landing page %s', (landing) => {
      renderAs({ id: 'u1' }, landing);
      expect(mockSetLocation).toHaveBeenCalledWith('/join/JOINBTA');
    });

    it('does not take over a deep link, and waits for the next landing page', () => {
      renderAs({ id: 'u1' }, '/reports/r1');
      expect(mockSetLocation).not.toHaveBeenCalled();
      expect(getPendingJoinCode()).toBe('JOINBTA');
    });

    it.each(['pending_consent', 'needs_parent_email', 'consent_revoked'])('survives a join page that %s blocks', (coppaStatus) => {
      renderAs({ id: 'u1', coppaStatus }, '/join/JOINBTA');
      expect(getPendingJoinCode()).toBe('JOINBTA');
    });

    it('does not move a signed-in user away from a public page', () => {
      renderAs({ id: 'u1' }, '/privacy');
      expect(mockSetLocation).not.toHaveBeenCalled();
    });
  });
});
