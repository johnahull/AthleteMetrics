/**
 * The Google and Apple callbacks must not log in a deactivated account: redirect to
 * /login?error=account_deactivated without creating a session.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import session from 'express-session';
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  getUserById: vi.fn(),
  oauthResult: { success: true, userId: 'user-1' } as any,
}));

vi.mock('passport', () => ({
  default: {
    authenticate: (_strategy: string, optsOrCallback: any) =>
      typeof optsOrCallback === 'function'
        ? () => optsOrCallback(null, mocks.oauthResult, null)
        : (_req: any, res: any) => res.status(500).end(),
  },
}));
vi.mock('../../auth/passport-config', () => ({
  isOAuthEnabled: () => ({ googleEnabled: true, appleEnabled: true, anyEnabled: true }),
}));
// The state check has its own tests in oauth-login-csrf.test.ts
vi.mock('../../auth/oauth-state', () => ({
  issueOAuthState: () => 'state',
  requireOAuthState: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../../services/oauth-service', () => ({
  OAuthService: vi.fn().mockImplementation(function () { return { getUserById: mocks.getUserById }; }),
}));
vi.mock('../../services/auth-service', () => ({
  AuthService: vi.fn().mockImplementation(function () { return {
    determineUserRoleAndContext: vi.fn().mockResolvedValue({ role: 'athlete', primaryOrganizationId: 'org-1' }),
  }; }),
}));
vi.mock('../../storage', () => ({ storage: { createAuditLog: vi.fn().mockResolvedValue(undefined) } }));

import { registerOAuthRoutes } from '../oauth-routes';

const user = (isActive: boolean) => ({
  id: 'user-1', username: 'u1', firstName: 'U', lastName: 'One', emails: ['u1@example.com'], isSiteAdmin: false, isActive,
});

let store: session.MemoryStore;

function makeApp() {
  const app = express();
  store = new session.MemoryStore();
  app.use(session({ secret: 'test-secret-for-oauth-callback-tests-only', resave: false, saveUninitialized: false, store }));
  registerOAuthRoutes(app);
  return app;
}

const callbacks = [
  ['Google', (app: express.Express) => request(app).get('/api/auth/google/callback')],
  ['Apple', (app: express.Express) => request(app).post('/api/auth/apple/callback')],
] as const;

describe('OAuth callbacks and deactivated accounts', () => {
  beforeEach(() => {
    mocks.getUserById.mockReset();
  });

  for (const [name, call] of callbacks) {
    it(`${name}: a deactivated user is redirected to account_deactivated with no session`, async () => {
      mocks.getUserById.mockResolvedValue(user(false));
      const res = await call(makeApp());
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('/login?error=account_deactivated');
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it(`${name}: an active user is logged in, with authenticatedAt in the stored session`, async () => {
      mocks.getUserById.mockResolvedValue(user(true));
      const before = Date.now();
      const res = await call(makeApp());
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('/my-dashboard');
      expect(String(res.headers['set-cookie'])).toContain('connect.sid=');
      const stored = Object.values((store as any).sessions as Record<string, string>).map((s) => JSON.parse(s));
      expect(stored).toHaveLength(1);
      expect(stored[0].user.id).toBe('user-1');
      expect(stored[0].authenticatedAt).toBeGreaterThanOrEqual(before);
    });
  }
});
