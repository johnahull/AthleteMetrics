/** Compare Runs shows for a coach of any organization, whatever the session role says (AM-FEAT-040). */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

// Store original mock implementations
let mockUseAuth: any;
let mockUseQuery: any;
let mockUseLocation: any;
let mockUseContextualLabels: any;

// Mock all dependencies
vi.mock('@/lib/auth', () => ({
  useAuth: vi.fn(() => mockUseAuth()),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQuery: vi.fn((options: any) => mockUseQuery(options)),
  };
});

vi.mock('wouter', () => ({
  useLocation: vi.fn(() => mockUseLocation()),
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('@/hooks/useContextualLabels', () => ({
  useContextualLabels: vi.fn(() => mockUseContextualLabels()),
}));

// Mock NavigationMenu to expose navigation items for testing
vi.mock('../navigation-menu', () => ({
  NavigationMenu: ({ navigation }: { navigation: any[] }) => (
    <nav data-testid="navigation-menu">
      {navigation.map((item: any) => (
        <a key={item.name} href={item.href} data-testid={`nav-item-${item.name.toLowerCase().replace(/\s+/g, '-')}`}>
          {item.name}
        </a>
      ))}
    </nav>
  ),
}));

vi.mock('../user-profile-display', () => ({
  UserProfileDisplay: () => <div data-testid="user-profile-display" />,
}));

vi.mock('../organization-display', () => ({
  OrganizationDisplay: () => <div data-testid="organization-display" />,
}));

vi.mock('../athlete/OrgSwitcher', () => ({
  OrgSwitcher: () => <div data-testid="org-switcher" />,
}));

// Mock use-my-reports hook (used by sidebar for report badge)
vi.mock('@/hooks/use-my-reports', () => ({
  useUnreadReportCount: vi.fn(() => ({ data: 0, isLoading: false })),
  useMyReports: vi.fn(() => ({ data: { reports: [] }, isLoading: false })),
  useMarkReportViewed: vi.fn(() => ({ mutate: vi.fn() })),
}));

describe('Sidebar Compare Runs link', () => {
  const setUp = (role: string) => {
    mockUseLocation = () => ['/', vi.fn()];
    mockUseContextualLabels = () => ({ teams: 'Teams', athletes: 'Athletes' });
    mockUseAuth = () => ({ user: { id: 'u', role: 'athlete', isSiteAdmin: false }, organizationContext: null, userOrganizations: [] });
    mockUseQuery = (options: any) => {
      const key = options.queryKey?.[0] || '';
      if (key.includes('/api/auth/me/organizations')) return { data: [{ organizationId: 'a', role: 'athlete' }, { organizationId: 'b', role }] };
      return { data: undefined };
    };
  };

  it('shows for an athlete here who coaches elsewhere', async () => {
    setUp('coach');
    const Sidebar = (await import('../sidebar')).default;
    render(<Sidebar />);
    await waitFor(() => expect(screen.getByTestId('nav-item-compare-runs')).toBeInTheDocument());
  });

  it('is hidden from someone who only is an athlete', async () => {
    setUp('athlete');
    const Sidebar = (await import('../sidebar')).default;
    render(<Sidebar />);
    expect(screen.queryByTestId('nav-item-compare-runs')).not.toBeInTheDocument();
  });
});
