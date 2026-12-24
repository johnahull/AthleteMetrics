/** The parent must see which organization the child joins (or asks to join) before approving. */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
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
    expect(screen.getByText('Approving adds your child to Big Time Athletes.')).toBeInTheDocument();
    expect(screen.getByText('Approving sends a request for your child to join City Club.')).toBeInTheDocument();
  });

  it.each([['an empty list', { joinRequests: [] }], ['no list', {}]])('says nothing with %s', async (_label, extra) => {
    await renderWith(extra);
    expect(screen.queryByText(/^Approving/)).not.toBeInTheDocument();
  });
});
