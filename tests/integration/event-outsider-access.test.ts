/**
 * What a person outside the event's organization may see and register for:
 * no drafts, and a private event only with its event code. Members are not limited here.
 */

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET =
  'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { inArray } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, MUTATION: 1000, STANDARD: 1000 } };
});

import { registerRoutes } from '../../packages/api/routes';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, events, auditLogs, eventInvitations, eventRegistrations } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestCoach123!';
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const PREFIX = 'evout';

let app: Express;
let orgA: any;
let orgB: any;
const cookies: Record<string, string> = {};
const userIds: Record<string, string> = {};
const eventIds: string[] = [];

async function mkUser(tag: string, org?: any, role?: string, extra: Record<string, unknown> = {}) {
  const username = `${PREFIX}_${tag}_${suffix}`;
  const [u] = await db.insert(users).values({
    birthDate: '1990-01-01', // the profile gate requires a birthdate
    username,
    emails: [`${username}@test.com`],
    password: await bcrypt.hash(PASSWORD, 4),
    firstName: tag,
    lastName: 'Out',
    fullName: `${tag} Out`,
    ...extra,
  } as any).returning();
  if (org) await db.insert(userOrganizations).values({ userId: u.id, organizationId: org.id, role } as any);
  const res = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
  expect(res.status).toBe(200);
  cookies[tag] = res.headers['set-cookie'][0];
  userIds[tag] = u.id;
}

async function mkEvent(values: Record<string, unknown> = {}) {
  const [e] = await db.insert(events).values({
    name: `${PREFIX} Event ${suffix} ${eventIds.length}`,
    organizationId: orgA.id,
    startDate: new Date('2030-06-10T00:00:00Z'),
    status: 'published',
    visibility: 'public',
    eventCode: Math.random().toString(36).slice(2, 10).toUpperCase().padEnd(8, 'X'),
    ...values,
  } as any).returning();
  eventIds.push(e.id);
  return e;
}

const get = (path: string, who?: string) => {
  const req = request(app).get(path);
  return who ? req.set('Cookie', cookies[who]) : req;
};
const register = (eventId: string, who: string, body: Record<string, unknown> = {}) =>
  request(app).post(`/api/events/${eventId}/register`).set('Cookie', cookies[who]).send(body);

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  [orgA] = await db.insert(organizations).values({ name: `${PREFIX} Org A ${suffix}`, isActive: true }).returning();
  [orgB] = await db.insert(organizations).values({ name: `${PREFIX} Org B ${suffix}`, isActive: true }).returning();
  await mkUser('coach', orgA, 'coach');
  await mkUser('member', orgA, 'athlete');
  await mkUser('outsider', orgB, 'athlete');
  await mkUser('siteadmin', undefined, undefined, { isSiteAdmin: true });
});

afterAll(async () => {
  if (eventIds.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.resourceId, eventIds));
    await db.delete(events).where(inArray(events.id, eventIds));
  }
  await purgeTestRows({ usernameLike: [`${PREFIX}_%_${suffix}`], orgNameLike: [`${PREFIX} Org %${suffix}`] });
});

describe('draft events', () => {
  it.each(['public', 'invite_only'])('GET /api/events/:id hides a %s draft from an outsider only', async (visibility) => {
    const draft = await mkEvent({ status: 'draft', visibility });
    expect((await get(`/api/events/${draft.id}`, 'outsider')).status).toBe(404);
    for (const who of ['coach', 'member', 'siteadmin']) {
      const res = await get(`/api/events/${draft.id}`, who);
      expect(res.status).toBe(200);
      expect(res.body.eventCode).toBe(draft.eventCode);
    }
  });

  it('keeps a draft without an organization visible to its creator', async () => {
    const draft = await mkEvent({ status: 'draft', organizationId: null, createdBy: userIds.outsider });
    expect((await get(`/api/events/${draft.id}`, 'outsider')).status).toBe(200);
    expect((await get(`/api/events/${draft.id}`, 'member')).status).toBe(404);
  });

  it('GET /api/events/join/:code hides a draft from anonymous visitors and outsiders only', async () => {
    const draft = await mkEvent({ status: 'draft' });
    expect((await get(`/api/events/join/${draft.eventCode}`)).status).toBe(404);
    expect((await get(`/api/events/join/${draft.eventCode}`, 'outsider')).status).toBe(404);
    for (const who of ['coach', 'member', 'siteadmin']) {
      expect((await get(`/api/events/join/${draft.eventCode}`, who)).status).toBe(200);
    }
  });

  it('refuses the registration of an outsider, also with the code; a member still registers', async () => {
    const draft = await mkEvent({ status: 'draft' });
    expect((await register(draft.id, 'outsider')).status).toBe(404);
    expect((await register(draft.id, 'outsider', { eventCode: draft.eventCode })).status).toBe(404);
    expect((await register(draft.id, 'member')).status).toBe(201);
  });
});

const invite = (eventId: string, who: string, values: Record<string, unknown> = {}) =>
  db.insert(eventInvitations).values({
    eventId,
    userId: userIds[who],
    token: `${PREFIX}_${eventId}_${Math.random()}`,
    expiresAt: new Date('2030-01-01T00:00:00Z'),
    ...values,
  } as any);
const enrol = (eventId: string, who: string, status = 'pending') =>
  db.insert(eventRegistrations).values({ eventId, userId: userIds[who], userFullNameSnapshot: `${who} Out`, status } as any);

describe('a draft an outsider was invited to or is registered for', () => {
  it.each(['public', 'invite_only'])('can be read on a %s draft, without the code', async (visibility) => {
    for (const setUp of [invite, enrol]) {
      const draft = await mkEvent({ status: 'draft', visibility });
      await setUp(draft.id, 'outsider');
      const res = await get(`/api/events/${draft.id}`, 'outsider');
      expect(res.status).toBe(200);
      expect(res.body.eventCode).toBeNull();
    }
  });

  it('stays hidden after an expired or declined invitation, or a cancelled registration', async () => {
    const draft = await mkEvent({ status: 'draft' });
    await invite(draft.id, 'outsider', { expiresAt: new Date('2020-01-01T00:00:00Z') });
    await invite(draft.id, 'outsider', { status: 'declined' });
    await enrol(draft.id, 'outsider', 'cancelled');
    expect((await get(`/api/events/${draft.id}`, 'outsider')).status).toBe(404);
  });

  it('is still refused on an org_private draft', async () => {
    const draft = await mkEvent({ status: 'draft', visibility: 'org_private' });
    await invite(draft.id, 'outsider');
    expect((await get(`/api/events/${draft.id}`, 'outsider')).status).toBe(403);
  });
});

describe('the lists of my invitations and registrations', () => {
  it.each([
    ['/api/my/event-invitations', invite],
    ['/api/events/my-registrations', enrol],
  ] as const)('%s leaves the code out for people outside the organization', async (path, setUp) => {
    const event = await mkEvent({ visibility: 'invite_only' });
    await setUp(event.id, 'outsider');
    await setUp(event.id, 'member');
    const codeFor = async (who: string) => {
      const res = await get(path, who);
      expect(res.status).toBe(200);
      return res.body.find((row: any) => row.event.id === event.id).event.eventCode;
    };
    expect(await codeFor('outsider')).toBeNull();
    expect(await codeFor('member')).toBe(event.eventCode);
  });
});

describe('the invitation discovery method', () => {
  it('cannot be claimed to get into an invitation-only event', async () => {
    const event = await mkEvent({ registrationMode: 'invitation_only' });
    for (const who of ['outsider', 'member']) {
      expect((await register(event.id, who, { discoveryMethod: 'invitation' })).status).toBe(400);
      expect((await register(event.id, who)).status).toBe(403);
    }
  });
});

describe('registering for a published event', () => {
  it('takes an outsider on a public event without a code', async () => {
    const event = await mkEvent();
    expect((await register(event.id, 'outsider')).status).toBe(201);
  });

  it.each(['org_private', 'invite_only'])('takes an outsider on an %s event only with its code', async (visibility) => {
    const event = await mkEvent({ visibility });
    expect((await register(event.id, 'outsider')).status).toBe(403);
    expect((await register(event.id, 'outsider', { discoveryMethod: 'event_code' })).status).toBe(403);
    expect((await register(event.id, 'outsider', { eventCode: 'WRONG123' })).status).toBe(403);
    expect((await register(event.id, 'outsider', { eventCode: [event.eventCode] })).status).toBe(403);

    // The join page: look the event up by code (no sign-in needed), then register with that code
    const found = await get(`/api/events/join/${event.eventCode}`);
    expect(found.status).toBe(200);
    expect((await register(event.id, 'outsider', { eventCode: found.body.eventCode })).status).toBe(201);
    expect((await register(event.id, 'member')).status).toBe(201);
  });

  it('refuses an outsider on a private event that has no code', async () => {
    const event = await mkEvent({ visibility: 'org_private', eventCode: null });
    expect((await register(event.id, 'outsider')).status).toBe(403);
    expect((await register(event.id, 'outsider', { eventCode: null })).status).toBe(403);
    expect((await register(event.id, 'outsider', { eventCode: '' })).status).toBe(403);
  });
});

describe('the code of a private event is not handed to outsiders', () => {
  it('GET /api/events/:id leaves the code of an invite_only event out', async () => {
    const event = await mkEvent({ visibility: 'invite_only' });
    const res = await get(`/api/events/${event.id}`, 'outsider');
    expect(res.status).toBe(200);
    expect(res.body.eventCode).toBeNull();
    expect((await get(`/api/events/${event.id}`, 'member')).body.eventCode).toBe(event.eventCode);
  });

});
