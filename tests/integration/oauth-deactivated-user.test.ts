/**
 * OAuth must not re-activate an account an admin deactivated.
 *
 * An OAuth login set isActive: true on every sign-in, and confirming an account link did too. Only claiming a
 * pending invited account (password not set yet) activates it, the same rule as invitation acceptance.
 *
 * Run: npm run test:integration -- tests/integration/oauth-deactivated-user.test.ts
 */
import { describe, it, expect, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { users, accountLinkingTokens, INVITATION_PENDING_PASSWORD } from '@shared/schema';
import { hashToken } from '../../packages/api/lib/token-hash';
import { OAuthService } from '../../packages/api/services/oauth-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

const sent = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('../../packages/api/services/email-service', () => ({
  EmailService: vi.fn().mockImplementation(function () { return { sendAccountLinkingEmail: sent }; }),
}));

const PREFIX = 'oadeact_';
const uid = () => crypto.randomBytes(4).toString('hex');
const userIds: string[] = [];

const mkUser = async (extra: Record<string, unknown>) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    username: `${PREFIX}${id}`, firstName: 'OAuth', lastName: 'Deact', fullName: 'OAuth Deact',
    emails: [`${PREFIX}${id}@example.com`], ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const isActive = async (id: string) => (await db.select({ a: users.isActive }).from(users).where(eq(users.id, id)))[0].a;
const linkToken = async (userId: string, email: string) => {
  const token = `tok_${uid()}${uid()}`;
  await db.insert(accountLinkingTokens).values({
    userId, token: hashToken(token), provider: 'google', providerId: `g_${uid()}`, providerEmail: email,
    expiresAt: new Date(Date.now() + 3600_000),
  } as any);
  return token;
};

afterAll(async () => {
  await purgeTestRows({ userIds });
});

describe('OAuth and deactivated accounts', () => {
  it('a Google sign-in of a deactivated user does not re-activate it', async () => {
    const googleId = `g_${uid()}`;
    const u = await mkUser({ googleId, oauthProvider: 'google', isActive: false });
    const result = await new OAuthService().handleGoogleAuth({
      id: googleId, emails: [{ value: u.emails![0], verified: true }], name: { givenName: 'OAuth', familyName: 'Deact' },
    });
    expect(result.success).toBe(true);
    expect(await isActive(u.id)).toBe(false);
  });

  it('confirming an account link does not re-activate a deactivated account that has a password', async () => {
    const u = await mkUser({ password: await bcrypt.hash('RealPassword1!', 4), isActive: false });
    const token = await linkToken(u.id, u.emails![0]);
    const result = await new OAuthService().confirmAccountLinking(token);
    expect(result.success).toBe(true);
    expect(await isActive(u.id)).toBe(false);
  });

  it('confirming an account link still activates a pending invited account (password not set yet)', async () => {
    const u = await mkUser({ password: INVITATION_PENDING_PASSWORD, isActive: false });
    const token = await linkToken(u.id, u.emails![0]);
    const result = await new OAuthService().confirmAccountLinking(token);
    expect(result.success).toBe(true);
    expect(await isActive(u.id)).toBe(true);
  });

  it.each([true, false])('a confirmed link keeps what the provider said about the address (verified: %s)', async (verified) => {
    const u = await mkUser({ password: await bcrypt.hash('RealPassword1!', 4) });
    const service = new OAuthService();
    const result = await service.handleGoogleAuth({ id: `g_${uid()}`, emails: [{ value: u.emails![0], verified }], name: {} });
    expect(result.requiresLinking).toBe(true);
    expect((await service.confirmAccountLinking(sent.mock.lastCall![3])).success).toBe(true);
    const [linked] = await db.select().from(users).where(eq(users.id, u.id));
    expect(linked).toMatchObject({ oauthEmail: u.emails![0], oauthEmailVerified: verified });
  });
});
