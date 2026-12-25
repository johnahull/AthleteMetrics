import { describe, it, expect, vi, beforeAll } from 'vitest';

const routes = vi.hoisted(() => [] as Array<{ pattern: RegExp; strategy: unknown }>);

vi.mock('workbox-core', () => ({ clientsClaim: vi.fn() }));
vi.mock('workbox-precaching', () => ({ precacheAndRoute: vi.fn(), cleanupOutdatedCaches: vi.fn() }));
vi.mock('workbox-routing', () => ({
  registerRoute: (pattern: RegExp, strategy: unknown) => routes.push({ pattern, strategy }),
}));

import { NetworkFirst, NetworkOnly } from 'workbox-strategies';

// Workbox uses the first registered route that matches
const strategyFor = (path: string) => routes.find((r) => r.pattern.test(`https://app.example.com${path}`))?.strategy;

describe('service worker: Google and Apple sign-in', () => {
  beforeAll(async () => {
    await import('../sw');
  });

  // The start redirect holds a one-time state and the callback URL holds the authorization code
  it.each(['/api/auth/google', '/api/auth/apple', '/api/auth/google/callback?code=c&state=s'])(
    'never serves %s from the cache',
    (path) => {
      expect(strategyFor(path)).toBeInstanceOf(NetworkOnly);
    }
  );

  it('keeps the generic API route for other endpoints', () => {
    expect(strategyFor('/api/auth/oauth-status')).toBeInstanceOf(NetworkFirst);
  });
});
