/**
 * The legacy admin session (session.admin, no session.user) has no users row: requireAuth must let it through
 * without the per-request user lookup.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../db', () => ({
  db: { select: () => { throw new Error('the legacy admin session must not query users'); } },
}));
vi.mock('../storage', () => ({ storage: {} }));

import { requireAuth } from '../middleware';

describe('requireAuth and the legacy admin session', () => {
  it('passes session.admin without a users lookup and sets the legacy admin user', async () => {
    const req: any = { session: { admin: true }, cache: new Map() };
    const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await requireAuth(req, res, next);
    expect(next).toHaveBeenCalledWith();
    expect(res.status).not.toHaveBeenCalled();
    expect(req.user).toMatchObject({ id: 'admin', isSiteAdmin: true });
  });
});
