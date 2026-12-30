/** The join page proves the code when registering: an event of another organization may need it. */
import { it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('wouter', () => ({
  useParams: () => ({ code: 'ABC12345' }),
  Link: ({ children }: any) => <a>{children}</a>,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/events', () => ({ EventStatusBadge: () => null }));

import EventJoin from '../event-join';

it('sends the event code with the registration', async () => {
  const event = { id: 'e1', name: 'Combine', status: 'published', startDate: '2099-06-10T00:00:00.000Z', registrationMode: 'open' };
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(event), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}><EventJoin /></QueryClientProvider>);

  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Register for Event' }));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/events/e1/register', expect.anything()));
  const call = fetchMock.mock.calls.find(([url]) => url === '/api/events/e1/register')!;
  expect(JSON.parse(call[1]!.body as string)).toMatchObject({ eventCode: 'ABC12345' });
  vi.unstubAllGlobals();
});
