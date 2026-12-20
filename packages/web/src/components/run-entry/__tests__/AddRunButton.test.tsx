import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import { AddRunButton } from '../AddRunButton';

const apiRequest = vi.fn();
vi.mock('@/lib/queryClient', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

const renderButton = (props: Parameters<typeof AddRunButton>[0]) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } })}>
      <AddRunButton {...props} />
    </QueryClientProvider>
  );

describe('AddRunButton', () => {
  beforeEach(() => {
    apiRequest.mockReset().mockResolvedValue({ json: async () => ({}) });
  });

  it('posts the run with only the splits that were typed', async () => {
    const user = userEvent.setup();
    renderButton({ athleteId: 'a1', defaultDate: '2026-04-10' });
    await user.click(screen.getByRole('button', { name: /add run/i }));
    await user.type(screen.getByLabelText('Final time (s)'), '5.1');
    await user.type(screen.getByLabelText('20 yd'), '2.95');
    await user.click(screen.getByRole('button', { name: 'Save run' }));

    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    const [method, url, body] = apiRequest.mock.calls[0];
    expect([method, url]).toEqual(['POST', '/api/measurements/runs']);
    expect(body).toMatchObject({
      athleteId: 'a1', date: '2026-04-10', drillMetric: 'DASH_40YD', finalTime: 5.1,
      splits: [{ distance: 20, time: 2.95 }],
    });
  });

  it('shows why a run cannot be saved and warns about implausible times', async () => {
    const user = userEvent.setup();
    renderButton({ athleteId: 'a1', eventId: 'e1' });
    await user.click(screen.getByRole('button', { name: /add run/i }));
    await user.type(screen.getByLabelText('Final time (s)'), '2');
    expect(screen.getByText(/unusually fast/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('30 yd'), '3');
    await user.click(screen.getByRole('button', { name: 'Save run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('less than the final time');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('cannot be opened when disabled', () => {
    renderButton({ athleteId: 'a1', disabled: true });
    expect(screen.getByRole('button', { name: /add run/i })).toBeDisabled();
  });
});
