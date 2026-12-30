/** Organizations, people and requests as them, for the integration tests. Feature helpers (session-fixtures) build on it. */
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import type { Express } from 'express';
import request from 'supertest';
import { db } from '../../packages/api/db';
import { organizations, userOrganizations, users } from '@shared/schema';
import { purgeTestRows } from './purge-test-rows';

const PASSWORD = 'CoachPassword1!';
export const uid = () => crypto.randomBytes(4).toString('hex');

/** `prefix` starts every username and organization name, and purge() removes by it */
export function testFixtures(prefix: string, app: () => Express) {
  const orgIds: string[] = [];
  const userIds: string[] = [];
  const cookies: Record<string, string> = {};
  const hash = bcrypt.hash(PASSWORD, 4);
  const join = (userId: string, organizationId: string, role: string) =>
    db.insert(userOrganizations).values({ userId, organizationId, role } as any);

  return {
    orgIds, userIds, join,
    async mkOrg(label: string): Promise<string> {
      const [row] = await db.insert(organizations).values({ name: `${prefix}${label}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
      orgIds.push(row.id);
      return row.id;
    },
    /** With a role per organization */
    async mkUser(tag: string, roles: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
      const id = uid();
      const [row] = await db.insert(users).values({
        birthDate: '1990-01-01', username: `${prefix}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
        emails: [`${prefix}${tag}_${id}@example.com`], password: await hash, isEmailVerified: true, isSiteAdmin: false, ...extra,
      } as any).returning();
      userIds.push(row.id);
      for (const [organizationId, role] of Object.entries(roles)) await join(row.id, organizationId, role);
      return row;
    },
    async send(who: any, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) {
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
