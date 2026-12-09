/**
 * Integration tests for the report's flying runs payload (charts.flyRuns).
 *
 * generateIndividualReport (via POST /api/reports/:id/generate) adds `flyRunMeasurements`: the athlete's verified
 * fly rows (FLY10_TIME*, FLY10M_TIME, FLY20_TIME drills and Flying 20 split legs), not derived from dash gates,
 * of the report organization in the window, slimmed, under their own row cap. Snapshots freeze it and the public endpoint serves it.
 * Own file (not report-chart-selection) because the generate route allows 20 requests per window per process.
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
import { and, eq, sql } from 'drizzle-orm';
import bcrypt from 'bcrypt';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn()
}));

import { registerRoutes } from '../../packages/api/routes';
import { REPORT_FLY_RUN_ROW_CAP } from '../../packages/api/services/report-sprint-runs';
import { DeviceImportService } from '../../packages/api/services/device-import-service';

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
  [testOrg] = await db.insert(organizations).values({ name: `FlyRuns Org ${stamp}`, isActive: true }).returning();
  [testCoach] = await db.insert(users).values({
    username: `flyrunscoach_${stamp}`,
    emails: [`flyrunscoach_${stamp}@test.com`],
    password: await bcrypt.hash('TestCoach123!', BCRYPT_SALT_ROUNDS),
    firstName: 'FlyRuns',
    lastName: 'Coach',
    fullName: 'FlyRuns Coach',
  }).returning();
  [testAthlete] = await db.insert(users).values({
    username: `flyrunsathlete_${stamp}`,
    emails: [`flyrunsathlete_${stamp}@test.com`],
    password: await bcrypt.hash('AthletePass123!', BCRYPT_SALT_ROUNDS),
    firstName: 'FlyRuns',
    lastName: 'Athlete',
    fullName: 'FlyRuns Athlete',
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
    name: 'Individual Fly Runs Report',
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

describe('POST /api/reports/:id/generate — fly runs payload', () => {
  let otherOrgId: string | undefined;

  afterEach(async () => {
    if (otherOrgId) {
      await db.delete(measurements).where(eq(measurements.organizationId, otherOrgId));
      await db.delete(organizations).where(eq(organizations.id, otherOrgId));
      otherOrgId = undefined;
    }
  });

  async function seedFly(over: Partial<typeof measurements.$inferInsert> & { metric: string; value: string; date: string }) {
    const [row] = await db.insert(measurements).values({
      userId: testAthlete.id,
      submittedBy: testCoach.id,
      age: 17,
      units: 's',
      organizationId: testOrg.id,
      isVerified: true,
      importSource: 'dashr_csv', // a device fly unless the test says otherwise
      ...over,
    }).returning();
    return row;
  }

  const importMeta = (runId: string, extra: Record<string, unknown> = {}) => ({
    formula: 'direct_import',
    sourceValues: {},
    calculatedAt: '2026-03-10T00:00:00Z',
    runId,
    triggeredBy: { event: 'bulk_import' as const, userId: testCoach.id },
    ...extra,
  });

  const flyConfig = (extra: Record<string, any> = {}) => ({
    charts: { flyRuns: true },
    timeframe: { type: 'custom', customStart: '2026-03-01', customEnd: '2026-03-31' },
    ...extra,
  });

  it('returns verified fly rows of the report organization inside the window, slimmed', async () => {
    const device = { importBatchId: 'batch-1', importSource: 'dashr_csv', notes: 'Imported from secret-team-file.csv' };
    for (const metric of ['FLY10_TIME_RI5', 'FLY10_TIME_RI10', 'FLY10_TIME_RI15', 'FLY10_TIME_RI30', 'FLY10M_TIME']) {
      await seedFly({ metric, value: '1.200', date: '2026-03-10', ...device, calculationMetadata: importMeta(`run-${metric}`) });
    }
    await seedFly({ metric: 'FLY10_TIME', value: '1.120', date: '2026-03-10', ...device, calculationMetadata: importMeta('run-1') });
    await seedFly({ metric: 'FLY10_TIME', value: '1.150', date: '2026-03-11', importSource: null, notes: 'OCR Import - Raw: hamstring note' });
    // Excluded: derived from dash gates, unverified, a dash row, outside the window, another organization
    await seedFly({ metric: 'FLY10_TIME_RI10', value: '1.050', date: '2026-03-10', ...device, calculationMetadata: importMeta('run-d', { derivedFrom: 'DASH_30YD splits' }) });
    await seedFly({ metric: 'FLY10_TIME', value: '1.000', date: '2026-03-12', isVerified: false });
    await seedFly({ metric: 'DASH_40YD', value: '5.500', date: '2026-03-10' });
    await seedFly({ metric: 'FLY10_TIME', value: '1.010', date: '2026-02-10' });
    const [other] = await db.insert(organizations).values({ name: `ChartSel FlyOther ${Date.now()}`, isActive: true }).returning();
    otherOrgId = other.id;
    await seedFly({ metric: 'FLY10_TIME', value: '1.020', date: '2026-03-10', organizationId: other.id });

    const response = await generate((await createIndividualReport(flyConfig())).id);

    expect(response.status).toBe(200);
    const rows = response.body.flyRunMeasurements as any[];
    expect(rows.map(r => `${r.metric}:${r.value}`).sort()).toEqual([
      'FLY10M_TIME:1.200', 'FLY10_TIME:1.120', 'FLY10_TIME:1.150', 'FLY10_TIME_RI10:1.200',
      'FLY10_TIME_RI15:1.200', 'FLY10_TIME_RI30:1.200', 'FLY10_TIME_RI5:1.200',
    ]);
    expect(rows.find(r => r.value === '1.120')).toEqual({
      metric: 'FLY10_TIME', value: '1.120', date: '2026-03-10', isVerified: true, organizationId: testOrg.id,
      importBatchId: 'batch-1', runId: 'run-1', source: 'device', isSplit: false,
    });
    expect(rows.find(r => r.value === '1.150')).toMatchObject({ source: 'photo', runId: null, importBatchId: null });
    const body = JSON.stringify(rows);
    expect(body).not.toContain('secret-team-file');
    expect(body).not.toContain('hamstring');
    expect(body).not.toContain(testCoach.id);
    // The dash section is off: no dash rows ride along
    expect(response.body.sprintRunMeasurements).toBeUndefined();
  });

  it('carries a Flying 20 run as its FLY20_TIME drill plus its two split legs under one run id', async () => {
    const device = { importBatchId: 'batch-20', importSource: 'dashr_csv', notes: 'Imported from f.csv' };
    // As the import writes a DashR Flying 20 (Start 20, gate at 10): the drill row and two split rows of one run
    await seedFly({ metric: 'FLY20_TIME', value: '2.200', date: '2026-03-10', ...device, calculationMetadata: importMeta('fly20-run', { runIndex: 0, runAt: '2026-03-10T10:00:00' }) });
    for (const [metric, value] of [['FLY10_TIME', '1.120'], ['FLY10_TIME_RI30', '1.080']]) {
      await seedFly({
        metric, value, date: '2026-03-10', ...device, notes: 'Split from FLY20_TIME — imported from f.csv',
        calculationMetadata: importMeta('fly20-run', { formula: 'direct_import_split', parentMetric: 'FLY20_TIME', runIndex: 0 }),
      });
    }
    // Excluded: a FLY20_TIME derived from a 40 yd dash
    await seedFly({ metric: 'FLY20_TIME', value: '2.100', date: '2026-03-10', ...device, calculationMetadata: importMeta('dash-run', { derivedFrom: 'DASH_40YD splits' }) });
    // A #831 pair (two separate legs, own run ids, no FLY20_TIME) stays two ordinary single flies
    await seedFly({ metric: 'FLY10_TIME', value: '1.130', date: '2026-03-09', ...device, calculationMetadata: importMeta('old-leg-1', { runIndex: 0 }) });
    await seedFly({ metric: 'FLY10_TIME_RI30', value: '1.090', date: '2026-03-09', ...device, calculationMetadata: importMeta('old-leg-2', { runIndex: 0 }) });

    const response = await generate((await createIndividualReport(flyConfig())).id);

    expect(response.status).toBe(200);
    const rows = response.body.flyRunMeasurements as any[];
    expect(rows.filter(r => r.runId === 'fly20-run').map(r => `${r.metric}:${r.value}:${r.isSplit}`).sort()).toEqual([
      'FLY10_TIME:1.120:true', 'FLY10_TIME_RI30:1.080:true', 'FLY20_TIME:2.200:false',
    ]);
    expect(rows.some(r => r.value === '2.100')).toBe(false);
    expect(rows.filter(r => r.date === '2026-03-09').map(r => `${r.metric}:${r.runId}:${r.isSplit}`).sort()).toEqual([
      'FLY10_TIME:old-leg-1:false', 'FLY10_TIME_RI30:old-leg-2:false',
    ]);
    expect(JSON.stringify(rows)).not.toContain('Split from');
    expect(JSON.stringify(rows)).not.toContain('parentMetric');
  });

  it('carries a Flying 20 the importer wrote (drill + two split legs, one run) and none of a dash\'s derived flies', async () => {
    const HEADER =
      'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results';
    const csvRow = (cells: Record<number, string>) => Object.assign(new Array(57).fill(''), cells).join(',');
    const name = { 1: testAthlete.firstName, 3: testAthlete.lastName, 6: 'Imperial' };
    // Flying 20: Start 20, gate at 10 (Split Time 1 = 1.12), Final 2.2 at 20 yd
    const flying20 = csvRow({ ...name, 0: '03/10/2026 10:00:00', 4: 'Flying', 7: '20', 8: '1.12', 9: '10', 26: '2.2', 27: '20' });
    // 40 yd dash with gates at 10, 20, 30, 40: the import derives fly values from it (derivedFrom)
    const dash40 = csvRow({ ...name, 0: '03/10/2026 10:05:00', 4: 'Dash', 8: '1.7', 9: '10', 11: '2.9', 12: '20', 14: '3.95', 15: '30', 17: '5.0', 18: '40', 26: '5.0', 27: '40' });

    const importer = new DeviceImportService();
    const parsed = await importer.parseAndMatch(Buffer.from([HEADER, flying20, dash40].join('\n')), 'f.csv', 'dashr', testOrg.id, testCoach.id, undefined, '2026-03-10');
    await importer.commitBatch({
      batchId: parsed.batchId,
      duplicateStrategy: 'replace',
      addMissingEventMetrics: false,
      athletes: [{ csvName: `${testAthlete.firstName} ${testAthlete.lastName}`, matchedAthleteId: testAthlete.id, included: true }],
      committedBy: testCoach.id,
      organizationId: testOrg.id,
    });
    // The test means something only if the import did derive fly rows from the dash
    const derived = await db.select({ metric: measurements.metric }).from(measurements).where(and(
      eq(measurements.userId, testAthlete.id),
      sql`${measurements.calculationMetadata}->>'derivedFrom' IS NOT NULL`,
    ));
    expect(derived.some(d => d.metric.startsWith('FLY'))).toBe(true);

    const response = await generate((await createIndividualReport(flyConfig())).id);

    expect(response.status).toBe(200);
    const rows = response.body.flyRunMeasurements as any[];
    expect(rows.map(r => `${r.metric}:${r.value}:${r.isSplit}:${r.source}`).sort()).toEqual([
      'FLY10_TIME:1.120:true:device', 'FLY10_TIME_RI30:1.080:true:device', 'FLY20_TIME:2.200:false:device',
    ]);
    expect(new Set(rows.map(r => r.runId)).size).toBe(1);
    expect(rows[0].runId).toEqual(expect.any(String));
  });

  it('has its own cap (REPORT_FLY_RUN_ROW_CAP), keeps the newest, and leaves the dash rows alone', async () => {
    const base = { userId: testAthlete.id, submittedBy: testCoach.id, age: 17, units: 's', organizationId: testOrg.id, isVerified: true, importSource: 'dashr_csv', metric: 'FLY10_TIME' };
    const filler = Array.from({ length: REPORT_FLY_RUN_ROW_CAP }, (_, i) => ({
      ...base,
      value: '1.200',
      date: `2026-03-${String((i % 28) + 2).padStart(2, '0')}`,
    }));
    await db.insert(measurements).values([
      { ...base, value: '1.111', date: '2026-03-01' }, // oldest: must be dropped
      ...filler,
      { ...base, value: '1.999', date: '2026-03-31' }, // newest: must be kept
    ]);
    await seedFly({ metric: 'DASH_40YD', value: '5.500', date: '2026-03-01' });

    const response = await generate((await createIndividualReport(flyConfig({ charts: { flyRuns: true, sprintRuns: true } }))).id);

    expect(response.status).toBe(200);
    const rows = response.body.flyRunMeasurements as Array<{ value: string }>;
    expect(rows).toHaveLength(REPORT_FLY_RUN_ROW_CAP);
    expect(rows.some(r => r.value === '1.999')).toBe(true);
    expect(rows.some(r => r.value === '1.111')).toBe(false);
    expect(response.body.sprintRunMeasurements.map((r: any) => r.metric)).toEqual(['DASH_40YD']);
  });

  it('orders by date then run id, so the cap cuts at a predictable row (cutting inside a Flying 20 run is intended)', async () => {
    const base = { userId: testAthlete.id, submittedBy: testCoach.id, age: 17, units: 's', organizationId: testOrg.id, isVerified: true, importSource: 'dashr_csv' };
    // CAP - 2 newer rows, then two Flying 20 runs (3 rows each) on one older date: the two slots left go to the run
    // that sorts first, whatever the insert order. That run is served with a row missing: intended, readers cope.
    const filler = Array.from({ length: REPORT_FLY_RUN_ROW_CAP - 2 }, () => ({ ...base, metric: 'FLY10_TIME_RI10', value: '1.200', date: '2026-03-20' }));
    await db.insert(measurements).values(filler);
    for (const runId of ['run-b', 'run-a']) {
      await seedFly({ metric: 'FLY20_TIME', value: '2.200', date: '2026-03-10', importBatchId: 'b', calculationMetadata: importMeta(runId) });
      for (const metric of ['FLY10_TIME', 'FLY10_TIME_RI30']) {
        await seedFly({ metric, value: '1.100', date: '2026-03-10', importBatchId: 'b', calculationMetadata: importMeta(runId, { formula: 'direct_import_split', parentMetric: 'FLY20_TIME' }) });
      }
    }

    const response = await generate((await createIndividualReport(flyConfig())).id);

    expect(response.status).toBe(200);
    const kept = (response.body.flyRunMeasurements as any[]).filter(r => r.date === '2026-03-10');
    expect(kept).toHaveLength(2);
    expect(kept.every(r => r.runId === 'run-a')).toBe(true);
  });

  it('pins the accepted legacy limit: a device fly with no derivedFrom marker is served as a standalone fly', async () => {
    // Dash-derived flies imported before #791 look exactly like this (direct_import, no derivedFrom); the owner
    // accepted the double count, so the payload must keep including them
    await seedFly({
      metric: 'FLY10_TIME_RI10', value: '1.050', date: '2026-03-10', importSource: 'dashr_csv', importBatchId: 'legacy-batch',
      calculationMetadata: importMeta('legacy-run'),
    });

    const response = await generate((await createIndividualReport(flyConfig())).id);

    expect(response.status).toBe(200);
    expect(response.body.flyRunMeasurements).toEqual([
      expect.objectContaining({ metric: 'FLY10_TIME_RI10', value: '1.050', runId: 'legacy-run', source: 'device' }),
    ]);
  });

  it('is absent when the section is off, for a legacy report, and when there are no flies', async () => {
    await seedFly({ metric: 'FLY10_TIME', value: '1.120', date: '2026-03-10' });

    const off = await generate((await createIndividualReport(flyConfig({ charts: { flyRuns: false, sprintRuns: true } }))).id);
    expect(off.body.flyRunMeasurements).toBeUndefined();

    const legacy = await generate((await createIndividualReport({ timeframe: flyConfig().timeframe })).id);
    expect(legacy.body.flyRunMeasurements).toBeUndefined();

    const empty = await generate((await createIndividualReport(flyConfig({ timeframe: { type: 'custom', customStart: '2025-01-01', customEnd: '2025-01-31' } }))).id);
    expect(empty.status).toBe(200);
    expect(empty.body.flyRunMeasurements).toBeUndefined();
  });

  it('keeps only rows of the report event when the report has an event', async () => {
    await seedFly({ metric: 'FLY10_TIME', value: '1.100', date: '2026-03-10', eventId: 'event-a' });
    await seedFly({ metric: 'FLY10_TIME', value: '1.200', date: '2026-03-11', eventId: 'event-b' });

    const response = await generate((await createIndividualReport(flyConfig({ eventId: 'event-a' }))).id);

    expect(response.status).toBe(200);
    expect((response.body.flyRunMeasurements as any[]).map(r => r.value)).toEqual(['1.100']);
  });

  it('is frozen into the snapshot and served by the public snapshot endpoint', async () => {
    await seedFly({ metric: 'FLY10_TIME', value: '1.120', date: '2026-03-10', notes: 'felt quick' });
    const report = await createIndividualReport(flyConfig({ athleteId: testAthlete.id }));

    const created = await request(app).post(`/api/reports/${report.id}/snapshots`).set('Cookie', coachAuthCookie).send({});
    expect(created.status).toBe(201);
    const [snapshot] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id));
    expect((snapshot.snapshotData as any).flyRunMeasurements).toEqual([
      { metric: 'FLY10_TIME', value: '1.120', date: '2026-03-10', isVerified: true, organizationId: testOrg.id, importBatchId: null, runId: null, source: 'device', isSplit: false },
    ]);

    const served = await request(app).get(`/api/public/reports/${snapshot.publicToken}`);
    expect(served.status).toBe(200);
    expect(served.body.snapshotData.flyRunMeasurements).toHaveLength(1);
    expect(JSON.stringify(served.body)).not.toContain('felt quick');
  });

  it('counts typed-in (manual) flies: payload and snapshot carry them with device and photo flies', async () => {
    await seedFly({ metric: 'FLY10_TIME', value: '1.100', date: '2026-03-10' });
    await seedFly({ metric: 'FLY10_TIME', value: '1.200', date: '2026-03-10', importSource: null, notes: 'OCR Import - Raw: 1.20 (Confidence: 90%)' });
    await seedFly({ metric: 'FLY10_TIME', value: '1.300', date: '2026-03-10', importSource: null, notes: 'hand timed' });
    await seedFly({ metric: 'FLY10_TIME', value: '1.400', date: '2026-03-10', importSource: null });
    const report = await createIndividualReport(flyConfig({ athleteId: testAthlete.id }));

    const created = await request(app).post(`/api/reports/${report.id}/snapshots`).set('Cookie', coachAuthCookie).send({});
    expect(created.status).toBe(201);
    const [snapshot] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id));
    const frozen = (snapshot.snapshotData as any).flyRunMeasurements as any[];
    expect(frozen.map(r => `${r.value}:${r.source}`).sort()).toEqual(['1.100:device', '1.200:photo', '1.300:manual', '1.400:manual']);
    expect(JSON.stringify(frozen)).not.toContain('hand timed');

    const served = await request(app).get(`/api/public/reports/${snapshot.publicToken}`);
    expect(served.status).toBe(200);
    expect((served.body.snapshotData.flyRunMeasurements as any[]).filter(r => r.source === 'manual')).toHaveLength(2);
  });

  it('carries the payload when the only flies are manual', async () => {
    await seedFly({ metric: 'FLY10_TIME', value: '1.300', date: '2026-03-10', importSource: null });

    const response = await generate((await createIndividualReport(flyConfig())).id);

    expect(response.status).toBe(200);
    expect(response.body.flyRunMeasurements).toEqual([
      expect.objectContaining({ metric: 'FLY10_TIME', value: '1.300', source: 'manual', runId: null }),
    ]);
  });

  it('serves an old snapshot without the field', async () => {
    const report = await createIndividualReport(flyConfig({ athleteId: testAthlete.id }));
    const created = await request(app).post(`/api/reports/${report.id}/snapshots`).set('Cookie', coachAuthCookie).send({});
    expect(created.status).toBe(201);
    const [snapshot] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id));
    expect('flyRunMeasurements' in (snapshot.snapshotData as any)).toBe(false);

    const served = await request(app).get(`/api/public/reports/${snapshot.publicToken}`);
    expect(served.status).toBe(200);
    expect(served.body.snapshotData.flyRunMeasurements).toBeUndefined();
  });
});
