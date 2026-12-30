import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import OrganizationProfile from '../organization-profile';

const { apiRequestMock } = vi.hoisted(() => ({ apiRequestMock: vi.fn() }));

vi.mock('wouter', () => ({
  useParams: () => ({ id: 'org-123' }),
  useLocation: () => ['/organizations/org-123', vi.fn()],
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', isSiteAdmin: true }, userOrganizations: [], setOrganizationContext: vi.fn() }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/organization-metrics-card', () => ({ default: () => null }));
vi.mock('@/lib/queryClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/queryClient')>()),
  apiRequest: apiRequestMock,
}));

const profile = { organization: { id: 'org-123', name: 'Test Organization' }, coaches: [], athletes: [], invitations: [] };

describe('Organization profile - create user form', () => {
  beforeEach(() => {
    apiRequestMock.mockReset().mockResolvedValue({ json: async () => ({ id: 'new-1' }) });
    global.fetch = vi.fn(async () => new Response(JSON.stringify(profile))) as any;
  });

  it('refuses a weak password, then sends the typed address as emails', async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => profile } } });
    render(<QueryClientProvider client={client}><OrganizationProfile /></QueryClientProvider>);

    await user.click(await screen.findByTestId('button-manage-users'));
    await user.type(await screen.findByTestId('input-first-name'), 'Casey');
    await user.type(screen.getByTestId('input-last-name'), 'Coach');
    await user.type(screen.getByTestId('input-username'), 'caseycoach');
    await user.type(screen.getByTestId('input-email'), 'casey@example.com');
    await user.type(screen.getByTestId('input-password'), 'abc123');
    const submit = screen.getByRole('button', { name: 'Create User' });
    await user.click(submit);
    expect(await screen.findByText('Password must be at least 12 characters')).toBeInTheDocument();
    expect(apiRequestMock).not.toHaveBeenCalled();

    await user.clear(screen.getByTestId('input-password'));
    await user.type(screen.getByTestId('input-password'), 'TestPass123!');
    await user.click(submit);
    await waitFor(() =>
      expect(apiRequestMock).toHaveBeenCalledWith('POST', '/api/organizations/org-123/users', {
        firstName: 'Casey',
        lastName: 'Coach',
        username: 'caseycoach',
        emails: ['casey@example.com'],
        password: 'TestPass123!',
        role: 'coach',
      }),
    );
  });
});
