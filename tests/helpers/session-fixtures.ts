/** Organizations with Sessions on, people, and requests as them, for the integration tests of sessions (AM-FEAT-038) */
import crypto from 'crypto';
import type { Express } from 'express';
import { db } from '../../packages/api/db';
import { emailVerificationTokens, sessionLocations, sessionSettings } from '@shared/schema';
import { testFixtures } from './fixtures';

export function sessionFixtures(prefix: string, app: () => Express) {
  const base = testFixtures(prefix, app);

  return {
    ...base,
    async mkOrg(label: string): Promise<string> {
      const id = await base.mkOrg(label);
      await db.insert(sessionSettings).values({ organizationId: id, sessionsEnabled: true, timeZone: 'America/Chicago' });
      return id;
    },
    /** With a verified address, and a role per organization */
    async mkUser(tag: string, roles: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
      const row = await base.mkUser(tag, roles, { firstName: tag, lastName: 'Test', fullName: `${tag} Test`, ...extra });
      await db.insert(emailVerificationTokens).values({ userId: row.id, email: row.emails![0], token: crypto.randomUUID(), isUsed: true, expiresAt: new Date('2027-01-01') });
      return row;
    },
    mkLocation: async (organizationId: string, publicArea = 'Austin'): Promise<string> =>
      (await db.insert(sessionLocations).values({ organizationId, publicArea, address: '1 Track Rd' }).returning())[0].id,
  };
}
