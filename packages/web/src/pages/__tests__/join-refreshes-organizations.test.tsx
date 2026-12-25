/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const refetchOrganizations = vi.fn(async () => {});
const setLocation = vi.fn();

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'u1', firstName: 'Test', lastName: 'Athlete' },
    isLoading: false,
    userOrganizations: [],
    refetchOrganizations,
  }),
}));
vi.mock('wouter', () => ({
  useLocation: () => ['/', setLocation],
  useParams: () => ({ code: 'ABCD12' }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import JoinByCode from '../join-by-code';
import JoinOrganization from '../join-organization';

const organization = {
  id: 'o1', name: 'Texas FC', description: null, location: null,
  orgType: 'club', memberCount: 1, autoApproveRequests: true,
};

function renderPage(page: React.ReactElement, status: 'approved' | 'pending') {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.startsWith('/api/organizations/join/')
      ? { organization }
      : { request: { status }, message: 'ok' },
  })));
  render(<QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>);
}

async function joinByCode() {
  fireEvent.click(await screen.findByRole('button', { name: /join organization/i }));
}

async function joinByLookup() {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ABCD12' } });
  fireEvent.click(screen.getByRole('button', { name: /look up/i }));
  fireEvent.click(await screen.findByRole('button', { name: /join|request/i }));
}

describe.each([
  ['join-by-code', <JoinByCode />, joinByCode],
  ['join-organization', <JoinOrganization />, joinByLookup],
])('%s', (_name, page, join) => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('reloads memberships when the join is approved', async () => {
    renderPage(page, 'approved');
    await join();
    await waitFor(() => expect(setLocation).toHaveBeenCalledWith('/'));
    expect(refetchOrganizations).toHaveBeenCalledTimes(1);
  });

  it('does not reload memberships for a pending request', async () => {
    renderPage(page, 'pending');
    await join();
    await waitFor(() => expect(setLocation).toHaveBeenCalledWith('/my-requests'));
    expect(refetchOrganizations).not.toHaveBeenCalled();
  });
});
