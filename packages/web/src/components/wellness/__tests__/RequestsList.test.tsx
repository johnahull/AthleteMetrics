/**
 * RequestsList compliance (AM-FEAT-027): a standing (anytime) request shows an "Anytime" badge and its
 * 7- and 28-day compliance from the completion-rate endpoint; one-time requests are unchanged.
 */

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WellnessRequest } from '@shared/wellness-types';
import { apiRequest } from '@/lib/queryClient';
import RequestsList from '../RequestsList';

vi.mock('@/lib/queryClient', () => ({ apiRequest: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const baseRequest: WellnessRequest = {
  id: 'req-one',
  organizationId: 'org-1',
  templateId: 'template-1234567',
  requestedBy: 'coach-1',
  distributionMethod: 'athlete_account',
  targetAthleteIds: ['a-1', 'a-2'],
  targetTeamIds: null,
  publicToken: null,
  requiresAuth: true,
  scheduledFor: null,
  expiresAt: null,
  status: 'active',
  isStanding: false,
  createdAt: new Date('2026-11-01T00:00:00Z'),
};

const window = (entryDays: number, totalPossibleDays: number, percentage: number) => ({
  possibleDays: totalPossibleDays,
  entryDays,
  totalPossibleDays,
  percentage,
  perAthlete: [{ userId: 'a-1', entryDays }],
});

const athlete = (id: string, name: string, lastResponseDate: string | null = null) => ({ id, name, lastResponseDate });

function respond(body: unknown, ok = true) {
  vi.mocked(apiRequest).mockResolvedValue({ ok, json: async () => body } as Response);
}

async function openDialog(user: ReturnType<typeof userEvent.setup>, id: string) {
  await user.click(screen.getByTestId(`request-row-${id}`));
  return screen.findByTestId('request-detail-modal');
}

function renderList(requests: WellnessRequest[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RequestsList requests={requests} organizationId="org-1" />
    </QueryClientProvider>
  );
  return { ...view, queryClient };
}

describe('RequestsList compliance', () => {
  beforeEach(() => {
    vi.mocked(apiRequest).mockReset();
    respond({
      completed: 2,
      total: 5,
      percentage: 40,
      athletes: [athlete('a-1', 'Ada Able', '2026-11-03')],
      standing: true,
      windows: { last7: window(5, 7, 71), last28: window(12, 28, 43) },
    });
  });

  it('shows the Anytime badge and the 7- and 28-day compliance for a standing request', async () => {
    renderList([{ ...baseRequest, id: 'req-standing', isStanding: true }]);

    expect(screen.getByText('Anytime')).toBeInTheDocument();
    const text = screen.getByTestId('completion-text-req-standing');
    expect(await screen.findByText('2 of 5 athletes have answered')).toBeInTheDocument();
    expect(screen.getByText('Last 7 days: 71% of days answered')).toBeInTheDocument();
    expect(screen.getByText('Last 28 days: 43% of days answered')).toBeInTheDocument();
    expect(text).not.toHaveTextContent('athlete-days');
    expect(apiRequest).toHaveBeenCalledWith(
      'GET',
      '/api/organizations/org-1/wellness/requests/req-standing/completion-rate'
    );
  });

  it('hides the 28-day line until it covers more days than the 7-day one', async () => {
    respond({ completed: 1, total: 1, percentage: 100, standing: true, windows: { last7: window(1, 2, 50), last28: window(1, 2, 50) } });

    renderList([{ ...baseRequest, id: 'req-young', isStanding: true }]);

    expect(await screen.findByText('Last 7 days: 50% of days answered')).toBeInTheDocument();
    expect(screen.queryByText(/Last 28 days/)).not.toBeInTheDocument();
  });

  it('shows who has answered and "No complete days yet" when no complete UTC day has passed', async () => {
    respond({ completed: 1, total: 2, percentage: 50, standing: true, windows: { last7: window(0, 0, 0), last28: window(0, 0, 0) } });

    renderList([{ ...baseRequest, id: 'req-new', isStanding: true }]);

    expect(await screen.findByText('No complete days yet')).toBeInTheDocument();
    expect(screen.getByText('1 of 2 athletes have answered')).toBeInTheDocument();
    expect(screen.queryByText(/of days answered/)).not.toBeInTheDocument();
  });

  it('shows "No athletes" when the request targets no athletes', async () => {
    vi.mocked(apiRequest).mockResolvedValue({
      ok: true,
      json: async () => ({
        completed: 0,
        total: 0,
        percentage: 0,
        standing: true,
        windows: { last7: window(0, 0, 0), last28: window(0, 0, 0) },
      }),
    } as Response);

    renderList([{ ...baseRequest, id: 'req-empty', isStanding: true }]);

    expect(await screen.findByText('No athletes')).toBeInTheDocument();
    expect(screen.queryByText('No complete days yet')).not.toBeInTheDocument();
  });

  it('says it could not load the compliance when the request fails', async () => {
    vi.mocked(apiRequest).mockResolvedValue({ ok: false, json: async () => ({}) } as Response);

    renderList([{ ...baseRequest, id: 'req-err', isStanding: true }]);

    expect(await screen.findByText('Could not load')).toBeInTheDocument();
  });

  it('shows the template name, or the short template id when there is none', () => {
    renderList([
      { ...baseRequest, id: 'req-named', templateName: 'Morning check' },
      { ...baseRequest, id: 'req-unnamed' },
    ]);

    expect(screen.getByTestId('request-row-req-named')).toHaveTextContent('Morning check');
    expect(screen.getByTestId('request-row-req-unnamed')).toHaveTextContent('Template #template');
  });

  it('shows the real counts of a one-time request without fetching its details', () => {
    renderList([
      { ...baseRequest, completion: { completed: 1, total: 4 } },
      { ...baseRequest, id: 'req-nobody', completion: { completed: 0, total: 0 } },
      { ...baseRequest, id: 'req-unknown' },
    ]);

    expect(screen.queryByText('Anytime')).not.toBeInTheDocument();
    expect(screen.getByTestId('completion-text-req-one')).toHaveTextContent('1/4 - 25%');
    expect(screen.getByTestId('completion-text-req-nobody')).toHaveTextContent('No athletes');
    expect(screen.getByTestId('completion-text-req-unknown')).toHaveTextContent('—');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('opens the athletes of a one-time request on a row click', async () => {
    const user = userEvent.setup();
    respond({ completed: 1, total: 2, percentage: 50, athletes: [athlete('a-1', 'Ada Able', '2026-11-03'), athlete('a-2', 'Ben Best')] });
    renderList([baseRequest]);

    const dialog = await openDialog(user, 'req-one');
    const list = await within(dialog).findByTestId('target-athletes-list');

    expect(within(dialog).getByTestId('completion-rate')).toHaveTextContent('1/2 - 50%');
    expect(within(list).getByRole('row', { name: /Ada Able/ })).toHaveTextContent('Nov 3, 2026');
    expect(within(list).getByRole('row', { name: /Ben Best/ })).toHaveTextContent('No response yet');
    expect(dialog).toHaveTextContent('Athletes this request reaches now:');
    expect(dialog).not.toHaveTextContent("Based on today's roster");
  });

  it('opens from the keyboard through the template name button', async () => {
    const user = userEvent.setup();
    renderList([{ ...baseRequest, templateName: 'Morning check' }]);

    screen.getByRole('button', { name: 'Morning check' }).focus();
    await user.keyboard('{Enter}');

    expect(await screen.findByTestId('request-detail-modal')).toBeInTheDocument();
  });

  it('does not open from the action buttons', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('confirm', vi.fn(() => false));
    renderList([baseRequest]);

    await user.click(screen.getByTestId('button-cancel-request-req-one'));
    await user.click(screen.getByTestId('button-delete-request-req-one'));
    await user.click(screen.getByTestId('button-resend-req-one'));

    expect(screen.queryByTestId('request-detail-modal')).not.toBeInTheDocument();
  });

  it('does not open from the QR code button', async () => {
    const user = userEvent.setup();
    renderList([{ ...baseRequest, distributionMethod: 'qr_code' }]);

    await user.click(screen.getByTestId('button-view-qr-req-one'));

    expect(screen.queryByTestId('request-detail-modal')).not.toBeInTheDocument();
  });

  it('refreshes the list behind the dialog when it opens', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderList([baseRequest]);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await openDialog(user, 'req-one');

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/api/wellness/requests', 'org-1'] });
  });

  it('says "No athletes" in the dialog of a request that reaches nobody', async () => {
    const user = userEvent.setup();
    respond({ completed: 0, total: 0, percentage: 0, athletes: [] });
    renderList([baseRequest]);

    expect(await within(await openDialog(user, 'req-one')).findByText('No athletes')).toBeInTheDocument();
  });

  it('keeps the figures and athletes already loaded when a refetch fails', async () => {
    const user = userEvent.setup();
    respond({
      completed: 1,
      total: 1,
      percentage: 100,
      athletes: [athlete('a-1', 'Ada Able', '2026-11-03')],
      standing: true,
      windows: { last7: window(5, 7, 71), last28: window(12, 28, 43) },
    });
    const { queryClient } = renderList([{ ...baseRequest, id: 'req-standing', isStanding: true }]);
    await screen.findByText('1 of 1 athlete has answered');

    respond({}, false);
    await openDialog(user, 'req-standing');
    await waitFor(() => expect(queryClient.getQueryState(['/api/wellness/requests/completion', 'req-standing'])?.status).toBe('error'));

    expect(screen.getByTestId('completion-text-req-standing')).toHaveTextContent('Last 7 days: 71%');
    expect(screen.getByTestId('target-athletes-list')).toHaveTextContent('Ada Able');
    expect(screen.queryByText('Could not load')).not.toBeInTheDocument();
  });

  it.each([
    [{ status: 'cancelled' as const, distributionMethod: 'qr_code' as const }],
    [{ status: 'completed' as const }],
    [{ expiresAt: new Date('2026-11-02T00:00:00Z') }],
  ])('says a closed request is closed for %o', async (overrides) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    try {
      const user = userEvent.setup();
      renderList([{ ...baseRequest, ...overrides }]);

      const dialog = await openDialog(user, 'req-one');
      expect(dialog).toHaveTextContent('Closed. Athletes this request reached, based on current members:');
      expect(dialog).not.toHaveTextContent('can answer');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [{ status: 'scheduled' as const }, 'Not sent yet. Will go to:'],
    [{ distributionMethod: 'qr_code' as const }, 'Shared by link. These athletes can answer:'],
    [{ distributionMethod: 'team_link' as const }, 'Shared by link. These athletes can answer:'],
    [{ targetTeamIds: ['t-1'] }, "Based on today's roster. Athletes who joined or left since may differ."],
  ])('explains who is listed for %o', async (overrides, text) => {
    const user = userEvent.setup();
    renderList([{ ...baseRequest, ...overrides }]);

    expect(await openDialog(user, 'req-one')).toHaveTextContent(text);
  });

  it('shows each athlete of an Anytime request with the last entry and days answered', async () => {
    const user = userEvent.setup();
    const perAthlete = (a: number, b: number) => [{ userId: 'a-1', entryDays: a }, { userId: 'a-2', entryDays: b }];
    respond({
      completed: 1,
      total: 2,
      percentage: 50,
      // a-1 answered today: not in the windows, which end yesterday
      athletes: [athlete('a-1', 'Ada Able', '2026-11-10'), athlete('a-2', 'Ben Best')],
      standing: true,
      windows: {
        last7: { possibleDays: 7, entryDays: 0, totalPossibleDays: 14, percentage: 0, perAthlete: perAthlete(0, 0) },
        last28: { possibleDays: 9, entryDays: 3, totalPossibleDays: 18, percentage: 17, perAthlete: perAthlete(3, 0) },
      },
    });
    renderList([{ ...baseRequest, id: 'req-standing', isStanding: true }]);

    const dialog = await openDialog(user, 'req-standing');
    const list = await within(dialog).findByTestId('target-athletes-list');

    const ada = within(list).getByRole('row', { name: /Ada Able/ });
    expect(ada).toHaveTextContent('Nov 10, 2026');
    expect(ada).toHaveTextContent('0 of 7 days · 3 of 9 days');
    expect(within(list).getByRole('row', { name: /Ben Best/ })).toHaveTextContent('No entries yet');
    expect(within(dialog).getByTestId('completion-rate')).toHaveTextContent('1 of 2 athletes have answered');
    expect(dialog).toHaveTextContent('Days counted through yesterday');
  });

  it('says it could not load the athletes when the request fails', async () => {
    const user = userEvent.setup();
    respond({}, false);
    renderList([baseRequest]);

    const dialog = await openDialog(user, 'req-one');

    expect(await within(dialog).findByText('Could not load')).toBeInTheDocument();
  });
});
