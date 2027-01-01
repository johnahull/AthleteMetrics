/** The parent must see which organization the child joins (or asks to join) before approving. */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { KEPT_AFTER_PRIVACY_DELETION } from '@shared/coppa-utils';
import ConsentConfirmation from '../consent-confirmation';

vi.mock('wouter', () => ({ useParams: () => ({ token: 'tok' }), useLocation: () => ['/consent/tok', vi.fn()] }));

async function renderWith(extra: object) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    status: 200,
    json: async () => ({ valid: true, athleteName: 'Kid Tester', expiresAt: '2027-01-01T00:00:00.000Z', ...extra }),
  })));
  render(<ConsentConfirmation />);
  await screen.findByText('Parental Consent Request');
}

describe('Consent page: organizations the child asked to join', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('states what approving does for each organization', async () => {
    await renderWith({
      joinRequests: [
        { organizationName: 'Big Time Athletes', autoApprove: true },
        { organizationName: 'City Club', autoApprove: false },
      ],
    });
    expect(screen.getByText('Granting permission adds your child to Big Time Athletes.')).toBeInTheDocument();
    expect(screen.getByText('Granting permission sends City Club a request for your child to join. The organization decides.')).toBeInTheDocument();
  });

  it.each([['an empty list', { joinRequests: [] }], ['no list', {}]])('says nothing with %s', async (_label, extra) => {
    await renderWith(extra);
    expect(screen.queryByText(/^Granting permission/)).not.toBeInTheDocument();
  });

  it('says next to the right to deletion what is kept', async () => {
    await renderWith({});
    expect(screen.getByText(/^Request deletion of/)).toHaveTextContent(KEPT_AFTER_PRIVACY_DELETION);
  });

  it('sends back what it displayed, and offers a reload when the request changed', async () => {
    const joinRequests = [{ organizationName: 'Big Time Athletes', autoApprove: true }];
    const changed = 'The request changed. Reload the page and review it again.';
    await renderWith({ joinRequests });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ message: changed }) } as Response);

    fireEvent.click(screen.getByRole('button', { name: /grant permission/i }));

    expect(await screen.findByText(changed)).toBeInTheDocument();
    expect(JSON.parse(fetchMock.mock.lastCall![1]!.body as string)).toMatchObject({ granted: true, joinRequests });

    // the reload fetches the current request again
    fetchMock.mockResolvedValueOnce({
      status: 200,
      json: async () => ({ athleteName: 'Kid Tester', expiresAt: '2027-01-01T00:00:00.000Z', joinRequests: [{ organizationName: 'New Name', autoApprove: true }] }),
    } as Response);
    fireEvent.click(screen.getByRole('button', { name: /reload/i }));
    expect(await screen.findByText('Granting permission adds your child to New Name.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(changed)).not.toBeInTheDocument());
  });
});
