/**
 * Login CSRF: a Google or Apple callback is accepted only in the browser that started the sign-in. Otherwise an attacker
 * could send a victim to a callback URL holding the attacker's own code and sign the victim in to the attacker's account.
 * Runs the real passport strategies; only the calls to the provider are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import session from 'express-session';
import request from 'supertest';
import passport from 'passport';

const mocks = vi.hoisted(() => ({ handleAuth: vi.fn() }));

vi.mock('../../services/oauth-service', () => ({
  OAuthService: vi.fn().mockImplementation(function () { return {
    handleGoogleAuth: mocks.handleAuth,
    handleAppleAuth: mocks.handleAuth,
    getUserById: vi.fn().mockResolvedValue({
      id: 'user-1', username: 'u1', firstName: 'U', lastName: 'One', emails: ['u1@example.com'], isSiteAdmin: false, isActive: true,
    }),
  }; }),
}));
vi.mock('../../services/auth-service', () => ({
  AuthService: vi.fn().mockImplementation(function () { return {
    allOrganizationsDeactivated: vi.fn().mockResolvedValue(false),
    determineUserRoleAndContext: vi.fn().mockResolvedValue({ role: 'athlete', primaryOrganizationId: 'org-1' }),
  }; }),
}));
vi.mock('../../storage', () => ({ storage: { createAuditLog: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../../utils/rate-limit-utils', () => ({ shouldSkipRateLimiting: () => true }));

import { configurePassport } from '../../auth/passport-config';
import { registerOAuthRoutes } from '../oauth-routes';

type Provider = 'google' | 'apple';
let app: express.Express;
let exchangeCode: ReturnType<typeof vi.fn>;

function setup(appUrl = 'https://app.example.com') {
  const env = {
    APP_URL: appUrl, SESSION_SECRET: 'test-secret-for-oauth-login-csrf-tests-only',
    GOOGLE_OAUTH_CLIENT_ID: 'gid', GOOGLE_OAUTH_CLIENT_SECRET: 'gsecret',
    APPLE_OAUTH_CLIENT_ID: 'aid', APPLE_OAUTH_TEAM_ID: 'team', APPLE_OAUTH_KEY_ID: 'key', APPLE_OAUTH_PRIVATE_KEY_PATH: '/nonexistent.p8',
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  configurePassport();
  exchangeCode = vi.fn((_code: string, _params: unknown, cb: any) => cb(null, 'access', 'refresh', {}));
  for (const name of ['google', 'apple']) {
    const strategy = (passport as any)._strategy(name);
    strategy._oauth2.getOAuthAccessToken = exchangeCode;
    strategy.userProfile = (_token: string, done: any) => done(null, { id: 'provider-id' });
  }
  app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret-for-oauth-login-csrf-tests-only', resave: false, saveUninitialized: false }));
  registerOAuthRoutes(app);
}

async function start(provider: Provider, query: Record<string, string> = {}) {
  const res = await request(app).get(`/api/auth/${provider}`).query(query);
  const setCookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.includes('oauth_state')) ?? '';
  return { state: new URL(res.headers.location).searchParams.get('state') ?? '', setCookie, cookie: setCookie.split(';')[0] };
}

function callback(provider: Provider, params: Record<string, string>, cookie?: string) {
  const req = provider === 'google'
    ? request(app).get('/api/auth/google/callback').query(params)
    : request(app).post('/api/auth/apple/callback').type('form').send(params);
  return cookie ? req.set('Cookie', cookie) : req;
}

function expectRefused(res: request.Response) {
  expect(res.status).toBe(302);
  expect(res.headers.location).toBe('/login?error=oauth_failed');
  expect(String(res.headers['set-cookie'])).not.toContain('connect.sid');
  expect(exchangeCode).not.toHaveBeenCalled();
  expect(mocks.handleAuth).not.toHaveBeenCalled(); // no login, no new account, no account-linking email
}

beforeEach(() => {
  mocks.handleAuth.mockReset().mockResolvedValue({ success: true, userId: 'user-1' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  setup();
});
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(console.warn).mockRestore();
  vi.mocked(console.error).mockRestore(); // not restoreAllMocks, which would also reset the service mocks
});

describe.each<Provider>(['google', 'apple'])('%s sign-in', (provider) => {
  const other: Provider = provider === 'google' ? 'apple' : 'google';

  it('signs in when the callback returns to the browser that started it, and uses the state up', async () => {
    const { state, cookie } = await start(provider);
    const res = await callback(provider, { code: 'c', state }, cookie);
    expect(res.headers.location).toBe('/my-dashboard');
    expect(String(res.headers['set-cookie'])).toContain('connect.sid=');
    expect(String(res.headers['set-cookie'])).toMatch(/oauth_state_\w+=;/);
  });

  it('refuses a callback in a browser that never started a sign-in', async () => {
    const attacker = await start(provider);
    expectRefused(await callback(provider, { code: 'attacker-code' }));
    expectRefused(await callback(provider, { code: 'attacker-code', state: attacker.state }));
  });

  it("refuses the attacker's state in a browser with its own sign-in under way", async () => {
    const attacker = await start(provider);
    const victim = await start(provider);
    expect(victim.state).not.toBe(attacker.state);
    expectRefused(await callback(provider, { code: 'attacker-code', state: attacker.state }, victim.cookie));
    expectRefused(await callback(provider, { code: 'attacker-code' }, victim.cookie));
  });

  it('returns to the session page the sign-in started from, only in the browser that started it', async () => {
    const page = '/my-sessions/3f2b8c1e-5d4a-4e6f-8a9b-0c1d2e3f4a5b';
    const { state, cookie } = await start(provider, { redirect: page });
    const victim = await start(provider, { redirect: page });
    expectRefused(await callback(provider, { code: 'attacker-code', state }, victim.cookie));

    const res = await callback(provider, { code: 'c', state }, cookie);
    expect(res.headers.location).toBe(page);
    expect(String(res.headers['set-cookie'])).toContain('connect.sid=');
  });

  it('refuses a forged callback before it can start account linking', async () => {
    mocks.handleAuth.mockResolvedValue({ success: false, requiresLinking: true });
    expectRefused(await callback(provider, { code: 'attacker-code', state: 'guess' }));

    const { state, cookie } = await start(provider);
    expect((await callback(provider, { code: 'c', state }, cookie)).headers.location).toBe('/login?message=linking_email_sent');
  });

  it('refuses a cookie this server did not sign, or signed for the other provider', async () => {
    const { state, cookie } = await start(provider);
    const [name, value] = cookie.split('=');
    const [nonce, expires, signature] = value.split('.');
    expectRefused(await callback(provider, { code: 'c', state }, `${name}=${nonce}.${Number(expires) + 1}.${signature}`));
    expectRefused(await callback(provider, { code: 'c', state }, `${name}=${nonce}`));

    const foreign = await start(other);
    expectRefused(await callback(provider, { code: 'c', state: foreign.state }, `${name}=${foreign.cookie.split('=')[1]}`));
  });

  it('refuses a sign-in that took longer than 10 minutes', async () => {
    const { state, cookie } = await start(provider);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60 * 1000 + 1000 });
    expectRefused(await callback(provider, { code: 'c', state }, cookie));
  });

  it('sets a host-only, HttpOnly, short-lived cookie the callback can receive', async () => {
    const { setCookie, cookie } = await start(provider);
    expect(cookie).toMatch(/^__Host-/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('Path=/;');
    expect(setCookie).toContain('Max-Age=600');
    expect(setCookie).not.toContain('Domain');
    // Apple answers with a cross-site POST, which carries no Lax or Strict cookie
    expect(setCookie).toContain(provider === 'apple' ? 'SameSite=None' : 'SameSite=Lax');
  });
});

it('Google sign-in works over plain http in local development', async () => {
  setup('http://localhost:5000');
  const { state, setCookie, cookie } = await start('google');
  expect(setCookie).not.toContain('Secure');
  expect((await callback('google', { code: 'c', state }, cookie)).headers.location).toBe('/my-dashboard');
});
