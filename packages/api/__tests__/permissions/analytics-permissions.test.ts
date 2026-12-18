/**
 * Unit tests for analytics-specific permission helpers
 *
 * Coach-only features (leaderboards, rankings, at-risk data) are decided by the caller's role in the
 * REQUESTED organization, never by the session role (the role in the caller's first organization).
 *
 * @see packages/api/permissions/analytics-helpers.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../storage', () => ({
  storage: {
    getUserOrganizations: vi.fn(),
  },
}));

import { storage } from '../../storage';
import {
  canAccessLeaderboard,
  canAccessMostImproved,
  canAccessAtRiskData,
} from '../../permissions/analytics-helpers';

// Coach in org-a (the "first" organization, so the session role says coach), athlete in org-b
const coachAathleteB = { id: 'mixed-1', isSiteAdmin: false, role: 'coach' };
// Athlete in org-a (session role athlete), coach in org-b
const athleteAcoachB = { id: 'mixed-2', isSiteAdmin: false, role: 'athlete' };

const memberships: Record<string, Array<{ organizationId: string; role: string }>> = {
  'mixed-1': [
    { organizationId: 'org-a', role: 'coach' },
    { organizationId: 'org-b', role: 'athlete' },
  ],
  'mixed-2': [
    { organizationId: 'org-a', role: 'athlete' },
    { organizationId: 'org-b', role: 'coach' },
  ],
  'admin-b': [{ organizationId: 'org-b', role: 'org_admin' }],
  'guest-b': [{ organizationId: 'org-b', role: 'guest' }],
};

const cases = [
  { name: 'canAccessLeaderboard', fn: canAccessLeaderboard, reason: 'coach or org admin required in this organization' },
  { name: 'canAccessMostImproved', fn: canAccessMostImproved, reason: 'coach or org admin required in this organization' },
  { name: 'canAccessAtRiskData', fn: canAccessAtRiskData, reason: 'coach or org admin required in this organization' },
];

describe('Analytics Permission Helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(storage.getUserOrganizations).mockImplementation(async (id: string) => (memberships[id] ?? []) as any);
  });

  describe.each(cases)('$name', ({ fn, reason }) => {
    it('allows a site admin in any organization', async () => {
      expect((await fn({ id: 'admin-1', isSiteAdmin: true, role: 'site_admin' } as any, 'org-z')).allowed).toBe(true);
    });

    it('allows a coach of the requested organization', async () => {
      expect((await fn(coachAathleteB as any, 'org-a')).allowed).toBe(true);
    });

    it('allows a coach of the requested organization whose session role is athlete', async () => {
      expect((await fn(athleteAcoachB as any, 'org-b')).allowed).toBe(true);
    });

    it('allows an org admin of the requested organization', async () => {
      expect((await fn({ id: 'admin-b', role: 'org_admin' } as any, 'org-b')).allowed).toBe(true);
    });

    it('denies an athlete of the requested organization whose session role is coach', async () => {
      const result = await fn(coachAathleteB as any, 'org-b');
      expect(result.allowed).toBe(false);
      expect(result.reason).toContain(reason);
    });

    it('denies a guest and a non-member', async () => {
      expect((await fn({ id: 'guest-b', role: 'guest' } as any, 'org-b')).allowed).toBe(false);
      expect((await fn(coachAathleteB as any, 'org-z')).allowed).toBe(false);
    });
  });
});
