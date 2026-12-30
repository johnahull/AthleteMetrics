/**
 * Reports and benchmark analytics read verified measurements only: every number, peer group and trend point.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn(), serveStatic: vi.fn() }));

import { db } from '../../packages/api/db';
import {
  customBenchmarks, events, measurements, organizationBenchmarks, organizations, reports, reportSnapshots, siteMetrics,
  sprintFvProfiles, teams, userOrganizations, users, userTeams,
} from '@shared/schema';
import { ReportService } from '../../packages/api/services/report-service';
import { BenchmarkAnalyticsService } from '../../packages/api/services/benchmark-analytics-service';
import { generatePDF } from '../../packages/api/routes/report-routes';
import * as fvFlag from '../../packages/api/middleware/require-sprint-fv-enabled';

const reportService = new ReportService();
const analytics = new BenchmarkAnalyticsService();
const stamp = `verifiedonly_${Date.now()}`;
const createdMetrics: string[] = [];

let orgId: string;
let teamId: string;
let eventId: string;
let benchmarkId: string;
let coach: string;
let athlete: string;
let peer: string;
let unverifiedOnly: string;

async function mkUser(name: string, role: 'coach' | 'athlete') {
  const [u] = await db.insert(users).values({
    username: `${stamp}_${name}`, emails: [`${stamp}_${name}@test.com`], password: 'x',
    firstName: name, lastName: 'Test', fullName: `${name} Test`, birthDate: '2000-01-15', gender: 'Male',
  }).returning();
  await db.insert(userOrganizations).values({ userId: u.id, organizationId: orgId, role });
  if (role === 'athlete') await db.insert(userTeams).values({ userId: u.id, teamId, isActive: true });
  return u.id;
}

const measure = (userId: string, metric: string, date: string, value: string, isVerified: boolean) =>
  db.insert(measurements).values({
    userId, metric, date, value, isVerified, submittedBy: coach, organizationId: orgId, teamId, eventId, age: 24, units: 'in',
  }).returning().then(([row]) => row);

async function mkReport(reportType: 'individual' | 'team', extra: Record<string, unknown> = {}) {
  const [r] = await db.insert(reports).values({
    name: stamp, organizationId: orgId, reportType, createdBy: coach,
    config: {
      timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['VERTICAL_JUMP', 'RSI'], athleteId: athlete, ...extra,
    } as any,
  }).returning();
  return r;
}

beforeAll(async () => {
  for (const [code, label] of [['VERTICAL_JUMP', 'Vertical Jump'], ['RSI', 'RSI']]) {
    const inserted = await db.insert(siteMetrics).values({
      code, label, category: 'power', unit: 'in', metricType: 'higher_is_better', isActive: true,
    } as any).onConflictDoNothing().returning();
    if (inserted.length) createdMetrics.push(code);
  }
  [{ id: orgId }] = await db.insert(organizations).values({ name: stamp, isActive: true }).returning();
  [{ id: teamId }] = await db.insert(teams).values({ name: stamp, organizationId: orgId }).returning();
  coach = await mkUser('coach', 'coach');
  athlete = await mkUser('athlete', 'athlete');
  peer = await mkUser('peer', 'athlete');
  unverifiedOnly = await mkUser('unverified', 'athlete');
  [{ id: eventId }] = await db.insert(events).values({
    organizationId: orgId, name: stamp, startDate: new Date('2024-02-15T00:00:00Z'),
  }).returning();
  const [b] = await db.insert(customBenchmarks).values({
    organizationId: orgId, name: stamp, metricCode: 'VERTICAL_JUMP', benchmarkValue: '30', comparisonOperator: 'gte',
    createdBy: coach,
  } as any).returning();
  benchmarkId = b.id;
  await db.insert(organizationBenchmarks).values({
    organizationId: orgId, benchmarkId, benchmarkType: 'custom', isEnabled: true, enabledBy: coach,
  } as any);
});

beforeEach(async () => {
  await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.organizationId, orgId));
  await db.delete(measurements).where(eq(measurements.organizationId, orgId));
  await measure(athlete, 'VERTICAL_JUMP', '2024-01-15', '24', true);
  await measure(athlete, 'VERTICAL_JUMP', '2024-02-15', '26', true);
  await measure(athlete, 'VERTICAL_JUMP', '2024-03-15', '40', false);
  await measure(athlete, 'RSI', '2024-03-15', '3', false);
  await measure(peer, 'VERTICAL_JUMP', '2024-02-15', '20', true);
  await measure(peer, 'VERTICAL_JUMP', '2024-03-15', '45', false);
  await measure(unverifiedOnly, 'VERTICAL_JUMP', '2024-02-15', '50', false);
});

afterAll(async () => {
  const ids = [coach, athlete, peer, unverifiedOnly];
  await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.organizationId, orgId));
  await db.delete(reports).where(eq(reports.organizationId, orgId));
  await db.delete(measurements).where(eq(measurements.organizationId, orgId));
  await db.delete(organizationBenchmarks).where(eq(organizationBenchmarks.organizationId, orgId));
  await db.delete(customBenchmarks).where(eq(customBenchmarks.id, benchmarkId));
  await db.delete(events).where(eq(events.id, eventId));
  await db.delete(userTeams).where(inArray(userTeams.userId, ids));
  await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, orgId));
  await db.delete(teams).where(eq(teams.id, teamId));
  await db.delete(users).where(inArray(users.id, ids));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  if (createdMetrics.length) await db.delete(siteMetrics).where(inArray(siteMetrics.code, createdMetrics));
});

describe('individual report', () => {
  it('takes bests, averages, percentiles, trends and the event count from verified results', async () => {
    const report = await mkReport('individual', {
      eventId, includeEventPercentiles: true, charts: { trends: true, distribution: true },
    });
    const data = await reportService.generateIndividualReport(report.id, coach, athlete);

    expect(data.athlete.measurements).toEqual({ VERTICAL_JUMP: 26 });
    expect(data.athlete.teamAverages?.VERTICAL_JUMP).toBe(23); // (26 + 20) / 2
    expect(data.athlete.percentiles.VERTICAL_JUMP).toBe(100);
    expect(data.athlete.eventPercentiles?.VERTICAL_JUMP).toBe(100);
    expect(data.trends?.VERTICAL_JUMP.series.map((p) => p.value)).toEqual([24, 26]);
    expect(Number(data.eventContext?.participantCount)).toBe(2);
  });

  it('names the metrics without a verified result, also in the PDF', async () => {
    const report = await mkReport('individual');
    const data = await reportService.generateIndividualReport(report.id, coach, athlete);
    expect(data.metricsWithoutResults).toEqual(['RSI']);

    const pdf = (await generatePDF(report, data)).output();
    expect(pdf).toContain(`No verified results for: ${data.metricLabels.RSI}`);
  });

  it('gives an athlete with only unverified results an empty report and a PDF', async () => {
    const report = await mkReport('individual', { athleteId: unverifiedOnly });
    const data = await reportService.generateIndividualReport(report.id, coach, unverifiedOnly);
    expect(data.athlete.measurements).toEqual({});
    expect(data.metricsWithoutResults).toEqual(['VERTICAL_JUMP', 'RSI']);
    expect((await generatePDF(report, data)).output()).toContain('No verified results for:');
  });

  it('result notes see verified results only', async () => {
    const report = await mkReport('individual');
    expect((await reportService.getCurrentResultNotes(report.id, coach, athlete)).resultCodes).toEqual(['VERTICAL_JUMP']);
  });

  const fvProfileRow = (date: string, sourceMeasurementIds: string[], weightMeasurementId?: string) => ({
    userId: athlete, submittedBy: coach, organizationId: orgId, date, bodyMassKg: '70', distanceUnit: 'yards',
    splitTimesJson: { '10': 1.8 }, sourceMeasurementIds, weightMeasurementId,
  });

  async function fvReport() {
    const flag = vi.spyOn(fvFlag, 'checkSprintFvEnabled').mockResolvedValue({ enabled: true });
    const report = await mkReport('individual', { charts: { fvProfile: true } });
    const data = await reportService.generateIndividualReport(report.id, coach, athlete);
    flag.mockRestore();
    return { report, data };
  }

  it('keeps a force-velocity profile only if every source exists and is verified', async () => {
    const good = await measure(athlete, 'DASH_10YD', '2024-01-15', '1.8', true);
    const bad = await measure(athlete, 'DASH_10YD', '2024-03-15', '1.5', false);
    const gone = await measure(athlete, 'DASH_10YD', '2024-04-15', '1.4', false);
    await db.delete(measurements).where(eq(measurements.id, gone.id));
    await db.insert(sprintFvProfiles).values([
      fvProfileRow('2024-01-15', [good.id]),
      fvProfileRow('2024-03-15', [bad.id]),
      fvProfileRow('2024-04-15', [good.id, gone.id]),
      fvProfileRow('2024-05-15', [good.id], gone.id),
      fvProfileRow('2024-06-15', [good.id], bad.id),
    ]);
    const { data } = await fvReport();
    expect(data.fvProfile?.date).toBe('2024-01-15');
    expect(data.fvProfileUnverified).toBeUndefined();
  });

  it('says so, also in the PDF, when every force-velocity profile was filtered out', async () => {
    const bad = await measure(athlete, 'DASH_10YD', '2024-03-15', '1.5', false);
    await db.insert(sprintFvProfiles).values([fvProfileRow('2024-03-15', [bad.id])]);
    const { report, data } = await fvReport();
    expect(data.fvProfile).toBeUndefined();
    expect(data.fvProfileUnverified).toBe(true);
    expect((await generatePDF(report, data)).output()).toContain('No force-velocity profile from verified results');
  });

  it('says nothing about force-velocity when there is no profile at all', async () => {
    expect((await fvReport()).data.fvProfileUnverified).toBeUndefined();
  });

  it('finds a verified profile older than 50 unverified ones', async () => {
    const good = await measure(athlete, 'DASH_10YD', '2024-01-15', '1.8', true);
    const bad = await measure(athlete, 'DASH_10YD', '2024-03-15', '1.5', false);
    await db.insert(sprintFvProfiles).values([
      fvProfileRow('2024-01-15', [good.id]),
      ...Array.from({ length: 51 }, () => fvProfileRow('2024-03-15', [bad.id])),
    ]);
    expect((await fvReport()).data.fvProfile?.date).toBe('2024-01-15');
  });
});

describe('team report', () => {
  it('covers only athletes and values with verified results', async () => {
    const report = await mkReport('team', { charts: { trends: true } });
    const data = await reportService.generateTeamReport(report.id, coach);

    expect(data.athleteRankings.map((a) => a.userId).sort()).toEqual([athlete, peer].sort());
    expect(data.teamStatistics).toHaveLength(1);
    expect(data.teamStatistics[0]).toMatchObject({ metric: 'VERTICAL_JUMP', average: 23, max: 26 });
    expect(data.metricsWithoutResults).toEqual(['RSI']);
    expect((await generatePDF(report, data)).output()).toContain('No verified results for:');
    expect((await reportService.getTeamReportAthleteIds(report)).sort()).toEqual([athlete, peer].sort());
  });
});

describe('public snapshots', () => {
  it('a new link holds verified results; one frozen earlier is served as it was', async () => {
    const report = await mkReport('individual');
    const snapshot = await reportService.createSnapshot(report.id, coach);
    expect((snapshot.snapshotData as any).athlete.measurements).toEqual({ VERTICAL_JUMP: 26 });

    // As frozen before this rule: holds an unverified value and no metricsWithoutResults
    const { metricsWithoutResults: _new, ...old } = snapshot.snapshotData as any;
    old.athlete = { ...old.athlete, measurements: { VERTICAL_JUMP: 40 } };
    await db.update(reportSnapshots).set({ snapshotData: old }).where(eq(reportSnapshots.id, snapshot.id));
    const served = await reportService.getPublicSnapshot(snapshot.publicToken);
    expect(served?.snapshotData).toEqual(old);
    expect((await generatePDF(report, served!.snapshotData)).output()).not.toContain('No verified results');
  });
});

describe('benchmark analytics', () => {
  it('ignores unverified results in the aggregation, the progress and the status lists', async () => {
    const [agg] = await analytics.getTeamBenchmarkAggregation(orgId, { benchmarkIds: [benchmarkId] });
    expect(agg).toMatchObject({ athletesMet: 0, athletesNoData: 1 });

    expect(await analytics.getAthletesByBenchmarkStatus(orgId, benchmarkId, 'met')).toEqual([]);
    expect(await analytics.getAthletesByBenchmarkStatus(orgId, benchmarkId, 'no_data')).toEqual([unverifiedOnly]);

    const progress = await analytics.getBenchmarkProgressOverTime(orgId, benchmarkId, {
      startDate: new Date('2024-01-01'), endDate: new Date('2024-04-15'), interval: 'week',
    });
    expect(progress.snapshots.length).toBeGreaterThan(0);
    expect(progress.snapshots.every((s) => s.athletesMet === 0)).toBe(true);
  });
});
