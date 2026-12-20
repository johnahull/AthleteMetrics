import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Profile from '../profile';
import NotificationSettingsPage from '../notification-settings';

vi.mock('wouter', () => ({
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
  Redirect: () => null,
  useLocation: () => ['/', vi.fn()],
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'u1', firstName: 'Cora', lastName: 'Coach', email: 'c@example.com', username: 'coach' },
    isLoading: false,
  }),
}));

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock('@/components/api-tokens/ApiTokensCard', () => ({
  ApiTokensCard: () => <div data-testid="api-tokens-card" />,
}));

vi.mock('@/components/notifications/notification-preferences-card', () => ({
  NotificationPreferencesCard: () => <div data-testid="notification-preferences-card" />,
}));

const renderPage = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe('API tokens card placement', () => {
  it('is on the profile page', () => {
    renderPage(<Profile />);
    expect(screen.getByTestId('api-tokens-card')).toBeInTheDocument();
  });

  it('is not on the notification settings page', () => {
    renderPage(<NotificationSettingsPage />);
    expect(screen.getByTestId('notification-preferences-card')).toBeInTheDocument();
    expect(screen.queryByTestId('api-tokens-card')).not.toBeInTheDocument();
  });
});
