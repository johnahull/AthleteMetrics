/** Organizations with Sessions on, people, and requests as them, for the integration tests of sessions (AM-FEAT-038) */
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import type { Express } from 'express';
import request from 'supertest';
import { db } from '../../packages/api/db';
import { emailVerificationTokens, organizations, sessionLocations, sessionSettings, userOrganizations, users } from '@shared/schema';
import { purgeTestRows } from './purge-test-rows';

const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');

export function sessionFixtures(prefix: string, app: () => Express) {
  const orgIds: string[] = [];
  const userIds: string[] = [];
  const cookies: Record<string, string> = {};
  const hash = bcrypt.hash(PASSWORD, 4);

  return {
    orgIds, userIds,
    async mkOrg(label: string): Promise<string> {
      const [row] = await db.insert(organizations).values({ name: `${prefix}${label}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
      orgIds.push(row.id);
      await db.insert(sessionSettings).values({ organizationId: row.id, sessionsEnabled: true, timeZone: 'America/Chicago' });
      return row.id;
    },
    /** With a verified address, and a role per organization */
    async mkUser(tag: string, roles: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
      const id = uid();
      const email = `${prefix}${tag}_${id}@example.com`;
      const [row] = await db.insert(users).values({
        birthDate: '1990-01-01', username: `${prefix}${tag}_${id}`, firstName: tag, lastName: 'Test', fullName: `${tag} Test`, emails: [email], password: await hash,
        isEmailVerified: true, isSiteAdmin: false, ...extra,
      } as any).returning();
      userIds.push(row.id);
      await db.insert(emailVerificationTokens).values({ userId: row.id, email, token: crypto.randomUUID(), isUsed: true, expiresAt: new Date('2027-01-01') });
      for (const [organizationId, role] of Object.entries(roles)) await db.insert(userOrganizations).values({ userId: row.id, organizationId, role } as any);
      return row;
    },
    mkLocation: async (organizationId: string, publicArea = 'Austin'): Promise<string> =>
      (await db.insert(sessionLocations).values({ organizationId, publicArea, address: '1 Track Rd' }).returning())[0].id,
    async send(who: any, method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) {
      // A login lasts less than the days some tests skip
      const key = `${who.id} ${new Date().toISOString().slice(0, 10)}`;
      if (!cookies[key]) {
        const res = await request(app()).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
        if (res.status !== 200) throw new Error(`login failed (${res.status})`);
        cookies[key] = res.headers['set-cookie'][0] as string;
      }
      return request(app())[method](url).set('Cookie', cookies[key]).send(body);
    },
    purge: () => purgeTestRows({ usernameLike: [`${prefix}%`], userIds, orgIds }),
  };
}
