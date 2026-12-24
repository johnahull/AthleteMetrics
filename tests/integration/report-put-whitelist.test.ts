/**
 * PUT /api/reports/:id writes only name, description, config and isTemplate.
 * Any other column (AI insight fields, organizationId, ...) must be rejected and left unchanged.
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
import bcrypt from 'bcrypt';
import { eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, reports } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { ReportService } from '../../packages/api/services/report-service';

const stamp = Date.now();
const PASSWORD = 'TestAthlete123!';
const GENERATED_AT = new Date('2024-01-01T00:00:00.000Z');
let app: Express;
let org: any;
let otherOrg: any;
let athlete: any;
let report: any;
let cookie: string;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);

  [org] = await db.insert(organizations).values({ name: `PutWl Org ${stamp}`, isActive: true }).returning();
  [otherOrg] = await db.insert(organizations).values({ name: `PutWl Other ${stamp}`, isActive: true }).returning();
  [athlete] = await db.insert(users).values({
    username: `putwl_athlete_${stamp}`,
    emails: [`putwl_athlete_${stamp}@test.com`],
    password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    firstName: 'Put',
    lastName: 'Athlete',
    fullName: 'Put Athlete',
    birthDate: '1990-01-01', // the profile-completeness gate blocks athletes without one
  }).returning();
  // A writer of the organization: since fix/report-access a non-writer may change only an individual report about
  // themself, and this file is about the field whitelist, not roles (see report-mutation-roles / report-access)
  await db.insert(userOrganizations).values({ userId: athlete.id, organizationId: org.id, role: 'coach' });

  [report] = await db.insert(reports).values({
    name: 'Original',
    description: 'Original description',
    organizationId: org.id,
    reportType: 'team',
    config: { timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME'] },
    createdBy: athlete.id,
    coachingInsights: 'original insights',
    coachingInsightsGeneratedAt: GENERATED_AT,
    coachingInsightsModel: 'original-model',
  }).returning();

  const login = await request(app).post('/api/auth/login').send({ username: athlete.username, password: PASSWORD });
  if (login.status !== 200) throw new Error('login ' + login.status + JSON.stringify(login.body));
  cookie = login.headers['set-cookie'][0];
});

afterAll(async () => {
  await db.delete(reports).where(eq(reports.id, report.id));
  await db.delete(userOrganizations).where(eq(userOrganizations.userId, athlete.id));
  await db.delete(users).where(eq(users.id, athlete.id));
  await db.delete(organizations).where(eq(organizations.id, org.id));
  await db.delete(organizations).where(eq(organizations.id, otherOrg.id));
});

const BASE_CONFIG = { timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME'] };

// Reset the fixture so a write that slips through cannot corrupt the next case
beforeEach(async () => {
  await db.update(reports).set({
    name: 'Original', description: 'Original description', organizationId: org.id, reportType: 'team',
    config: BASE_CONFIG, createdBy: athlete.id, isTemplate: false,
    coachingInsights: 'original insights', coachingInsightsGeneratedAt: GENERATED_AT,
    coachingInsightsModel: 'original-model', isPinned: false, archivedAt: GENERATED_AT, updatedAt: null,
  }).where(eq(reports.id, report.id));
});

const put = (body: object) => request(app).put(`/api/reports/${report.id}`).set('Cookie', cookie).send(body);
const reload = async () => (await db.select().from(reports).where(eq(reports.id, report.id)))[0];

describe('PUT /api/reports/:id field whitelist', () => {
  // Values are ones the old insertReportSchema.partial() accepted, so each case is red on the old code
  const forbidden: Array<[string, () => object]> = [
    ['coachingInsights', () => ({ coachingInsights: 'forged' })],
    ['coachingInsightsGeneratedAt', () => ({ coachingInsightsGeneratedAt: null })],
    ['coachingInsightsModel', () => ({ coachingInsightsModel: 'forged-model' })],
    ['organizationId', () => ({ organizationId: otherOrg.id })],
    ['reportType', () => ({ reportType: 'individual' })],
    ['createdBy', () => ({ createdBy: 'someone-else' })],
    ['isPinned', () => ({ isPinned: true })],
    ['archivedAt', () => ({ archivedAt: null })],
    ['bogusKey', () => ({ bogusKey: 1 })],
  ];

  it.each(forbidden)('rejects %s and leaves the row unchanged', async (key, body) => {
    const res = await put({ name: 'Sneaky', ...body() });
    expect(res.status).toBe(400);
    expect(res.body.errors[0]).toMatchObject({ code: 'unrecognized_keys', keys: [key] });
    const row = await reload();
    expect(row.name).toBe('Original');
    expect(row.organizationId).toBe(org.id);
    expect(row.reportType).toBe('team');
    expect(row.createdBy).toBe(athlete.id);
    expect(row.coachingInsights).toBe('original insights');
    expect(row.coachingInsightsGeneratedAt?.toISOString()).toBe(GENERATED_AT.toISOString());
    expect(row.coachingInsightsModel).toBe('original-model');
    expect(row.isPinned).toBe(false);
    expect(row.archivedAt?.toISOString()).toBe(GENERATED_AT.toISOString());
  });

  it('allows name, description and config edits', async () => {
    const config = { timeframe: { type: 'preset', preset: 'season' }, metrics: ['VERTICAL_JUMP'] };
    const res = await put({ name: 'Renamed', description: 'New description', config });
    expect(res.status).toBe(200);
    const row = await reload();
    expect(row.name).toBe('Renamed');
    expect(row.description).toBe('New description');
    expect(row.config).toMatchObject(config);
    expect(row.coachingInsights).toBe('original insights');
  });

  it('allows isTemplate and persists it', async () => {
    const res = await put({ isTemplate: true });
    expect(res.status).toBe(200);
    expect((await reload()).isTemplate).toBe(true);
  });

  it('accepts an empty body and changes only updatedAt', async () => {
    const before = await reload();
    const res = await put({});
    expect(res.status).toBe(200);
    const { updatedAt: bu, ...b } = before;
    const { updatedAt: au, ...a } = await reload();
    expect(a).toEqual(b);
    expect(au).not.toBeNull();
  });

  it.each([
    ['no timeframe or metrics', { charts: {} }],
    ['no metrics', { timeframe: { type: 'preset', preset: 'season' } }],
    ['no timeframe', { metrics: ['FLY10_TIME'] }],
    ['empty metrics', { timeframe: { type: 'preset', preset: 'season' }, metrics: [] }],
  ])('rejects a config with %s and keeps the stored config', async (_n, config) => {
    const res = await put({ config });
    expect(res.status).toBe(400);
    expect((await reload()).config).toEqual(BASE_CONFIG);
  });
});

describe('PUT /api/reports/:id individual report target and timeframe', () => {
  let other: any;
  let individual: any;
  const config = () => ({ ...BASE_CONFIG, athleteId: athlete.id });

  beforeAll(async () => {
    [other] = await db.insert(users).values({
      username: `putwl_outsider_${stamp}`, emails: [`putwl_outsider_${stamp}@test.com`], password: 'x',
      firstName: 'Out', lastName: 'Sider', fullName: 'Out Sider',
    }).returning();
    [individual] = await db.insert(reports).values({
      name: 'Individual', organizationId: org.id, reportType: 'individual', config: config(), createdBy: athlete.id,
    }).returning();
  });
  afterAll(async () => {
    await db.delete(reports).where(eq(reports.id, individual.id));
    await db.delete(users).where(eq(users.id, other.id));
  });

  const putIndividual = (body: object) => request(app).put(`/api/reports/${individual.id}`).set('Cookie', cookie).send(body);
  const stored = async () => (await db.select().from(reports).where(eq(reports.id, individual.id)))[0];

  it.each([
    ['athleteId', () => ({ athleteId: other.id })],
    ['athleteIds', () => ({ athleteIds: [other.id] })],
    ['no athlete', () => ({})],
  ])('refuses to retarget through %s', async (_n, target) => {
    const res = await putIndividual({ config: { ...BASE_CONFIG, ...target() } });
    expect(res.status).toBe(400);
    expect((await stored()).config).toEqual(config());
  });

  it('answers 404, not a conflict, when a team report is deleted during the save', async () => {
    const [team] = await db.insert(reports).values({
      name: 'Gone', organizationId: org.id, reportType: 'team', config: BASE_CONFIG, createdBy: athlete.id,
    }).returning();
    const spy = vi.spyOn(ReportService.prototype as any, 'validateOrganizationAccess').mockImplementationOnce(async () => {
      await db.delete(reports).where(eq(reports.id, team.id));
      return true;
    });
    const res = await request(app).put(`/api/reports/${team.id}`).set('Cookie', cookie).send({ name: 'Renamed' });
    spy.mockRestore();
    expect(res.status).toBe(404);
  });

  it('answers 404 when an individual report is deleted during the save', async () => {
    const [gone] = await db.insert(reports).values({
      name: 'Gone', organizationId: org.id, reportType: 'individual', config: config(), createdBy: athlete.id,
    }).returning();
    const spy = vi.spyOn(ReportService.prototype as any, 'validateOrganizationAccess').mockImplementationOnce(async () => {
      await db.delete(reports).where(eq(reports.id, gone.id));
      return true;
    });
    const res = await request(app).put(`/api/reports/${gone.id}`).set('Cookie', cookie).send({ config: config() });
    spy.mockRestore();
    expect(res.status).toBe(404);
  });

  it('keeps the stored athlete and drops athleteIds on a same-athlete edit', async () => {
    const res = await putIndividual({ config: { ...config(), athleteIds: [other.id], metrics: ['VERTICAL_JUMP'] } });
    expect(res.status).toBe(200);
    expect((await stored()).config).toEqual({ ...config(), metrics: ['VERTICAL_JUMP'] });
    await db.update(reports).set({ config: config() }).where(eq(reports.id, individual.id));
  });

  it('lets an event report keep a timeframe that ends before it starts', async () => {
    const timeframe = { type: 'custom', customStart: '2026-02-01', customEnd: '2026-01-01' };
    const res = await putIndividual({ config: { ...config(), timeframe, eventId: '11111111-1111-4111-8111-111111111111' } });
    expect(res.status).toBe(200);
    await db.update(reports).set({ config: config() }).where(eq(reports.id, individual.id));
  });

  it.each([
    ['missing dates', { type: 'custom' }],
    ['unparseable date', { type: 'custom', customStart: 'soon', customEnd: '2026-01-02' }],
    ['end before start', { type: 'custom', customStart: '2026-02-01', customEnd: '2026-01-01' }],
  ])('refuses a custom timeframe with %s', async (_n, timeframe) => {
    const res = await putIndividual({ config: { ...config(), timeframe } });
    expect(res.status).toBe(400);
    expect((await stored()).config).toEqual(config());
  });
});
