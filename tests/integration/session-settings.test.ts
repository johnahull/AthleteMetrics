/**
 * Integration tests: organization session settings and the Sessions API gate (AM-FEAT-038, PR 3).
 *
 * Only an org admin of the organization in the URL (getOrgRole, never the session role) or a site admin reads or
 * writes the settings; everyone else gets 404. The gate answers 404 unless the row's own organization is active and
 * has Sessions on.
 *
 * Run: npm run test:run -- tests/integration/session-settings.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { requireSessionsEnabled } from '../../packages/api/middleware/require-sessions-enabled';
import { auditLogs, organizations, sessionSettings, userOrganizations, users } from '@shared/schema';
import { DEFAULT_SESSION_SETTINGS } from '@shared/session-settings';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'sset_';
const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgB: string;
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '1990-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const url = (org: string) => `/api/organizations/${org}/session-settings`;
const get = async (who: any, org: string) => request(app).get(url(org)).set('Cookie', await as(who));
const put = async (who: any, org: string, over: Record<string, unknown> = {}) =>
  request(app).put(url(org)).set('Cookie', await as(who)).send({ ...DEFAULT_SESSION_SETTINGS, ...over });
const publish = async (who: any, org: string, body: Record<string, unknown>) =>
  request(app).post(`${url(org)}/waiver-versions`).set('Cookie', await as(who)).send(body);
const stored = async (org: string) => (await db.select().from(sessionSettings).where(eq(sessionSettings.organizationId, org)))[0];

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  // A stand-in for the later session routes: the organization comes from the row, not from the caller
  app.get('/__test/sessions/:rowOrg', requireSessionsEnabled((req) => (req.params.rowOrg === 'no-row' ? undefined : req.params.rowOrg)), (_req, res) => res.json({ ok: true }));
  app.get('/__test/sessions-error', requireSessionsEnabled(async () => { throw new Error('db down'); }), (_req, res) => res.json({ ok: true }));

  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['orgadmin', 'coach', 'athlete', 'outsider', 'mixed', 'mixedReverse']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.coach.id, orgB, 'coach');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.outsider.id, orgA, 'org_admin');
  // The session role is the role in the first organization by name (a_org), so these two prove it is not used
  await join(u.mixed.id, orgA, 'org_admin');
  await join(u.mixed.id, orgB, 'coach');
  await join(u.mixedReverse.id, orgA, 'athlete');
  await join(u.mixedReverse.id, orgB, 'org_admin');
});

beforeEach(async () => {
  await db.delete(sessionSettings).where(inArray(sessionSettings.organizationId, orgIds));
});

afterAll(async () => {
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('access', () => {
  it('401 when signed out', async () => {
    expect((await request(app).get(url(orgB))).status).toBe(401);
    expect((await request(app).put(url(orgB)).send(DEFAULT_SESSION_SETTINGS)).status).toBe(401);
    expect((await request(app).post(`${url(orgB)}/waiver-versions`).send({ everyoneMustSignAgain: true })).status).toBe(401);
  });

  it.each(['coach', 'athlete', 'outsider', 'mixed'])('404 for %s on every route, and nothing is written', async (tag) => {
    expect((await get(u[tag], orgB)).status).toBe(404);
    expect((await put(u[tag], orgB)).status).toBe(404);
    expect((await publish(u[tag], orgB, { everyoneMustSignAgain: true })).status).toBe(404);
    expect(await stored(orgB)).toBeUndefined();
  });

  it.each(['orgadmin', 'mixedReverse', 'siteadmin'])('%s can read, save and publish', async (tag) => {
    expect((await get(u[tag], orgB)).status).toBe(200);
    expect((await put(u[tag], orgB)).status).toBe(200);
    expect((await publish(u[tag], orgB, { everyoneMustSignAgain: true })).status).toBe(200);
  });

  it('404 for an organization that does not exist or a malformed id, also for a site admin', async () => {
    for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
      expect((await get(u.siteadmin, id)).status).toBe(404);
      expect((await put(u.siteadmin, id)).status).toBe(404);
      expect((await publish(u.siteadmin, id, { everyoneMustSignAgain: true })).status).toBe(404);
    }
  });
});

describe('read and save', () => {
  it('returns the defaults, everything off, before anything is saved', async () => {
    const res = await get(u.orgadmin, orgB);
    expect(res.body).toEqual({ ...DEFAULT_SESSION_SETTINGS, waiverCurrentVersion: 1, waiverOldestAcceptedVersion: 1 });
    expect(await stored(orgB)).toBeUndefined();
  });

  it('saves everything, reads it back and keeps one row per organization', async () => {
    const values = {
      sessionsEnabled: true, publicPageEnabled: true, publicSlug: `bta-${uid()}`, timeZone: 'America/Chicago',
      websiteUrl: 'https://example.com', contactNumber: '(512) 555-0100', introSentence: 'Speed for young athletes.',
      messageNewVisitor: 'New?', messageFull: 'Full.', messageEmpty: 'None yet.',
      evaluationUrl: 'https://example.com/eval', waiverUrl: 'https://example.com/waiver', waiverRequired: true,
    };
    expect((await put(u.orgadmin, orgB, values)).body).toEqual({ ...values, waiverCurrentVersion: 1, waiverOldestAcceptedVersion: 1 });
    expect((await put(u.orgadmin, orgB, { ...values, messageFull: 'No room.' })).status).toBe(200);
    expect((await get(u.orgadmin, orgB)).body).toMatchObject({ ...values, messageFull: 'No room.' });
    expect(await db.select().from(sessionSettings).where(eq(sessionSettings.organizationId, orgB))).toHaveLength(1);
  });

  it('400 on invalid input, and nothing is written', async () => {
    for (const bad of [
      { websiteUrl: 'javascript:alert(1)' }, { publicSlug: 'Not OK!' }, { timeZone: 'Mars/Olympus' },
      { sessionsEnabled: true }, { publicPageEnabled: true }, { waiverCurrentVersion: 5 },
    ]) expect((await put(u.orgadmin, orgB, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(await stored(orgB)).toBeUndefined();
  });

  it('409 when another organization has the link name, whatever the case', async () => {
    const slug = `taken-${uid()}`;
    expect((await put(u.outsider, orgA, { publicSlug: slug })).status).toBe(200);
    const res = await put(u.orgadmin, orgB, { publicSlug: slug.toUpperCase() });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already in use/i);
    expect((await put(u.outsider, orgA, { publicSlug: slug })).status).toBe(200);
  });

  it('audits which settings changed, without their values', async () => {
    await put(u.orgadmin, orgB, { sessionsEnabled: true, timeZone: 'America/Chicago' });
    const rows = await db.select().from(auditLogs).where(and(eq(auditLogs.userId, u.orgadmin.id), eq(auditLogs.resourceId, orgB)));
    const details = rows.map((r) => JSON.parse(r.details!));
    expect(rows.every((r) => r.action === 'organization_updated')).toBe(true);
    expect(details).toContainEqual({ section: 'session_settings', changedFields: ['sessionsEnabled', 'timeZone'], sessionsEnabled: true, publicPageEnabled: false });
  });
});

describe('waiver versions', () => {
  it('publishing without re-signing keeps the oldest accepted version; with re-signing raises it', async () => {
    expect((await publish(u.orgadmin, orgB, { everyoneMustSignAgain: false })).body).toMatchObject({ waiverCurrentVersion: 2, waiverOldestAcceptedVersion: 1 });
    expect((await publish(u.orgadmin, orgB, { everyoneMustSignAgain: true })).body).toMatchObject({ waiverCurrentVersion: 3, waiverOldestAcceptedVersion: 3 });
    expect((await publish(u.orgadmin, orgB, { everyoneMustSignAgain: false })).body).toMatchObject({ waiverCurrentVersion: 4, waiverOldestAcceptedVersion: 3 });
  });

  it('the first publish may ask for re-signing, and a later save leaves the versions and settings alone', async () => {
    expect((await publish(u.orgadmin, orgB, { everyoneMustSignAgain: true })).body).toMatchObject({ waiverCurrentVersion: 2, waiverOldestAcceptedVersion: 2 });
    expect((await put(u.orgadmin, orgB, { waiverRequired: true })).body).toMatchObject({ waiverCurrentVersion: 2, waiverOldestAcceptedVersion: 2 });
    expect((await publish(u.orgadmin, orgB, { everyoneMustSignAgain: false })).body).toMatchObject({ waiverRequired: true, waiverCurrentVersion: 3 });
  });

  it('400 without the choice', async () => {
    expect((await publish(u.orgadmin, orgB, {})).status).toBe(400);
    expect(await stored(orgB)).toBeUndefined();
  });
});

describe('requireSessionsEnabled', () => {
  const probe = (org: string) => request(app).get(`/__test/sessions/${org}`);
  const enable = (organizationId: string) => db.insert(sessionSettings).values({ organizationId, sessionsEnabled: true, timeZone: 'America/Chicago' });

  it('404 without settings, with Sessions off, for an unknown organization and when there is no row', async () => {
    expect((await probe(orgB)).status).toBe(404);
    await db.insert(sessionSettings).values({ organizationId: orgB });
    expect((await probe(orgB)).status).toBe(404);
    expect((await probe(crypto.randomUUID())).status).toBe(404);
    expect((await probe('no-row')).status).toBe(404);
  });

  it("uses the row's organization: on for one, off for the other", async () => {
    await enable(orgB);
    expect((await probe(orgB)).status).toBe(200);
    expect((await probe(orgA)).status).toBe(404);
  });

  it('404 while the organization is deactivated, and works again once it is reactivated', async () => {
    await enable(orgB);
    await storage.deactivateOrganization(orgB);
    expect((await probe(orgB)).status).toBe(404);
    await storage.reactivateOrganization(orgB);
    expect((await probe(orgB)).status).toBe(200);
  });

  it('fails closed with 503 when the check itself fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await request(app).get('/__test/sessions-error')).status).toBe(503);
    spy.mockRestore();
  });
});

describe('organization deletion', () => {
  it('removes the settings with the organization', async () => {
    const org = await mkOrg('gone');
    await db.insert(sessionSettings).values({ organizationId: org });
    await storage.deleteOrganization(org);
    expect(await stored(org)).toBeUndefined();
  });
});
