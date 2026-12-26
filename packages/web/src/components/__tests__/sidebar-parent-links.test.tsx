/** A user with linked children gets the parent links next to the links of their own role (AM-FEAT-038). */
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

describe('Sidebar parent links', () => {
  beforeEach(() => {
    mockUseLocation = () => ['/dashboard'];
    mockUseContextualLabels = () => ({ teams: 'Teams', athletes: 'Athletes' });
    mockUseQuery = () => ({ data: null });
  });
  const show = async (user: Record<string, unknown>) => {
    mockUseAuth = () => ({ user: { id: 'user-1', isSiteAdmin: false, ...user }, logout: vi.fn() });
    const Sidebar = (await import('../sidebar')).default;
    render(<Sidebar />);
    await waitFor(() => expect(screen.getByTestId('navigation-menu')).toBeInTheDocument());
  };

  it.each(['coach', 'org_admin', 'athlete', 'parent'])('shows them once for a %s with a linked child', async (role) => {
    await show({ role, hasLinkedChildren: true });
    expect(screen.getAllByText('My Children')).toHaveLength(1);
    expect(screen.getAllByText('Link a Child')).toHaveLength(1);
  });

  it('hides them for a coach without a linked child', async () => {
    await show({ role: 'coach', hasLinkedChildren: false });
    expect(screen.queryByText('My Children')).not.toBeInTheDocument();
  });
});
