/** A minor sees their own birth date read-only with a note; everyone else can edit it. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AthleteModal from '../athlete-modal';

const mockApiRequest = vi.fn();
vi.mock('@/lib/queryClient', () => ({ apiRequest: (...args: any[]) => mockApiRequest(...args) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
const auth = vi.hoisted(() => ({ userId: 'ath-1' }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: auth.userId }, organizationContext: null }) }));
vi.mock('@/hooks/useContextualLabels', () => ({
  useContextualLabels: () => ({ team: 'Team', teams: 'Teams', athlete: 'Athlete' }),
}));
vi.mock('@/lib/sports-api', () => ({
  useSports: () => ({ data: [], isLoading: false }),
  usePositionsForSports: () => ({ data: {}, isLoading: false }),
}));

const MINOR_DOB = `${new Date().getFullYear() - 14}-01-01`;
const NOTE = /only your coach, organization admin or support can change/i;

describe('AthleteModal birth date', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApiRequest.mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] }) as unknown as Response));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const open = (userId: string, birthDate: string | null, birthYear?: number) => {
    auth.userId = userId;
    const athlete = { id: 'ath-1', firstName: 'Ann', lastName: 'One', emails: ['ann@test.com'], birthDate, birthYear, teams: [] } as any;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AthleteModal isOpen onClose={vi.fn()} athlete={athlete} />
      </QueryClientProvider>,
    );
    return screen.getByTestId('input-athlete-birthdate');
  };

  it('is read-only with a note for a minor on their own profile, and still submits unchanged', async () => {
    const input = open('ath-1', MINOR_DOB);
    expect(input).toHaveAttribute('readonly');
    expect(input).toHaveAccessibleDescription(NOTE);
    fireEvent.click(screen.getByTestId('submit-athlete'));
    await waitFor(() => expect(mockApiRequest).toHaveBeenCalledWith(
      'PUT', '/api/athletes/ath-1', expect.objectContaining({ birthDate: MINOR_DOB })));
  });

  it.each([
    ['a coach editing a minor', 'coach-1', MINOR_DOB],
    ['an adult on their own profile', 'ath-1', '1990-01-01'],
    ['a user with no birth date on file', 'ath-1', null],
  ])('is editable for %s', (_label, userId, birthDate) => {
    expect(open(userId, birthDate)).not.toHaveAttribute('readonly');
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('tells a minor with only a birth year on file which year the date must be in', () => {
    const year = new Date().getFullYear() - 14;
    const input = open('ath-1', null, year);
    expect(input).not.toHaveAttribute('readonly');
    expect(input).toHaveAccessibleDescription(`Your birth date must be in ${year}, the birth year on file.`);
  });

  it.each([
    ['a coach', 'coach-1', new Date().getFullYear() - 14],
    ['an adult', 'ath-1', 1990],
  ])('shows no year hint to %s', (_label, userId, birthYear) => {
    open(userId, null, birthYear);
    expect(screen.queryByText(/birth year on file/i)).not.toBeInTheDocument();
  });
});
