import { describe, it, expect, vi, beforeAll } from 'vitest';

const routes = vi.hoisted(() => [] as Array<[RegExp, object]>);
vi.mock('workbox-core', () => ({ clientsClaim: vi.fn() }));
vi.mock('workbox-precaching', () => ({ precacheAndRoute: vi.fn(), cleanupOutdatedCaches: vi.fn() }));
vi.mock('workbox-routing', () => ({ registerRoute: (pattern: RegExp, strategy: object) => routes.push([pattern, strategy]) }));

import { NetworkFirst, NetworkOnly } from 'workbox-strategies';

describe('service worker routes', () => {
  beforeAll(async () => { await import('../sw'); });
  // The first matching route wins
  const strategyFor = (path: string) => routes.find(([pattern]) => pattern.test(`https://app.example.com${path}`))?.[1];

  it('never caches a public schedule: a hidden session or a page turned off must be gone at once', () => {
    expect(strategyFor('/api/public/schedules/big-org')).toBeInstanceOf(NetworkOnly);
  });

  it('other API answers stay network first', () => {
    expect(strategyFor('/api/teams')).toBeInstanceOf(NetworkFirst);
  });
});
