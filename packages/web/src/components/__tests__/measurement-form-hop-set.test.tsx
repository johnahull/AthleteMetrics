/** 10/5 repeat hop: jump height and contact time can be saved with the RSI as one set. */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'coach-1', role: 'coach' } }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: (a: unknown) => toast(a) }) }));

const toast = vi.fn();
const apiRequest = vi.fn();
vi.mock('@/lib/queryClient', () => ({ apiRequest: (...a: unknown[]) => apiRequest(...a) }));
vi.mock('@/components/measurement/LastSetContextLine', () => ({ LastSetContextLine: () => null }));
vi.mock('@/components/ui/athlete-selector', () => ({
  AthleteSelector: ({ onSelect }: { onSelect: (a: unknown) => void }) => (
    <button type="button" data-testid="pick-athlete" onClick={() => onSelect({ id: 'ath-1', fullName: 'Jordan Lee', birthYear: 2008 })}>
      pick
    </button>
  ),
}));
vi.mock('@/hooks/use-available-metrics', () => ({
  useAvailableMetrics: () => ({
    metrics: [
      { code: 'FLY10_TIME', label: '10-Yard Fly', unit: 's' },
      { code: 'RSI_105', label: 'RSI 10/5', unit: 'ratio' },
      { code: 'RSI_105_HEIGHT', label: 'Hop height', unit: 'in' },
      { code: 'RSI_105_GCT', label: 'Hop contact', unit: 's' },
    ],
    isLoading: false,
    error: null,
  }),
}));

import MeasurementForm from '../measurement-form';

beforeAll(() => {
  const proto = Element.prototype as any;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});

const renderForm = async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeasurementForm />
    </QueryClientProvider>
  );
  await user.click(screen.getByTestId('pick-athlete'));
  return user;
};

// happy-dom's click does not submit a form with step-constrained number inputs; a browser does (see the E2E)
const submit = () => fireEvent.submit(screen.getByTestId('submit-measurement').closest('form')!);
const pickRsi = async () => {
  const user = await renderForm();
  await user.click(screen.getByTestId('metric-select'));
  await user.click(await screen.findByRole('option', { name: 'RSI 10/5' }));
  fireEvent.change(screen.getByTestId('measurement-value'), { target: { value: '1.74' } });
  return user;
};
const height = () => screen.getByLabelText('Average jump height (in)');
const contact = () => screen.getByLabelText('Average contact time (s)');
const posted = () => apiRequest.mock.calls.map((c) => [c[1], c[2]] as [string, any]);

describe('MeasurementForm: 10/5 hop set', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    toast.mockReset();
    apiRequest.mockResolvedValue({ json: async () => ({}) });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the extra inputs only for RSI_105', async () => {
    await renderForm();
    expect(screen.queryByLabelText('Average contact time (s)')).not.toBeInTheDocument();
  });

  it('posts a single measurement when both are empty', async () => {
    const user = await pickRsi();
    submit();
        await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0][0]).toBe('/api/measurements');
  });

  it('posts the set when one is filled, then clears it with a new set id', async () => {
    const user = await pickRsi();
    await user.type(height(), '15.4');
    await user.type(contact(), '0.22');
    submit();
    await waitFor(() => expect(posted()).toHaveLength(1));
    const [url, body] = posted()[0];
    expect(url).toBe('/api/measurements/hop-sets');
    expect(body).toMatchObject({ athleteId: 'ath-1', rsi: 1.74, height: 15.4, contactTime: 0.22 });
    await waitFor(() => expect(height()).toHaveValue(null));
    fireEvent.change(screen.getByTestId('measurement-value'), { target: { value: '1.8' } });
    await user.type(height(), '16');
    submit();
    await waitFor(() => expect(posted()).toHaveLength(2));
    expect(posted()[1][1].setId).not.toBe(body.setId);
    expect(posted()[1][1].contactTime).toBeUndefined();
  });

  it('refuses contact time typed in milliseconds without posting', async () => {
    const user = await pickRsi();
    await user.type(contact(), '220');
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Contact time is in seconds');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('keeps the set id for a retry and treats 409 as saved', async () => {
    apiRequest.mockRejectedValueOnce(new Error('500: {"message":"Failed to save the hop set"}'))
      .mockRejectedValueOnce(new Error('409: {"message":"This entry is already saved"}'));
    const user = await pickRsi();
    await user.type(height(), '15.4');
    submit();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Error' })));
    submit();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Success' })));
    expect(posted()[0][1].setId).toBe(posted()[1][1].setId);
    expect(height()).toHaveValue(null);
  });

  it('keeps height typed before the athlete was picked', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeasurementForm />
      </QueryClientProvider>
    );
    await user.click(screen.getByTestId('metric-select'));
    await user.click(await screen.findByRole('option', { name: 'RSI 10/5' }));
    fireEvent.change(screen.getByTestId('measurement-value'), { target: { value: '1.74' } });
    fireEvent.change(height(), { target: { value: '15.4' } });
    await user.click(screen.getByTestId('pick-athlete'));
    expect(height()).toHaveValue(15.4);
  });

  it('does not report success for values changed after a lost answer', async () => {
    apiRequest.mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockRejectedValueOnce(new Error('409: {"message":"This entry is already saved"}'));
    await pickRsi();
    fireEvent.change(height(), { target: { value: '15.4' } });
    submit();
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    fireEvent.change(height(), { target: { value: '16.4' } });
    submit();
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Already saved' })));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Success' }));
  });
});
