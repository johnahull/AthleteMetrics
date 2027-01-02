/**
 * Google and Apple sign-in return to the session the family came from (AM-FEAT-038, F2). The path travels in the OAuth
 * state and comes back from outside, so only the family's session pages are followed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import session from 'express-session';
import request from 'supertest';

const mocks = vi.hoisted(() => ({ result: undefined as any, error: null as any, options: undefined as any }));

vi.mock('passport', () => ({
  default: {
    authenticate: (_strategy: string, optsOrCallback: any) => {
      if (typeof optsOrCallback === 'function') return () => optsOrCallback(mocks.error, mocks.result, null);
      return (_req: any, res: any) => { mocks.options = optsOrCallback; res.status(204).end(); };
    },
  },
}));
vi.mock('../../auth/passport-config', () => ({ isOAuthEnabled: () => ({ googleEnabled: true, appleEnabled: true, anyEnabled: true }) }));
vi.mock('../../services/oauth-service', () => ({
  OAuthService: vi.fn().mockImplementation(function () { return { getUserById: vi.fn().mockResolvedValue({ id: 'u1', username: 'u1', firstName: 'U', lastName: 'One', emails: ['u1@example.com'], isActive: true }) }; }),
}));
vi.mock('../../services/auth-service', () => ({
  AuthService: vi.fn().mockImplementation(function () { return { allOrganizationsDeactivated: vi.fn().mockResolvedValue(false), determineUserRoleAndContext: vi.fn().mockResolvedValue({ role: 'parent' }) }; }),
}));
vi.mock('../../storage', () => ({ storage: { createAuditLog: vi.fn().mockResolvedValue(undefined) } }));

// The state check itself is covered by oauth-login-csrf.test.ts; the path follows its 64 random characters
vi.mock('../../auth/oauth-state', () => ({
  issueOAuthState: () => 'a'.repeat(64),
  requireOAuthState: () => (_req: any, _res: any, next: any) => next(),
}));

import { registerOAuthRoutes } from '../oauth-routes';

const PATH = '/my-sessions/3f2b8c1e-5d4a-4b6c-8e7f-0a1b2c3d4e5f';
const UNSAFE = [
  '//evil.com', 'https://evil.com', '/\\evil.com', '/my-sessions/..//evil.com', '/my-sessions//evil.com', `${PATH}?next=//evil.com`, `${PATH}\n`, `${PATH}/..`,
  `https://evil.com${PATH}`, '/admin', '/my-sessions/not-an-id', 'javascript:alert(1)', '',
];

const STATE = 'a'.repeat(64);
const withState = (path?: any) => (Array.isArray(path) ? path.map((p) => STATE + p) : STATE + (path ?? ''));

const makeApp = () => {
  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(session({ secret: 'test-secret-for-oauth-return-tests-only', resave: false, saveUninitialized: false }));
  registerOAuthRoutes(app);
  return app;
};

const providers = [
  ['google', (state?: any) => request(makeApp()).get('/api/auth/google/callback').query({ state: withState(state) })],
  ['apple', (state?: any) => request(makeApp()).post('/api/auth/apple/callback').type('form').send({ state: withState(state) })],
] as const;

beforeEach(() => {
  mocks.error = null;
  mocks.result = { success: true, userId: 'u1' };
  mocks.options = undefined;
});

describe.each(providers)('%s', (provider, callback) => {
  const start = (redirect?: string) => request(makeApp()).get(`/api/auth/${provider}`).query(redirect === undefined ? {} : { redirect });

  it('sends the session page along, and nothing else', async () => {
    await start(PATH);
    expect(mocks.options).toMatchObject({ state: STATE + PATH, scope: expect.any(Array) });
    for (const path of [undefined, ...UNSAFE]) {
      await start(path);
      expect(mocks.options.state, String(path)).toBe(STATE);
    }
  });

  it('returns to the session, the schedule or My sessions', async () => {
    for (const path of [PATH, '/my-sessions/schedule', '/my-sessions']) expect((await callback(path)).headers.location).toBe(path);
  });

  it('anything else goes to the usual page', async () => {
    for (const path of [undefined, ...UNSAFE, [PATH, '//evil.com']]) expect((await callback(path)).headers.location, String(path)).toBe('/parent-dashboard');
  });

  it('a failed sign-in keeps the way back, so another way of signing in still returns there', async () => {
    mocks.result = false;
    expect((await callback(PATH)).headers.location).toBe(`/login?error=oauth_failed&redirect=${encodeURIComponent(PATH)}`);
    expect((await callback('//evil.com')).headers.location).toBe('/login?error=oauth_failed');
    mocks.error = new Error('LINKING_REQUIRED');
    expect((await callback(PATH)).headers.location).toBe(`/login?message=linking_email_sent&redirect=${encodeURIComponent(PATH)}`);
  });
});
