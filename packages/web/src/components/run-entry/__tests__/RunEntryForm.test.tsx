import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import { RunEntryForm } from '../RunEntryForm';

const apiRequest = vi.fn();
vi.mock('@/lib/queryClient', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));

// The real picker is a searchable popover; a plain stand-in is enough to pick an athlete
vi.mock('@/components/ui/athlete-selector', () => ({
  AthleteSelector: ({ athletes, selectedAthlete, onSelect }: any) => (
    <div>
      <span data-testid="picked">{selectedAthlete?.id ?? 'none'}</span>
      {athletes.map((a: any) => <button key={a.id} type="button" onClick={() => onSelect(a)}>{a.fullName}</button>)}
    </div>
  ),
}));

const renderForm = (props: Parameters<typeof RunEntryForm>[0] = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } })}>
      <RunEntryForm athleteId="a1" defaultDate="2026-04-10" {...props} />
    </QueryClientProvider>
  );

const ok = { json: async () => ({}) };
const bodyOf = (call: number) => apiRequest.mock.calls[call][2] as { runId: string };

async function typeRun(user: ReturnType<typeof userEvent.setup>, final: string, split: string) {
  await user.type(screen.getByLabelText('Final time (s)'), final);
  await user.type(screen.getByLabelText('20 yd'), split);
}

describe('RunEntryForm', () => {
  beforeEach(() => {
    apiRequest.mockReset().mockResolvedValue(ok);
  });

  it('clears the times on screen after a save, keeps the date and run type, and focuses the final time', async () => {
    const user = userEvent.setup();
    renderForm();
    await typeRun(user, '5.1', '2.95');
    await user.click(screen.getByRole('button', { name: 'Save run' }));

    await waitFor(() => expect(screen.getByLabelText('Final time (s)')).toHaveValue(null));
    expect(screen.getByLabelText('20 yd')).toHaveValue(null);
    expect(screen.getByLabelText('Date')).toHaveValue('2026-04-10');
    expect(screen.getByLabelText('Run type')).toHaveTextContent('40');
    await waitFor(() => expect(screen.getByLabelText('Final time (s)')).toHaveFocus());
  });

  it.each([
    ['of one organization', ['o1', 'o1'], false, 'Team (optional)'],
    ['of two organizations', ['o1', 'o2'], false, 'Team'],
    // Without a team an athlete's own run is personal: no organization would see it
    ['of one organization, entering their own', ['o1', 'o1'], true, 'Team'],
  ])('labels the team picker for teams %s', async (_name, orgs, selfEntry, label) => {
    const teams = orgs.map((organizationId, i) => ({ teamId: `t${i}`, teamName: `T${i}`, organizationId }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => teams } } })}>
        <RunEntryForm athleteId="a1" defaultDate="2026-04-10" selfEntry={selfEntry} />
      </QueryClientProvider>
    );
    expect(await screen.findByText(label, { selector: 'label' })).toBeInTheDocument();
  });

  it('does not call the team optional when a coach picks themself', async () => {
    const teams = ['t1', 't2'].map((teamId) => ({ teamId, teamName: teamId, organizationId: 'o1' }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => teams } } })}>
        <RunEntryForm athleteId="me" defaultDate="2026-04-10" />
      </QueryClientProvider>
    );
    expect(await screen.findByText('Team', { selector: 'label' })).toBeInTheDocument();
  });

  it('keeps the chosen athlete after a save', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (String(queryKey[0]) === '/api/athletes' ? [{ id: 'a9', fullName: 'Ann Fast' }] : []) } } })}>
        <RunEntryForm defaultDate="2026-04-10" />
      </QueryClientProvider>
    );
    await user.click(await screen.findByRole('button', { name: 'Ann Fast' }));
    await typeRun(user, '5.1', '2.95');
    await user.click(screen.getByRole('button', { name: 'Save run' }));

    await waitFor(() => expect(screen.getByLabelText('Final time (s)')).toHaveValue(null));
    expect(apiRequest.mock.calls[0][2]).toMatchObject({ athleteId: 'a9' });
    expect(screen.getByTestId('picked')).toHaveTextContent('a9');
  });

  it('posts the next run with a new run id', async () => {
    const user = userEvent.setup();
    renderForm();
    await typeRun(user, '5.1', '2.95');
    await user.click(screen.getByRole('button', { name: 'Save run' }));
    await waitFor(() => expect(screen.getByLabelText('Final time (s)')).toHaveValue(null));
    await typeRun(user, '5.0', '2.9');
    await user.click(screen.getByRole('button', { name: 'Save run' }));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).runId).not.toEqual(bodyOf(0).runId);
  });

  it('treats a 409 as already saved: clears the form and uses a new run id next', async () => {
    const user = userEvent.setup();
    apiRequest.mockRejectedValueOnce(new Error('409: {"message":"duplicate"}'));
    renderForm();
    await typeRun(user, '5.1', '2.95');
    await user.click(screen.getByRole('button', { name: 'Save run' }));
    await waitFor(() => expect(screen.getByLabelText('Final time (s)')).toHaveValue(null));
    await typeRun(user, '5.0', '2.9');
    await user.click(screen.getByRole('button', { name: 'Save run' }));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).runId).not.toEqual(bodyOf(0).runId);
  });

  it('keeps the times and the same run id after a failed save', async () => {
    const user = userEvent.setup();
    apiRequest.mockRejectedValueOnce(new Error('500: {"message":"boom"}'));
    renderForm();
    await typeRun(user, '5.1', '2.95');
    await user.click(screen.getByRole('button', { name: 'Save run' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
    expect(screen.getByLabelText('Final time (s)')).toHaveValue(5.1);
    expect(screen.getByLabelText('20 yd')).toHaveValue(2.95);
    await user.click(screen.getByRole('button', { name: 'Save run' }));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).runId).toEqual(bodyOf(0).runId);
  });

  it('shows Cancel only when given an onCancel', async () => {
    const onCancel = vi.fn();
    const { unmount } = renderForm();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    unmount();
    renderForm({ onCancel });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });
});
