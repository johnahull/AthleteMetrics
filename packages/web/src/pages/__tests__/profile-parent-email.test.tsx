/** The parent email is not shown to most users, so saving the profile must not send null, which clears it. */
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Profile from '../profile';

const mockApiRequest = vi.fn();
vi.mock('@/lib/queryClient', () => ({ apiRequest: (...args: any[]) => mockApiRequest(...args) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', firstName: 'Ann', lastName: 'One', role: 'coach' } }) }));
vi.mock('@/components/api-tokens/ApiTokensCard', () => ({ ApiTokensCard: () => null }));

it('saves the profile without a parent email', async () => {
  mockApiRequest.mockResolvedValue({ json: async () => ({ firstName: 'Ann', lastName: 'One' }) });
  render(<QueryClientProvider client={new QueryClient()}><Profile /></QueryClientProvider>);
  fireEvent.submit(screen.getByDisplayValue('Ann').closest('form')!);
  await waitFor(() => expect(mockApiRequest).toHaveBeenCalled());
  expect(mockApiRequest).toHaveBeenCalledWith('PUT', '/api/profile', { firstName: 'Ann', lastName: 'One', parentEmail: undefined });
  expect(mockApiRequest.mock.calls[0][2].parentEmail).toBeUndefined();
});
