/** The second login route must refuse, like /api/auth/login, a user whose organizations are all deactivated */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, afterAll, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { eq } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn(), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';
import { storage } from '../../packages/api/storage';
import { db } from '../../packages/api/db';
import { organizations, users } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';

describe('POST /api/enhanced-auth/login', () => {
  const ts = Date.now();
  let userId: string;
  let orgId: string;

  afterAll(async () => {
    await purgeTestRows({ userIds: [userId], orgIds: [orgId] });
  });

  it('refuses a user whose organizations are all deactivated', async () => {
    const app = express();
    app.use(express.json());
    await registerRoutes(app);
    const org = await storage.createOrganization({ name: `Enhanced Deactivated ${ts}`, description: 'x' });
    orgId = org.id;
    const user = await storage.createUser({
      birthDate: '1990-01-01', username: `enhdeact${ts}`, password: 'TestPass123!',
      emails: [`enhdeact${ts}@test.com`], firstName: 'Enh', lastName: 'Deact',
    });
    userId = user.id;
    await db.update(users).set({ isEmailVerified: true }).where(eq(users.id, user.id));
    await storage.addUserToOrganization(user.id, org.id, 'athlete');
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, org.id));

    const res = await request(app).post('/api/enhanced-auth/login')
      .send({ username: user.username, password: 'TestPass123!' });

    expect(res.status).toBe(403);
  });
});
