import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import OrganizationProfile from '../organization-profile';

vi.mock('wouter', () => ({
  useParams: () => ({ id: 'org-123' }),
  useLocation: () => ['/organizations/org-123', vi.fn()],
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'member-1', isSiteAdmin: false } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/organization-metrics-card', () => ({ default: () => null }));

const profile = { organization: { id: 'org-123', name: 'Test Organization' }, coaches: [], athletes: [], invitations: [] };

describe('Organization profile for a member who is not a site admin', () => {
  it.each(['org_admin', 'coach'])('renders for %s with the membership shape the API returns', async (role) => {
    // GET /api/auth/me/organizations: flat organizationName, no nested organization
    const memberships = [{ organizationId: 'org-123', organizationName: 'Test Organization', role, createdAt: '2026-01-01' }];
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, queryFn: async ({ queryKey }) => (queryKey[0] === '/api/auth/me/organizations' ? memberships : profile) },
      },
    });
    render(<QueryClientProvider client={client}><OrganizationProfile /></QueryClientProvider>);
    expect(await screen.findByText('Test Organization')).toBeInTheDocument();
  });
});
