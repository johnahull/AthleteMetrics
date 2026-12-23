import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { OAuthButtons } from '../oauth-buttons';

async function goTo(provider: 'Google' | 'Apple', search: string) {
  const loc = { search, pathname: '/login', origin: 'http://localhost', href: '' };
  vi.stubGlobal('location', loc);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ googleEnabled: true, appleEnabled: true }) }));
  render(<OAuthButtons />);
  fireEvent.click(await screen.findByRole('button', { name: `Continue with ${provider}` }));
  return loc.href;
}

describe('OAuthButtons', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([['Google', 'google'], ['Apple', 'apple']] as const)('%s takes the page to return to along', async (label, provider) => {
    expect(await goTo(label, '?redirect=%2Fmy-sessions%2Fs1')).toBe(`/api/auth/${provider}?redirect=%2Fmy-sessions%2Fs1`);
  });

  it.each(['', '?redirect=//evil.com', '?redirect=https%3A%2F%2Fevil.com'])('nothing to return to: %s', async (search) => {
    expect(await goTo('Google', search)).toBe('/api/auth/google');
  });
});
