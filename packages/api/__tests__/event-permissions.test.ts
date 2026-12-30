import { describe, it, expect, vi } from 'vitest';
import { canManageEvent, getEventRole } from '../permissions/event-helpers';

const store = (roles: string[]) => ({ getUserRoles: vi.fn().mockResolvedValue(roles) });
const event = { organizationId: 'org-1' };
const user = { id: 'u1' };

describe('canManageEvent', () => {
  it.each([
    ['org_admin', 'coach', true],
    ['org_admin', 'org_admin', true],
    ['coach', 'coach', true],
    ['coach', 'org_admin', false],
    ['athlete', 'coach', false],
    // storage answers ['site_admin'] for a site admin whose session does not say so: not accepted
    ['site_admin', 'coach', false],
  ] as const)('%s asking for %s: %s', async (role, minRole, allowed) => {
    const s = store([role]);
    expect(await canManageEvent(user, event, minRole, s)).toBe(allowed);
    expect(s.getUserRoles).toHaveBeenCalledWith('u1', 'org-1');
  });

  it('refuses a non-member', async () => {
    expect(await canManageEvent(user, event, 'coach', store([]))).toBe(false);
  });

  it('allows a session site admin without any lookup, even without an event', async () => {
    const s = store([]);
    expect(await canManageEvent({ id: 'a', isSiteAdmin: true }, null, 'org_admin', s)).toBe(true);
    expect(await getEventRole({ id: 'a', isSiteAdmin: true }, null, s)).toBe('site_admin');
    expect(s.getUserRoles).not.toHaveBeenCalled();
  });

  it.each([null, undefined, { organizationId: null }])('refuses everyone else for %o', async (missing) => {
    const s = store(['org_admin']);
    expect(await canManageEvent(user, missing, 'coach', s)).toBe(false);
    expect(s.getUserRoles).not.toHaveBeenCalled();
  });
});
