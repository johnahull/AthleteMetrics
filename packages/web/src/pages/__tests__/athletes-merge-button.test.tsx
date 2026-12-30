/**
 * Athletes page: "Merge Profiles" is offered only to org admins, as the merge API refuses everyone else.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Athletes from '../athletes';

vi.mock('wouter', () => ({
  useLocation: () => ['/athletes', vi.fn()],
  useSearch: () => window.location.search,
}));

let role = 'coach';
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'test-user-id', isSiteAdmin: false, role },
    organizationContext: 'test-org-id',
    userOrganizations: [{ organizationId: 'test-org-id', role }],
  }),
}));

vi.mock('@/components/athlete-modal', () => ({ default: () => null }));
vi.mock('@/components/invitation-modal', () => ({ InvitationModal: () => null }));

const athletes = [
  {
    id: 'athlete-1',
    firstName: 'Alice',
    lastName: 'Anderson',
    fullName: 'Alice Anderson',
    birthYear: 2005,
    positions: [],
    sports: [],
    emails: [],
    isActive: true,
    teams: [],
  },
  { id: 'athlete-2', firstName: 'Bo', lastName: 'Brown', fullName: 'Bo Brown', positions: [], sports: [], emails: [], isActive: true, teams: [] },
];

describe('Athletes page - merge button', () => {
  beforeEach(() => {
    // The table with checkboxes is the desktop view
    window.innerWidth = 1440;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => ({ ok: true, json: async () => (url.includes('/api/athletes') ? athletes : []) }) as Response),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([['org_admin', 1], ['coach', 0]])('with two athletes selected, %s sees it %i time(s)', async (as, count) => {
    role = as as string;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Athletes />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId('checkbox-athlete-athlete-1'));
    fireEvent.click(screen.getByTestId('checkbox-athlete-athlete-2'));

    expect(screen.getByTestId('button-clear-selection')).toBeInTheDocument();
    expect(screen.queryAllByTestId('button-merge-profiles')).toHaveLength(count as number);
  });
});
