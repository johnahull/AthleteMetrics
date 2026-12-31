// @vitest-environment node
/**
 * Integration tests: MCP server for AI agents (AM-FEAT-036, PR 3).
 *
 * Drives POST /mcp with the real MCP SDK client over HTTP. A token acts as its user, only in organizations where that
 * user is a coach / org admin AND the organization switched MCP access on; site-admin status adds nothing; pushed
 * measurements are always unverified, tagged 'mcp' and silent until a coach verifies them.
 *
 * Run: npx vitest run --config vitest.integration.config.ts tests/integration/mcp-server.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';
process.env.MCP_ENABLED = 'true';

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express, { type Express } from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { and, eq, inArray } from 'drizzle-orm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { db } from '../../packages/api/db';
import { users, organizations, teams, userTeams } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { measurements, athleteNotes, wellnessResponses, auditLogs, customBenchmarks, organizationBenchmarks, siteSettings, athleteFormReviews } from '@shared/schema';
import sharp from 'sharp';
import { fakeBucket } from '../helpers/fake-media-storage';
import { resetFormReviewNotificationThrottle } from '../../packages/api/services/athlete-form-review-service';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { createApiToken } from '../../packages/api/services/api-token-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

const notifyNewMeasurement = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const formReviewMail = vi.hoisted(() => vi.fn().mockResolvedValue(true));
const formReviewPush = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('../../packages/api/services/media-storage', async () => (await import('../helpers/fake-media-storage')).fakeMediaStorageModule());
vi.mock('../../packages/api/services/push-notification-service', async (orig) => ({
  ...(await orig<any>()),
  getPushNotificationService: () => ({ sendToUser: formReviewPush }),
}));

vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, BATCH: 1000, HIGH_VOLUME: 1000 } };
});
vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/measurement-notification-service', () => ({ notifyNewMeasurement }));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: { sendFormReviewNotification: formReviewMail, sendEmailVerification: vi.fn().mockResolvedValue(true), sendInvitation: vi.fn().mockResolvedValue(true), sendWelcome: vi.fn().mockResolvedValue(true) },
  EmailService: vi.fn().mockImplementation(function () { return {}; }),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'mcp_';
const PASSWORD = 'CoachPassword1!';
const SECRET_NOTE = 'SECRET-INJURY-NOTE-BODY';
const uid = () => crypto.randomBytes(4).toString('hex');
const ts = Date.now();

let app: Express;
let server: Server;
let baseUrl: string;
const orgIds: string[] = [];
const userIds: string[] = [];
const clients: Client[] = [];
let orgOn: string; // MCP switched on
let orgOff: string; // MCP off
let orgOn2: string; // MCP on, second organization for the two-organization athlete
let teamOn: string;
const u: Record<string, any> = {};
const tokens: Record<string, string> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '2008-03-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], phoneNumbers: ['555-0100'], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const mkOrg = async (label: string, extra: Record<string, unknown> = {}) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${ts}_${uid()}`, isActive: true, ...extra } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);

const connect = async (rawToken: string): Promise<Client> => {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${rawToken}` } },
  }));
  clients.push(client);
  return client;
};
type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const res = (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = res.content?.[0]?.text ?? '';
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { isError: res.isError === true, text, json };
};
const mkToken = async (userId: string, scope: 'read' | 'read_write') => (await createApiToken(userId, { name: `${PREFIX}t`, scope, expiresInDays: 30 })).token;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  orgOn = await mkOrg('on', { mcpEnabled: true });
  orgOff = await mkOrg('off');
  orgOn2 = await mkOrg('on2', { mcpEnabled: true });
  const [team] = await db.insert(teams).values({ name: `${PREFIX}team_${uid()}`, organizationId: orgOn }).returning();
  teamOn = team.id;

  for (const tag of ['coach', 'coachOff', 'orgadmin', 'athlete', 'athleteOff', 'athleteTwo', 'noWellness', 'athleteNW']) u[tag] = await mkUser(tag);
  u.siteCoach = await mkUser('sitecoach', { isSiteAdmin: true });
  u.mixed = await mkUser('mixed');
  await join(u.coach.id, orgOn, 'coach');
  await join(u.orgadmin.id, orgOn, 'org_admin');
  await join(u.athlete.id, orgOn, 'athlete');
  await db.insert(userTeams).values({ userId: u.athlete.id, teamId: teamOn, isActive: true });
  await join(u.coachOff.id, orgOff, 'coach');
  await join(u.athleteOff.id, orgOff, 'athlete');
  await join(u.siteCoach.id, orgOn, 'coach');
  await join(u.siteCoach.id, orgOff, 'coach');
  // coach of orgOn and orgOn2 with an athlete in both
  await join(u.mixed.id, orgOn, 'coach');
  await join(u.mixed.id, orgOn2, 'coach');
  await join(u.athleteTwo.id, orgOn, 'athlete');
  await join(u.athleteTwo.id, orgOn2, 'athlete');
  await db.update(organizations).set({ wellnessEnabled: false } as any).where(eq(organizations.id, orgOn2));
  await join(u.athleteNW.id, orgOn2, 'athlete');

  for (const tag of ['coach', 'orgadmin', 'siteCoach', 'mixed', 'coachOff']) {
    tokens[`${tag}:read`] = await mkToken(u[tag].id, 'read');
    tokens[`${tag}:rw`] = await mkToken(u[tag].id, 'read_write');
  }

  await db.insert(athleteNotes).values({
    athleteId: u.athlete.id, organizationId: orgOn, authorId: u.coach.id, observedOn: '2026-11-01', category: 'injury', body: `${PREFIX}${SECRET_NOTE}`,
  } as any);
  await db.insert(measurements).values([
    { userId: u.athlete.id, submittedBy: u.coach.id, isVerified: true, verifiedBy: u.coach.id, date: '2026-11-02', age: 18, metric: 'FLY10_TIME', value: '1.200', units: 's', organizationId: orgOn },
    { userId: u.athlete.id, submittedBy: u.coach.id, isVerified: false, date: '2026-11-03', age: 18, metric: 'FLY10_TIME', value: '1.100', units: 's', organizationId: orgOn, importSource: 'mcp' },
  ] as any);
  await db.insert(wellnessResponses).values({
    organizationId: orgOn, templateId: crypto.randomUUID(), userId: u.athlete.id, userFullName: 'Test athlete', submittedAt: new Date(), date: new Date().toISOString().slice(0, 10), responses: { sleep: 'ok' },
  } as any);
});

beforeEach(() => notifyNewMeasurement.mockClear());

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  await new Promise((resolve) => server?.close(resolve));
  await db.delete(measurements).where(inArray(measurements.userId, userIds)).catch(() => {});
  await db.delete(wellnessResponses).where(inArray(wellnessResponses.userId, userIds)).catch(() => {});
  await db.delete(userTeams).where(inArray(userTeams.userId, userIds)).catch(() => {});
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds, teamIds: [teamOn] });
});

describe('POST /mcp transport and authentication', () => {
  it('answers 404 when MCP_ENABLED is not true', async () => {
    process.env.MCP_ENABLED = 'false';
    try {
      expect((await request(app).post('/mcp').set('Authorization', `Bearer ${tokens['coach:read']}`).send({})).status).toBe(404);
    } finally {
      process.env.MCP_ENABLED = 'true';
    }
  });

  it('answers 401 without or with a bad token, and 405 to GET and DELETE', async () => {
    expect((await request(app).post('/mcp').send({})).status).toBe(401);
    expect((await request(app).post('/mcp').set('Authorization', 'Bearer am_pat_nope').send({})).status).toBe(401);
    expect((await request(app).get('/mcp').set('Authorization', `Bearer ${tokens['coach:read']}`)).status).toBe(405);
    expect((await request(app).delete('/mcp').set('Authorization', `Bearer ${tokens['coach:read']}`)).status).toBe(405);
  });

  it('lists the read tools for a read token and adds create_measurement for read_write', async () => {
    const read = (await (await connect(tokens['coach:read'])).listTools()).tools.map((t) => t.name);
    expect(read).toEqual(expect.arrayContaining([
      'list_organizations', 'list_athletes', 'list_metrics', 'get_athlete_profile', 'get_measurements', 'get_wellness', 'get_coaching_notes', 'get_benchmark_standing', 'get_leaderboard',
    ]));
    expect(read).not.toContain('create_measurement');
    const rw = (await (await connect(tokens['coach:rw'])).listTools()).tools.map((t) => t.name);
    expect(rw).toContain('create_measurement');
  });
});

describe('organization scope', () => {
  it('list_organizations: only organizations where the user is coach / org admin and MCP is on; site admin adds nothing', async () => {
    const coach = await call(await connect(tokens['coach:read']), 'list_organizations');
    expect(coach.json.organizations.map((o: any) => o.id)).toEqual([orgOn]);
    const site = await call(await connect(tokens['siteCoach:read']), 'list_organizations');
    expect(site.json.organizations.map((o: any) => o.id)).toEqual([orgOn]); // orgOff has MCP off
    const off = await call(await connect(tokens['coachOff:read']), 'list_organizations');
    expect(off.json.organizations).toEqual([]);
  });

  it('a tool asked about an organization without MCP access is refused', async () => {
    const res = await call(await connect(tokens['siteCoach:read']), 'list_athletes', { organizationId: orgOff });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/not available/i);
    const foreign = await call(await connect(tokens['coach:read']), 'list_athletes', { organizationId: orgOn2 });
    expect(foreign.isError).toBe(true);
  });

  it('turning the switch off cuts access at once', async () => {
    const client = await connect(tokens['orgadmin:read']);
    expect((await call(client, 'list_organizations')).json.organizations).toHaveLength(1);
    await db.update(organizations).set({ mcpEnabled: false } as any).where(eq(organizations.id, orgOn));
    try {
      expect((await call(client, 'list_organizations')).json.organizations).toEqual([]);
    } finally {
      await db.update(organizations).set({ mcpEnabled: true } as any).where(eq(organizations.id, orgOn));
    }
  });
});

describe('read tools', () => {
  it('list_athletes returns the organization\'s athletes without credentials or contact details', async () => {
    const res = await call(await connect(tokens['coach:read']), 'list_athletes', { organizationId: orgOn });
    expect(res.isError).toBe(false);
    const ids = res.json.athletes.map((a: any) => a.id);
    expect(ids).toContain(u.athlete.id);
    expect(ids).not.toContain(u.athleteOff.id);
    expect(res.text).not.toMatch(/password|emails|phoneNumbers|example\.com|555-0100/i);
    expect(res.json.athletes.find((a: any) => a.id === u.athlete.id)).toMatchObject({ fullName: 'Test athlete' });
  });

  it('list_athletes pages with limit and nextOffset', async () => {
    const client = await connect(tokens['mixed:read']);
    const first = await call(client, 'list_athletes', { organizationId: orgOn, limit: 1 });
    expect(first.json.athletes).toHaveLength(1);
    expect(first.json.nextOffset).toBe(1);
    const second = await call(client, 'list_athletes', { organizationId: orgOn, limit: 1, offset: 1 });
    expect(second.json.athletes[0].id).not.toBe(first.json.athletes[0].id);
  });

  it('list_metrics lists the organization\'s metrics with units and direction', async () => {
    const res = await call(await connect(tokens['coach:read']), 'list_metrics', { organizationId: orgOn });
    expect(res.isError).toBe(false);
    expect(res.json.metrics.find((m: any) => m.code === 'FLY10_TIME')).toMatchObject({ units: 's', metricType: 'lower_is_better' });
  });

  it('get_measurements defaults to verified rows; includeUnverified adds the pending AI row, flagged', async () => {
    const client = await connect(tokens['coach:read']);
    const verified = await call(client, 'get_measurements', { athleteId: u.athlete.id });
    expect(verified.json.measurements.map((m: any) => m.value)).toEqual(['1.200']);
    const all = await call(client, 'get_measurements', { athleteId: u.athlete.id, includeUnverified: true, metric: 'FLY10_TIME', from: '2026-11-01', to: '2026-11-30' });
    expect(all.json.measurements).toHaveLength(2);
    expect(all.json.measurements.find((m: any) => m.value === '1.100')).toMatchObject({ isVerified: false, source: 'mcp' });
  });

  it('an athlete outside the caller\'s organizations is "Athlete not found", the same as an unknown athlete', async () => {
    const client = await connect(tokens['coach:read']);
    const other = await call(client, 'get_measurements', { athleteId: u.athleteOff.id });
    const unknown = await call(client, 'get_measurements', { athleteId: crypto.randomUUID() });
    expect(other.isError).toBe(true);
    expect(other.text).toBe(unknown.text);
    expect(other.text).toMatch(/Athlete not found/);
  });

  it('an athlete in two of the caller\'s organizations needs organizationId', async () => {
    const client = await connect(tokens['mixed:read']);
    const ambiguous = await call(client, 'get_measurements', { athleteId: u.athleteTwo.id });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toMatch(/organizationId/);
    expect((await call(client, 'get_measurements', { athleteId: u.athleteTwo.id, organizationId: orgOn })).isError).toBe(false);
  });

  it('get_coaching_notes returns every category, injury included, as untrusted text', async () => {
    const res = await call(await connect(tokens['coach:read']), 'get_coaching_notes', { athleteId: u.athlete.id });
    expect(res.json.truncated).toBe(false);
    expect(res.isError).toBe(false);
    const note = res.json.notes.find((n: any) => n.category === 'injury');
    expect(note.untrustedText).toContain(SECRET_NOTE);
    expect(note.body).toBeUndefined();
  });

  it('get_wellness returns recent responses; refused when the organization turned wellness off', async () => {
    const ok = await call(await connect(tokens['coach:read']), 'get_wellness', { athleteId: u.athlete.id });
    expect(ok.isError).toBe(false);
    expect(ok.json.responses).toHaveLength(1);
    expect(ok.json.responses[0].untrustedResponses).toEqual({ sleep: 'ok' });
    const off = await call(await connect(tokens['mixed:read']), 'get_wellness', { athleteId: u.athleteNW.id, organizationId: orgOn2 });
    expect(off.isError).toBe(true);
    expect(off.text).toMatch(/wellness/i);
  });

  it('get_athlete_profile returns the coach export; wellness and F-V follow the organization switches', async () => {
    const res = await call(await connect(tokens['coach:read']), 'get_athlete_profile', { athleteId: u.athlete.id });
    expect(res.isError).toBe(false);
    expect(res.json.athlete).toMatchObject({ id: u.athlete.id });
    expect(res.json.recentWellness).toHaveLength(1);
    expect(res.json.sprintFv).toBeNull(); // sprint_fv_enabled is off for orgOn
    expect(res.json).toMatchObject({ wellnessEnabled: true, sprintFvEnabled: false });
    const noWellness = await call(await connect(tokens['mixed:read']), 'get_athlete_profile', { athleteId: u.athleteNW.id, organizationId: orgOn2 });
    expect(noWellness.json.recentWellness).toEqual([]);
    expect(noWellness.json.wellnessEnabled).toBe(false);
  });

  it('get_leaderboard ranks the organization for a metric', async () => {
    const res = await call(await connect(tokens['coach:read']), 'get_leaderboard', { organizationId: orgOn, metric: 'FLY10_TIME' });
    expect(res.isError).toBe(false);
    expect(res.json.metric ?? res.json.leaderboard).toBeDefined();
  });

  it('writes an audit row per call: user, token, tool, athlete, organization; no free text', async () => {
    const beforeIds = new Set((await db.select().from(auditLogs).where(and(eq(auditLogs.userId, u.coach.id), eq(auditLogs.action, 'mcp_tool_call')))).map((r) => r.id));
    await call(await connect(tokens['coach:read']), 'get_coaching_notes', { athleteId: u.athlete.id });
    const rows = await db.select().from(auditLogs).where(and(eq(auditLogs.userId, u.coach.id), eq(auditLogs.action, 'mcp_tool_call')));
    const fresh = rows.filter((r) => !beforeIds.has(r.id));
    expect(fresh).toHaveLength(1);
    const details = JSON.parse(fresh[0].details as string);
    expect(details).toMatchObject({ tool: 'get_coaching_notes', athleteId: u.athlete.id, organizationId: orgOn });
    expect(details.tokenId).toBeTruthy();
    expect(JSON.stringify(rows)).not.toContain(SECRET_NOTE);
  });
});

describe('create_measurement', () => {
  const push = (client: Client, extra: Record<string, unknown> = {}) =>
    call(client, 'create_measurement', { athleteId: u.athlete.id, metric: 'VERTICAL_JUMP', value: 30.5, date: '2026-12-01', teamId: teamOn, ...extra });

  it('creates an unverified, mcp-tagged row attributed to the token user, with no notification', async () => {
    const res = await push(await connect(tokens['coach:rw']));
    expect(res.isError).toBe(false);
    expect(res.json).toMatchObject({ created: true, isVerified: false });
    const [row] = await db.select().from(measurements).where(eq(measurements.id, res.json.id));
    expect(row).toMatchObject({
      userId: u.athlete.id, submittedBy: u.coach.id, isVerified: false, verifiedBy: null, importSource: 'mcp', organizationId: orgOn, metric: 'VERTICAL_JUMP', units: 'in',
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(notifyNewMeasurement).not.toHaveBeenCalled();
  });

  it('a repeat of the same athlete, metric, date and value returns the existing row', async () => {
    const client = await connect(tokens['coach:rw']);
    const first = await push(client, { date: '2026-12-02', value: 31 });
    const again = await push(client, { date: '2026-12-02', value: 31 });
    expect(again.json).toMatchObject({ id: first.json.id, created: false });
    const rows = await db.select().from(measurements).where(and(eq(measurements.userId, u.athlete.id), eq(measurements.date, '2026-12-02')));
    expect(rows).toHaveLength(1);
  });

  it('identical pushes sent at the same time still write one row', async () => {
    const client = await connect(tokens['coach:rw']);
    const results = await Promise.all([1, 2, 3, 4].map(() => push(client, { date: '2026-12-03', value: 32 })));
    expect(new Set(results.map((r) => r.json.id)).size).toBe(1);
    expect(results.filter((r) => r.json.created).length).toBe(1);
    const rows = await db.select().from(measurements).where(and(eq(measurements.userId, u.athlete.id), eq(measurements.date, '2026-12-03')));
    expect(rows).toHaveLength(1);
  });

  it('a read token cannot call it (not even listed); a forged call fails', async () => {
    const client = await connect(tokens['coach:read']);
    expect((await client.listTools()).tools.some((t) => t.name === 'create_measurement')).toBe(false);
    const res = await call(client, 'create_measurement', { athleteId: u.athlete.id, metric: 'VERTICAL_JUMP', value: 1, date: '2026-12-03' });
    expect(res.isError).toBe(true);
  });

  it('refuses an athlete outside the caller\'s organizations and an invalid value', async () => {
    const client = await connect(tokens['coach:rw']);
    expect((await push(client, { athleteId: u.athleteOff.id })).isError).toBe(true);
    const bad = await push(client, { value: -5, date: '2026-12-04' });
    expect(bad.isError).toBe(true);
    expect(await db.select().from(measurements).where(and(eq(measurements.userId, u.athlete.id), eq(measurements.date, '2026-12-04')))).toHaveLength(0);
  });

  it('needs no team: the row gets the chosen organization', async () => {
    const res = await push(await connect(tokens['mixed:rw']), {
      athleteId: u.athleteTwo.id, organizationId: orgOn2, teamId: undefined, date: '2026-12-06',
    });
    expect(res.isError, res.text).toBe(false);
    const [row] = await db.select().from(measurements).where(eq(measurements.id, res.json.id));
    expect(row).toMatchObject({ organizationId: orgOn2, teamId: null, isVerified: false });
  });

  it('is attributed to the org admin who owns the token, and the athlete is told only after a coach verifies', async () => {
    const res = await push(await connect(tokens['orgadmin:rw']), { date: '2026-12-05', value: 32 });
    expect(res.isError).toBe(false);
    const [row] = await db.select().from(measurements).where(eq(measurements.id, res.json.id));
    expect(row.submittedBy).toBe(u.orgadmin.id);
    expect(notifyNewMeasurement).not.toHaveBeenCalled();
  });
});

describe('form reviews (AM-FEAT-037)', () => {
  const vid = () => crypto.randomBytes(9).toString('base64url').slice(0, 11);
  const input = (extra: Record<string, unknown> = {}) => ({
    athleteId: u.athlete.id, videoUrl: `https://youtu.be/${vid()}`, title: `${PREFIX}review`, reviewedOn: '2026-11-01', mediaReleaseConfirmed: true, ...extra,
  });
  const row = async (id: string) => (await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, id)))[0];
  const seed = async (organizationId: string, athleteId: string, authorId: string) => (await db.insert(athleteFormReviews).values({
    organizationId, athleteId, authorId, videoId: vid(), videoUrl: 'https://www.youtube.com/watch?v=x', title: `${PREFIX}seed`,
    mediaReleaseConfirmed: true, reviewedOn: '2026-11-01',
  } as any).returning())[0];
  const png = () => sharp({ create: { width: 10, height: 20, channels: 3, background: 'blue' } }).png().toBuffer();
  const upload = async (raw: string, id: string, body?: Buffer) => request(app).post(`/api/athlete-form-reviews/${id}/image`)
    .set('Authorization', `Bearer ${raw}`).attach('file', body ?? await png(), { filename: 'k.png', contentType: 'image/png' });

  beforeEach(() => { fakeBucket.reset(); resetFormReviewNotificationThrottle(); formReviewMail.mockClear(); });
  afterAll(async () => { await db.delete(athleteFormReviews).where(inArray(athleteFormReviews.organizationId, orgIds)); });

  it('a read token sees no form review tools', async () => {
    const names = (await (await connect(tokens['coach:read'])).listTools()).tools.map((t) => t.name);
    for (const n of ['create_form_review', 'update_form_review', 'delete_form_review']) expect(names).not.toContain(n);
  });

  it('create_form_review saves with source phora_lab, notifies, and a duplicate returns the same id', async () => {
    const coach = await connect(tokens['coach:rw']);
    const args = input();
    const first = await call(coach, 'create_form_review', args);
    expect(first.text).toContain('"created":true');
    expect(await row(first.json.id)).toMatchObject({ source: 'phora_lab', organizationId: orgOn, authorId: u.coach.id });
    expect(formReviewMail).toHaveBeenCalledTimes(1);
    const again = await call(coach, 'create_form_review', args);
    expect(again.json).toEqual({ id: first.json.id, created: false, authorId: u.coach.id });
  });

  it('create_form_review refuses another organization athlete, an MCP-off organization and a bad run', async () => {
    const coach = await connect(tokens['coach:rw']);
    expect((await call(coach, 'create_form_review', input({ athleteId: u.athleteOff.id }))).text).toBe('Athlete not found');
    expect((await call(await connect(tokens['coachOff:rw']), 'create_form_review', input({ athleteId: u.athleteOff.id }))).isError).toBe(true);
    const badRun = await call(coach, 'create_form_review', input({ sessionDate: '2026-11-01', runId: 'nope' }));
    expect(badRun.text).toBe('That run does not belong to this athlete on the session date');
  });

  it('update_form_review and delete_form_review are author only; delete removes the image', async () => {
    const coach = await connect(tokens['coach:rw']);
    const id = (await call(coach, 'create_form_review', input())).json.id;
    const other = await connect(tokens['orgadmin:rw']);
    expect((await call(other, 'update_form_review', { reviewId: id, title: 'nope' })).isError).toBe(true);
    expect((await call(other, 'delete_form_review', { reviewId: id })).isError).toBe(true);

    expect((await call(coach, 'update_form_review', { reviewId: id, cue: 'Push the ground away' })).isError).toBe(false);
    expect((await row(id)).cue).toBe('Push the ground away');

    expect((await upload(tokens['coach:rw'], id)).status).toBe(200);
    expect(fakeBucket.objects.size).toBe(1);
    expect((await call(coach, 'delete_form_review', { reviewId: id })).isError).toBe(false);
    expect(await row(id)).toBeUndefined();
    expect(fakeBucket.objects.size).toBe(0);
  });

  it('update and delete answer not found for a review of another organization', async () => {
    const foreign = await seed(orgOff, u.athleteOff.id, u.coach.id);
    const coach = await connect(tokens['coach:rw']);
    expect((await call(coach, 'update_form_review', { reviewId: foreign.id, title: 'x' })).text).toBe('Form review not found');
    expect((await call(coach, 'delete_form_review', { reviewId: foreign.id })).text).toBe('Form review not found');
  });

  it('image route: token needs read_write, MCP on for server and organization, and a real image', async () => {
    const mine = await seed(orgOn, u.athlete.id, u.coach.id);
    const off = await seed(orgOff, u.athleteOff.id, u.coachOff.id);
    expect((await upload(tokens['coach:read'], mine.id)).status).toBe(403);
    expect((await upload('am_pat_nope', mine.id)).status).toBe(401);
    expect((await upload(tokens['coachOff:rw'], off.id)).status).toBe(404);
    expect((await upload(tokens['coach:rw'], off.id)).status).toBe(404);
    expect((await upload(tokens['coach:rw'], mine.id, Buffer.from('not an image'))).status).toBe(400);
    process.env.MCP_ENABLED = 'false';
    try {
      expect((await upload(tokens['coach:rw'], mine.id)).status).toBe(404);
    } finally {
      process.env.MCP_ENABLED = 'true';
    }
    expect(fakeBucket.objects.size).toBe(0);
    // Refused uploads are audited too, naming an athlete only once the caller passed the gate
    // This route writes its audit row after it has answered, so wait for the row
    await vi.waitFor(async () => {
      const uploads = (await db.select().from(auditLogs).where(eq(auditLogs.userId, u.coach.id)))
        .map((r) => JSON.parse(r.details as string)).filter((d) => d.tool === 'upload_form_review_image' && d.athleteId !== u.athlete.id);
      expect(uploads).toContainEqual(expect.objectContaining({ athleteId: null, organizationId: null }));
    }, { timeout: 5000 }); // the 1s default is tight on a loaded runner
    // The suite runs with CSRF off; a token upload must also pass with it on (there is no session to ride)
    process.env.DISABLE_CSRF = 'false';
    const ok = await upload(tokens['coach:rw'], mine.id).finally(() => { process.env.DISABLE_CSRF = 'true'; });
    expect(ok.body).toEqual({ hasImage: true });
    expect((await row(mine.id)).hasImage).toBe(true);
  });

  it('no other /api route accepts a token', async () => {
    const mine = await seed(orgOn, u.athlete.id, u.coach.id);
    const auth = `Bearer ${tokens['coach:rw']}`;
    expect((await request(app).get(`/api/athletes/${u.athlete.id}/form-reviews`).set('Authorization', auth)).status).toBe(401);
    expect((await request(app).delete(`/api/athlete-form-reviews/${mine.id}`).set('Authorization', auth)).status).toBe(401);
    expect((await request(app).delete(`/api/athlete-form-reviews/${mine.id}/image`).set('Authorization', auth)).status).toBe(401);
  });

  it('get_measurements returns runId and runAt', async () => {
    await db.insert(measurements).values({
      userId: u.athlete.id, submittedBy: u.coach.id, isVerified: true, verifiedBy: u.coach.id, date: '2026-10-01', age: 18, metric: 'DASH_10YD',
      value: '1.800', units: 's', organizationId: orgOn, calculationMetadata: { runId: 'run-037', runAt: '2026-10-01T10:00:00' },
    } as any);
    const res = await call(await connect(tokens['coach:read']), 'get_measurements', { athleteId: u.athlete.id, metric: 'DASH_10YD' });
    expect(res.json.measurements[0]).toMatchObject({ runId: 'run-037', runAt: '2026-10-01T10:00:00' });
  });
});

describe('review hardening', () => {
  it('a team row alone does not make someone an athlete of the organization', async () => {
    const stale = await mkUser('staleteam');
    await db.insert(userTeams).values({ userId: stale.id, teamId: teamOn, isActive: false });
    const coachTeam = await mkUser('coachteam');
    await join(coachTeam.id, orgOn, 'coach');
    await db.insert(userTeams).values({ userId: coachTeam.id, teamId: teamOn, isActive: true });
    const client = await connect(tokens['coach:read']);
    for (const who of [stale, coachTeam]) {
      const res = await call(client, 'get_athlete_profile', { athleteId: who.id });
      expect(res.isError).toBe(true);
      expect(res.text).toBe('Athlete not found');
    }
  });

  it('the profile lists only the chosen organization\'s teams and carries no account-level notes', async () => {
    const [other] = await db.insert(teams).values({ name: `${PREFIX}other team`, organizationId: orgOn2, level: 'College' } as any).returning();
    await db.insert(userTeams).values({ userId: u.athleteTwo.id, teamId: other.id, isActive: true });
    await join(u.athleteTwo.id, orgOn, 'athlete');
    const res = await call(await connect(tokens['mixed:read']), 'get_athlete_profile', { athleteId: u.athleteTwo.id, organizationId: orgOn });
    expect(res.isError).toBe(false);
    expect(JSON.stringify(res.json.athlete.teams)).not.toContain('other team');
    expect(res.json.notes).toBeUndefined();
    await db.delete(userTeams).where(eq(userTeams.teamId, other.id));
    await db.delete(teams).where(eq(teams.id, other.id));
  });

  it('wellness data stays hidden while the organization switch is off, even when rows exist', async () => {
    await db.insert(wellnessResponses).values({
      organizationId: orgOn2, templateId: crypto.randomUUID(), userId: u.athleteNW.id, userFullName: 'NW', submittedAt: new Date(), date: new Date().toISOString().slice(0, 10), responses: { sleep: 'bad' },
    } as any);
    const client = await connect(tokens['mixed:read']);
    expect((await call(client, 'get_athlete_profile', { athleteId: u.athleteNW.id, organizationId: orgOn2 })).json.recentWellness).toEqual([]);
    expect((await call(client, 'get_wellness', { athleteId: u.athleteNW.id, organizationId: orgOn2 })).isError).toBe(true);
  });

  it('a JSON-RPC batch is refused', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens['coach:read']}` },
      body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]),
    });
    expect(res.status).toBe(400);
  });

  it('an unknown metric in get_leaderboard is a readable error', async () => {
    const res = await call(await connect(tokens['coach:read']), 'get_leaderboard', { organizationId: orgOn, metric: 'NOT_A_METRIC' });
    expect(res.isError).toBe(true);
    expect(res.text).not.toMatch(/tool failed/i);
  });

  it('the profile and the leaderboard count only verified rows of the chosen organization', async () => {
    const res = await call(await connect(tokens['coach:read']), 'get_athlete_profile', { athleteId: u.athlete.id });
    const values = JSON.stringify(res.json);
    expect(values).not.toContain('"1.100"'); // the unverified agent row
    expect(values).toContain('1.2'); // the verified row is there
    const [foreign] = await db.insert(measurements).values({ userId: u.athleteTwo.id, submittedBy: u.mixed.id, isVerified: true, verifiedBy: u.mixed.id, date: '2026-11-05', age: 18, metric: 'FLY10_TIME', value: '0.500', units: 's', organizationId: orgOn2 } as any).returning();
    await join(u.athleteTwo.id, orgOn, 'athlete').catch(() => undefined);
    const board = await call(await connect(tokens['coach:read']), 'get_leaderboard', { organizationId: orgOn, metric: 'FLY10_TIME' });
    expect(board.json.rankings.map((r: any) => r.athleteId)).toContain(u.athlete.id); // not an empty board
    expect(JSON.stringify(board.json)).not.toContain('0.5');
    expect(board.json.rankings[0]).not.toHaveProperty('isPersonalBest');
    await db.delete(measurements).where(eq(measurements.id, foreign.id));
  });

  it('get_benchmark_standing reports met / unmet benchmarks for the athlete in the organization', async () => {
    const [b] = await db.insert(customBenchmarks).values({
      organizationId: orgOn, metricCode: 'FLY10_TIME', name: `${PREFIX}fly standard`, isActive: true, comparisonOperator: 'lte', benchmarkValue: '1.300',
    } as any).returning();
    await db.insert(organizationBenchmarks).values({ organizationId: orgOn, benchmarkId: b.id, benchmarkType: 'custom', isEnabled: true, displayOrder: 1 } as any);
    // A newer, slower result in another organization does not count here
    const [elsewhere] = await db.insert(measurements).values({ userId: u.athlete.id, submittedBy: u.mixed.id, isVerified: true, verifiedBy: u.mixed.id, date: '2026-12-01', age: 18, metric: 'FLY10_TIME', value: '9.900', units: 's', organizationId: orgOn2 } as any).returning();
    const client = await connect(tokens['coach:read']);
    const res = await call(client, 'get_benchmark_standing', { athleteId: u.athlete.id, metric: 'FLY10_TIME' });
    expect(res.isError).toBe(false);
    expect(res.json.benchmarks.find((x: any) => x.benchmarkId === b.id)).toMatchObject({ metricCode: 'FLY10_TIME', isMet: true });
    const foreign = await call(client, 'get_benchmark_standing', { athleteId: u.athleteOff.id });
    expect(foreign.isError).toBe(true);
    await db.delete(measurements).where(eq(measurements.id, elsewhere.id));
    await db.delete(organizationBenchmarks).where(eq(organizationBenchmarks.benchmarkId, b.id));
    await db.delete(customBenchmarks).where(eq(customBenchmarks.id, b.id));
  });

  it('free text in the profile goes out under untrusted* names', async () => {
    const res = await call(await connect(tokens['coach:read']), 'get_athlete_profile', { athleteId: u.athlete.id });
    for (const w of res.json.recentWellness) {
      expect(w).toHaveProperty('untrustedResponses');
      expect(w).not.toHaveProperty('responses');
    }
  });

  it('the site-wide wellness switch cuts wellness off even when the organization switch is on', async () => {
    // No row means wellness is on, so create one: whether another file left one behind depends on file order and sharding
    const [existing] = await db.select().from(siteSettings).limit(1);
    const settings = existing ?? (await db.insert(siteSettings).values({}).returning())[0];
    await db.update(siteSettings).set({ wellnessModuleEnabled: false } as any).where(eq(siteSettings.id, settings.id));
    try {
      const client = await connect(tokens['coach:read']);
      expect((await call(client, 'get_wellness', { athleteId: u.athlete.id })).isError).toBe(true);
      expect((await call(client, 'get_athlete_profile', { athleteId: u.athlete.id })).json.recentWellness).toEqual([]);
    } finally {
      if (existing) await db.update(siteSettings).set({ wellnessModuleEnabled: settings.wellnessModuleEnabled } as any).where(eq(siteSettings.id, settings.id));
      else await db.delete(siteSettings).where(eq(siteSettings.id, settings.id));
    }
  });

  it('an impossible calendar date is an input error; an inactive athlete is not found', async () => {
    const client = await connect(tokens['coach:read']);
    const bad = await call(client, 'get_measurements', { athleteId: u.athlete.id, from: '2026-02-30' });
    expect(bad.isError).toBe(true);
    expect(bad.text).not.toMatch(/tool failed/i);
    const gone = await mkUser('gone');
    await join(gone.id, orgOn, 'athlete');
    await db.update(users).set({ isActive: false }).where(eq(users.id, gone.id));
    const res = await call(client, 'get_athlete_profile', { athleteId: gone.id });
    expect(res.text).toBe('Athlete not found');
    expect((await call(client, 'list_athletes', { organizationId: orgOn })).json.athletes.map((a: any) => a.id)).not.toContain(gone.id);
  });

  it('bad tokens are throttled per IP after 60 failures', async () => {
    const hit = () => fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer am_pat_' + 'x'.repeat(43) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    let last = 0;
    for (let i = 0; i < 62; i++) last = (await hit()).status;
    expect(last).toBe(429);
  });
});
