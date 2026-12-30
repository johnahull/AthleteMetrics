/**
 * DELETE /api/invitations/:id follows the same rule as resend and cancel: a coach may act on athlete invitations only.
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { storage } from '../../packages/api/storage';
import type { Organization, User } from '@shared/schema';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {
    sendInvitation: vi.fn().mockResolvedValue(true),
    sendParentInvitation: vi.fn().mockResolvedValue(true),
    sendEmailVerification: vi.fn().mockResolvedValue(true),
  },
  EmailService: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestPass123!';

describe('DELETE /api/invitations/:id', () => {
  let app: express.Express;
  let org: Organization;
  let admin: User;
  let coach: User;
  let adminAgent: ReturnType<typeof request.agent>;
  let coachAgent: ReturnType<typeof request.agent>;
  const ts = Date.now();

  async function member(role: 'org_admin' | 'coach') {
    const user = await storage.createUser({
      birthDate: '1990-01-01',
      username: `invdel${role.replace('_', '')}${ts}`,
      password: PASSWORD,
      emails: [`invdel${role.replace('_', '')}${ts}@test.com`],
      firstName: 'Inv',
      lastName: role,
    });
    await storage.addUserToOrganization(user.id, org.id, role);
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: user.username, password: PASSWORD }).expect(200);
    return { user, agent };
  }

  const invite = async (role: 'athlete' | 'org_admin') => {
    const res = await adminAgent.post('/api/invitations').send({
      firstName: 'New', lastName: 'Invitee',
      email: `invdel-${role}-${Math.random().toString(36).slice(2)}@test.com`,
      role,
      organizationId: org.id,
    }).expect(201);
    return res.body.id as string;
  };

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set.');
    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    await registerRoutes(app);
    org = await storage.createOrganization({ name: `Invite Delete Org ${ts}`, description: 'x' });
    ({ user: admin, agent: adminAgent } = await member('org_admin'));
    ({ user: coach, agent: coachAgent } = await member('coach'));
  });

  afterAll(async () => {
    await purgeTestRows({ userIds: [admin?.id, coach?.id], orgIds: [org?.id] });
  });

  it('refuses a coach deleting an org admin invitation', async () => {
    const id = await invite('org_admin');

    const res = await coachAgent.delete(`/api/invitations/${id}`);

    expect(res.status).toBe(403);
    expect(await storage.getInvitationById(id)).toBeTruthy();
  });

  it('lets a coach delete an athlete invitation', async () => {
    const id = await invite('athlete');

    await coachAgent.delete(`/api/invitations/${id}`).expect(200);
    expect(await storage.getInvitationById(id)).toBeFalsy();
  });

  it('lets an org admin delete an org admin invitation', async () => {
    const id = await invite('org_admin');

    await adminAgent.delete(`/api/invitations/${id}`).expect(200);
    expect(await storage.getInvitationById(id)).toBeFalsy();
  });

  it('uses the role in the invitation\'s organization, not in another one', async () => {
    const id = await invite('athlete');
    const other = await storage.createOrganization({ name: `Invite Delete Other ${ts}`, description: 'x' });
    const outsider = await storage.createUser({
      birthDate: '1990-01-01', username: `invdelout${ts}`, password: PASSWORD,
      emails: [`invdelout${ts}@test.com`], firstName: 'Inv', lastName: 'Outsider',
    });
    await storage.addUserToOrganization(outsider.id, other.id, 'org_admin');
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: outsider.username, password: PASSWORD }).expect(200);

    const res = await agent.delete(`/api/invitations/${id}`);

    await purgeTestRows({ userIds: [outsider.id], orgIds: [other.id] });
    expect(res.status).toBe(403);
    expect(await storage.getInvitationById(id)).toBeTruthy();
  });

  it('does not send an error stack to the client', async () => {
    const id = await invite('athlete');
    const spy = vi.spyOn(storage, 'deleteInvitation').mockRejectedValueOnce(new Error('boom'));

    const res = await adminAgent.delete(`/api/invitations/${id}`);
    spy.mockRestore();

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to delete invitation' });
  });
});
