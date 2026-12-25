import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CompleteProfile from '../complete-profile';

vi.mock('wouter', () => ({ useLocation: () => ['/complete-profile', vi.fn()] }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', missingProfileFields: ['birthDate'] }, isLoading: false, logout: vi.fn() }) }));
vi.mock('@/lib/api', () => ({ apiClient: { post: vi.fn().mockResolvedValue({}) } }));

describe('CompleteProfile', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    ['?redirect=%2Fmy-sessions%2Fs1', '/my-sessions/s1'],
    ['?redirect=//evil.com', '/dashboard'],
    ['', '/dashboard'],
  ])('%s continues to %s', async (search, target) => {
    const assign = vi.fn();
    vi.stubGlobal('location', { search, pathname: '/complete-profile', origin: 'http://localhost', assign });
    render(<QueryClientProvider client={new QueryClient()}><CompleteProfile /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1990-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(target));
  });
});
