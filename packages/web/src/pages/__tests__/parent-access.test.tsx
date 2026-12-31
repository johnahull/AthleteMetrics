/**
 * Parent pages open for anyone with an active link to a child, whatever role they hold (AM-FEAT-038), and the
 * profile page treats a parent email on file as locked.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom';
import { KEPT_AFTER_PRIVACY_DELETION } from '@shared/coppa-utils';
import ParentDashboard from '../parent-dashboard';
import ParentLinkChild from '../parent-link-child';
import ParentChildDetail from '../parent-child-detail';
import Dashboard from '../dashboard';
import Profile from '../profile';
import { MobileBottomNav } from '@/components/mobile-bottom-nav';
import { getQueryFn } from '@/lib/queryClient';

const setLocation = vi.fn();
let mockUser: Record<string, unknown>;
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: mockUser, logout: vi.fn(), organizationContext: null, userOrganizations: [] }),
}));
vi.mock('wouter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wouter')>()),
  useLocation: () => ['/', setLocation],
  useParams: () => ({ athleteId: 'child-1' }),
}));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => true }));
vi.mock('@/components/api-tokens/ApiTokensCard', () => ({ ApiTokensCard: () => null }));
vi.mock('@/components/athlete/add-note-dialog-provider', () => ({ useAddNoteDialog: () => ({ openAddNote: vi.fn() }) }));

const fetchMock = vi.fn();
let responses: Record<string, { status?: number; body: unknown }>;
const calls = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method);

function show(page: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: 'throw' }), retry: false } } });
  render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
}

beforeEach(() => {
  setLocation.mockReset();
  fetchMock.mockReset();
  responses = {
    '/api/parent/children': { body: [] },
    '/api/parent/link-requests': { body: [] },
    '/api/parent/children/child-1/consent-status': { body: {} },
    '/api/csrf-token': { body: { csrfToken: 't' } },
  };
  fetchMock.mockImplementation(async (url: string) => {
    const r = responses[url.replace(window.location.origin, '')] ?? { body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('parent pages', () => {
  const pages: Array<[string, React.ReactElement]> = [
    ['dashboard', <ParentDashboard />], ['link a child', <ParentLinkChild />], ['child detail', <ParentChildDetail />],
  ];

  it.each(pages)('%s opens for a coach who is linked to a child', async (_name, page) => {
    mockUser = { id: 'u1', role: 'coach', hasLinkedChildren: true };
    show(page);
    await waitFor(() => expect(document.body.textContent).not.toBe(''));
    expect(setLocation).not.toHaveBeenCalled();
  });

  it.each(pages)('%s sends a coach without a linked child away', async (_name, page) => {
    mockUser = { id: 'u1', role: 'coach', hasLinkedChildren: false };
    show(page);
    await waitFor(() => expect(setLocation).toHaveBeenCalledWith('/dashboard'));
  });

  it('tells a parent with an unverified email what to do, and sends the verification email', async () => {
    mockUser = { id: 'u1', role: 'parent', hasLinkedChildren: true };
    responses['/api/parent/children'] = { status: 403, body: { code: 'email_verification_required', message: 'x' } };
    show(<ParentDashboard />);
    expect(await screen.findByText(/verify your email/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /send verification email/i }));
    await waitFor(() => expect(calls('POST').map((c) => c[0])).toEqual(['/api/enhanced-auth/request-email-verification']));
  });

  it('says what is kept before a parent asks for deletion', async () => {
    mockUser = { id: 'u1', role: 'parent', hasLinkedChildren: true };
    responses['/api/parent/children/child-1/measurements'] = { body: [] };
    responses['/api/parent/children/child-1/reports'] = { body: [] };
    show(<ParentChildDetail />);
    fireEvent.mouseDown(screen.getByRole('tab', { name: /rights/i }));
    fireEvent.click(await screen.findByRole('button', { name: /request data deletion/i }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(KEPT_AFTER_PRIVACY_DELETION);
  });

  it('leaves the organization links and quick add out of the mobile navigation of a parent, and only of a parent', () => {
    mockUser = { id: 'u1', role: 'parent', hasLinkedChildren: true };
    const { rerender } = render(<MobileBottomNav />);
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('aria-label') ?? a.textContent)).not.toContain('Athletes');
    expect(screen.queryByText('Teams')).not.toBeInTheDocument();
    expect(screen.queryByTestId('quick-add-button')).not.toBeInTheDocument();
    expect(screen.getByText('Profile')).toBeInTheDocument();
    mockUser = { id: 'u1', role: 'coach', hasLinkedChildren: true };
    rerender(<MobileBottomNav key="coach" />);
    expect(screen.getByText('Teams')).toBeInTheDocument();
    expect(screen.getByTestId('quick-add-button')).toBeInTheDocument();
  });

  it('goes by the error code, not by the wording of the message', async () => {
    mockUser = { id: 'u1', role: 'parent', hasLinkedChildren: true };
    responses['/api/parent/children'] = { status: 500, body: { message: 'failed near email_verification_required' } };
    show(<ParentDashboard />);
    expect(await screen.findByText(/failed to load your children/i)).toBeInTheDocument();
    expect(screen.queryByText(/verify your email/i)).not.toBeInTheDocument();
  });

  it('sends a parent from the organization dashboard to the parent dashboard', async () => {
    mockUser = { id: 'u1', role: 'parent', hasLinkedChildren: true };
    show(<Dashboard />);
    await waitFor(() => expect(setLocation).toHaveBeenCalledWith('/parent-dashboard'));
  });
});

describe('profile page parent email', () => {
  const save = async () => {
    fireEvent.click(await screen.findByTestId('button-update-profile'));
    await waitFor(() => expect(calls('PUT')).toHaveLength(1));
    return JSON.parse(calls('PUT')[0][1].body);
  };
  beforeEach(() => {
    mockUser = { id: 'u1', role: 'athlete', firstName: 'A', lastName: 'B', email: 'a@example.com', username: 'ab' };
    responses['/api/profile'] = { body: { firstName: 'A', lastName: 'B' } };
  });

  it('is read-only for a minor who has one, and is not sent when the name is saved', async () => {
    responses['/api/users/u1/profile'] = { body: { isMinor: true, parentEmail: 'mum@example.com' } };
    show(<Profile />);
    const input = await screen.findByTestId('input-profile-parentEmail');
    expect(input).toHaveValue('mum@example.com');
    expect(input).toBeDisabled();
    expect(screen.getByText(/ask your organization admin/i)).toBeInTheDocument();
    expect(await save()).not.toHaveProperty('parentEmail');
  });

  it('can be added by a minor who has none', async () => {
    responses['/api/users/u1/profile'] = { body: { isMinor: true, parentEmail: null } };
    show(<Profile />);
    fireEvent.change(await screen.findByTestId('input-profile-parentEmail'), { target: { value: 'mum@example.com' } });
    expect(await save()).toMatchObject({ parentEmail: 'mum@example.com' });
  });
});
