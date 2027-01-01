import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflineStatusIndicator } from '../offline-status-indicator';

function goOnline(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}

async function tooltipText() {
  await userEvent.hover(screen.getByTestId('offline-indicator'));
  return (await screen.findByRole('tooltip')).textContent;
}

describe('OfflineStatusIndicator', () => {
  afterEach(() => vi.restoreAllMocks());

  it('follows the connection', () => {
    render(<OfflineStatusIndicator />);
    const indicator = screen.getByTestId('offline-indicator');
    expect(indicator).toHaveTextContent('Online');
    goOnline(false);
    expect(indicator).toHaveTextContent('Offline');
    goOnline(true);
    expect(indicator).toHaveTextContent('Online');
  });

  it('starts as Offline without a connection, with its tooltip', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<OfflineStatusIndicator />);
    expect(screen.getByTestId('offline-indicator')).toHaveTextContent('Offline');
    expect(await tooltipText()).toContain('No internet connection');
  });

  it('has the connected tooltip when online', async () => {
    render(<OfflineStatusIndicator />);
    expect(await tooltipText()).toContain('Connected to server');
  });
});
