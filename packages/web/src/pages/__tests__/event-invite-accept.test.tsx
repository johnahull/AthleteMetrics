import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EventInvite from '../event-invite';

const invitation = {
  status: 'pending',
  expiresAt: '2999-01-01T00:00:00.000Z',
  event: { id: 'e1', name: 'Combine', status: 'published', startDate: '2999-01-02T00:00:00.000Z', endDate: null },
};

vi.mock('wouter', () => ({
  useParams: () => ({ token: 't' }),
  Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/events-api', () => ({
  useInvitationByToken: () => ({ data: { ...invitation }, isLoading: false, error: null }),
  // The real mutation refetches the invitation, which then reads as accepted
  useAcceptInvitation: () => ({ mutateAsync: async () => { invitation.status = 'accepted'; }, isPending: false }),
  useDeclineInvitation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

describe('EventInvite after accepting', () => {
  it('keeps the confirmation when the refetched invitation reads as accepted', async () => {
    const user = userEvent.setup();
    render(<EventInvite />);
    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));

    expect(await screen.findByRole('heading', { name: "You're Registered!" })).toBeInTheDocument();
    expect(screen.queryByText('Already Accepted')).not.toBeInTheDocument();
  });
});
