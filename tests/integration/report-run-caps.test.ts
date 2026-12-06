/**
 * Integration tests for the report's run payload cap flags.
 *
 * The sprint and fly rows are capped (REPORT_SPRINT_RUN_ROW_CAP, REPORT_FLY_RUN_ROW_CAP), newest first. A capped
 * query drops the oldest rows, so the payload says so: `sprintRunsCapped` / `flyRunsCapped`, and the oldest date
 * kept (`sprintRunsFrom` / `flyRunsFrom`) only when capped. Snapshots freeze them like the rows.
 * Own file because the generate route allows 20 requests per window per process.
 */

// Set environment variables BEFORE any imports
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, reports, reportSnapshots, measurements, importBatches } from '@shared/schema';
import { eq } from 'drizzle-orm';
import bcrypt from 'bcrypt';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn()
}));

import { registerRoutes } from '../../packages/api/routes';
import { REPORT_FLY_RUN_ROW_CAP, REPORT_SPRINT_RUN_ROW_CAP } from '../../packages/api/services/report-sprint-runs';

let app: Express;
let testOrg: any;
let testCoach: any;
let testAthlete: any;
let coachAuthCookie: string;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
});

beforeEach(async () => {
  const stamp = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  [testOrg] = await db.insert(organizations).values({ name: `RunCaps Org ${stamp}`, isActive: true }).returning();
  [testCoach] = await db.insert(users).values({
    username: `runcapscoach_${stamp}`,
    emails: [`runcapscoach_${stamp}@test.com`],
    password: await bcrypt.hash('TestCoach123!', BCRYPT_SALT_ROUNDS),
    firstName: 'RunCaps',
    lastName: 'Coach',
    fullName: 'RunCaps Coach',
  }).returning();
  [testAthlete] = await db.insert(users).values({
    username: `runcapsathlete_${stamp}`,
    emails: [`runcapsathlete_${stamp}@test.com`],
    password: await bcrypt.hash('AthletePass123!', BCRYPT_SALT_ROUNDS),
    firstName: 'RunCaps',
    lastName: 'Athlete',
    fullName: 'RunCaps Athlete',
  }).returning();
  await db.insert(userOrganizations).values([
    { userId: testCoach.id, organizationId: testOrg.id, role: 'coach' },
    { userId: testAthlete.id, organizationId: testOrg.id, role: 'athlete' },
  ]);

  const coachLogin = await request(app).post('/api/auth/login').send({ username: testCoach.username, password: 'TestCoach123!' });
  coachAuthCookie = coachLogin.headers['set-cookie'][0];
});

afterEach(async () => {
  await db.delete(reports).where(eq(reports.organizationId, testOrg.id));
  await db.delete(importBatches).where(eq(importBatches.organizationId, testOrg.id));
  await db.delete(measurements).where(eq(measurements.userId, testAthlete.id));
  await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, testOrg.id));
  await db.delete(users).where(eq(users.id, testAthlete.id));
  await db.delete(users).where(eq(users.id, testCoach.id));
  await db.delete(organizations).where(eq(organizations.id, testOrg.id));
});

async function createIndividualReport(extraConfig: Record<string, any>) {
  const [report] = await db.insert(reports).values({
    name: 'Individual Run Caps Report',
    organizationId: testOrg.id,
    reportType: 'individual',
    config: {
      timeframe: { type: 'preset', preset: 'all_time' },
      metrics: ['FLY10_TIME'],
      ...extraConfig,
    },
    createdBy: testCoach.id,
  }).returning();
  return report;
}

async function generate(reportId: string) {
  return request(app)
    .post(`/api/reports/${reportId}/generate`)
    .set('Cookie', coachAuthCookie)
    .send({ athleteId: testAthlete.id });
}

const config = (charts: Record<string, boolean>, extra: Record<string, any> = {}) => ({
  charts,
  timeframe: { type: 'custom', customStart: '2026-03-01', customEnd: '2026-03-31' },
  ...extra,
});

/** `count` rows of `metric` on 2026-03-05, plus one older row on 2026-03-01 when `older` */
async function seedRows(metric: string, count: number, older: boolean) {
  const base = { userId: testAthlete.id, submittedBy: testCoach.id, age: 17, units: 's', organizationId: testOrg.id, isVerified: true, importSource: 'dashr_csv', metric };
  await db.insert(measurements).values([
    ...Array.from({ length: count }, () => ({ ...base, value: '1.500', date: '2026-03-05' })),
    ...(older ? [{ ...base, value: '1.111', date: '2026-03-01' }] : []),
  ]);
}

describe('POST /api/reports/:id/generate — run payload cap flags', () => {
  it('sprint: not capped at exactly the cap', async () => {
    await seedRows('DASH_40YD', REPORT_SPRINT_RUN_ROW_CAP, false);
    const response = await generate((await createIndividualReport(config({ sprintRuns: true }))).id);
    expect(response.status).toBe(200);
    expect(response.body.sprintRunMeasurements).toHaveLength(REPORT_SPRINT_RUN_ROW_CAP);
    expect(response.body.sprintRunsCapped).toBe(false);
    expect(response.body.sprintRunsFrom).toBeUndefined();
  });

  it('sprint: capped one row over the cap, with the oldest date kept', async () => {
    await seedRows('DASH_40YD', REPORT_SPRINT_RUN_ROW_CAP, true);
    const response = await generate((await createIndividualReport(config({ sprintRuns: true }))).id);
    expect(response.status).toBe(200);
    const rows = response.body.sprintRunMeasurements as Array<{ value: string }>;
    expect(rows).toHaveLength(REPORT_SPRINT_RUN_ROW_CAP);
    expect(rows.some(r => r.value === '1.111')).toBe(false);
    expect(response.body.sprintRunsCapped).toBe(true);
    expect(response.body.sprintRunsFrom).toBe('2026-03-05');
  });

  it('fly: not capped at exactly the cap', async () => {
    await seedRows('FLY10_TIME', REPORT_FLY_RUN_ROW_CAP, false);
    const response = await generate((await createIndividualReport(config({ flyRuns: true }))).id);
    expect(response.status).toBe(200);
    expect(response.body.flyRunMeasurements).toHaveLength(REPORT_FLY_RUN_ROW_CAP);
    expect(response.body.flyRunsCapped).toBe(false);
    expect(response.body.flyRunsFrom).toBeUndefined();
  });

  it('fly: capped one row over the cap, with the oldest date kept', async () => {
    await seedRows('FLY10_TIME', REPORT_FLY_RUN_ROW_CAP, true);
    const response = await generate((await createIndividualReport(config({ flyRuns: true }))).id);
    expect(response.status).toBe(200);
    expect(response.body.flyRunMeasurements).toHaveLength(REPORT_FLY_RUN_ROW_CAP);
    expect(response.body.flyRunsCapped).toBe(true);
    expect(response.body.flyRunsFrom).toBe('2026-03-05');
  });

  it('pins the oldest kept date when the kept rows span several dates (sprint and fly)', async () => {
    const base = { userId: testAthlete.id, submittedBy: testCoach.id, age: 17, units: 's', organizationId: testOrg.id, isVerified: true, importSource: 'dashr_csv' };
    for (const [metric, cap] of [['DASH_40YD', REPORT_SPRINT_RUN_ROW_CAP], ['FLY10_TIME', REPORT_FLY_RUN_ROW_CAP]] as const) {
      await db.insert(measurements).values([
        ...Array.from({ length: cap - 1 }, () => ({ ...base, metric, value: '1.500', date: '2026-03-05' })),
        { ...base, metric, value: '1.400', date: '2026-03-03' },
        { ...base, metric, value: '1.111', date: '2026-03-01' }, // cut
      ]);
    }
    const response = await generate((await createIndividualReport(config({ sprintRuns: true, flyRuns: true }))).id);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ sprintRunsCapped: true, sprintRunsFrom: '2026-03-03', flyRunsCapped: true, flyRunsFrom: '2026-03-03' });
  });

  it('sprint: the cap cuts at the same rows every time, keeping the rows of a run together (only the last run kept can be cut)', async () => {
    const base = { userId: testAthlete.id, submittedBy: testCoach.id, age: 17, units: 's', organizationId: testOrg.id, isVerified: true, importSource: 'dashr_csv' };
    const meta = (runId: string, split: boolean) => ({
      formula: split ? 'direct_import_split' : 'direct_import', sourceValues: {}, calculatedAt: '2026-03-10T00:00:00Z', runId,
      ...(split ? { parentMetric: 'DASH_40YD' } : {}), triggeredBy: { event: 'bulk_import' as const, userId: testCoach.id },
    });
    // CAP - 2 newer rows, then three 3-row runs on one older date, inserted out of order: the 2 slots left go to run-a
    await db.insert(measurements).values(Array.from({ length: REPORT_SPRINT_RUN_ROW_CAP - 2 }, () => ({ ...base, metric: 'DASH_40YD', value: '5.500', date: '2026-03-20' })));
    for (const runId of ['run-c', 'run-a', 'run-b']) {
      await db.insert(measurements).values([
        { ...base, metric: 'DASH_40YD', value: '5.400', date: '2026-03-10', importBatchId: 'b', calculationMetadata: meta(runId, false) },
        { ...base, metric: 'DASH_10YD', value: '1.900', date: '2026-03-10', importBatchId: 'b', calculationMetadata: meta(runId, true) },
        { ...base, metric: 'DASH_20YD', value: '3.200', date: '2026-03-10', importBatchId: 'b', calculationMetadata: meta(runId, true) },
      ]);
    }
    const report = await createIndividualReport(config({ sprintRuns: true }));
    const kept = async () => {
      const response = await generate(report.id);
      expect(response.status).toBe(200);
      return (response.body.sprintRunMeasurements as any[]).filter(r => r.date === '2026-03-10');
    };
    const first = await kept();
    expect(first).toHaveLength(2);
    expect(first.every(r => r.calculationMetadata?.runId === 'run-a')).toBe(true);
    expect(await kept()).toEqual(first);
  });

  it('has no flags when a section has no rows or is off', async () => {
    await seedRows('DASH_40YD', 1, false);
    const response = await generate((await createIndividualReport(config({ sprintRuns: false, flyRuns: true }))).id);
    expect(response.status).toBe(200);
    for (const key of ['sprintRunsCapped', 'sprintRunsFrom', 'flyRunsCapped', 'flyRunsFrom']) expect(response.body[key]).toBeUndefined();
  });

  it('freezes the flags into the snapshot and the public endpoint serves them', async () => {
    await seedRows('DASH_40YD', REPORT_SPRINT_RUN_ROW_CAP, true);
    await seedRows('FLY10_TIME', 1, false);
    const report = await createIndividualReport(config({ sprintRuns: true, flyRuns: true }, { athleteId: testAthlete.id }));

    const created = await request(app).post(`/api/reports/${report.id}/snapshots`).set('Cookie', coachAuthCookie).send({});
    expect(created.status).toBe(201);
    const [snapshot] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id));
    expect(snapshot.snapshotData).toMatchObject({ sprintRunsCapped: true, sprintRunsFrom: '2026-03-05', flyRunsCapped: false });
    expect('flyRunsFrom' in (snapshot.snapshotData as any)).toBe(false);

    const served = await request(app).get(`/api/public/reports/${snapshot.publicToken}`);
    expect(served.status).toBe(200);
    expect(served.body.snapshotData).toMatchObject({ sprintRunsCapped: true, sprintRunsFrom: '2026-03-05', flyRunsCapped: false });
  });
});
