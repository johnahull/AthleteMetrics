/**
 * Integration tests: compare runs across athletes (AM-FEAT-040).
 *
 * Coach / org admin of the organization in the path (or a site admin) only; rows are that organization's verified
 * runs of its current athletes. The role is never the session role.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express, { type Express } from 'express';
import { db } from '../../packages/api/db';
import { measurements, teams, userTeams } from '@shared/schema';
import { testFixtures } from '../helpers/fixtures';
import { registerRoutes } from '../../packages/api/routes';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

const PREFIX = 'rcmp_';
let app: Express;
const fx = testFixtures(PREFIX, () => app);
let orgA: string;
let orgB: string;
const u: Record<string, any> = {};

const today = new Date().toISOString().slice(0, 10);
const longAgo = `${new Date().getUTCFullYear() - 3}-01-15`;

const addRow = (athlete: any, organizationId: string | null, metric: string, value: string, extra: Record<string, unknown> = {}) =>
  db.insert(measurements).values({
    userId: athlete.id, submittedBy: u.coach.id, organizationId, metric, value, units: 's', date: today, age: 15,
    isVerified: true, ...extra,
  } as any);

const url = (org: string, ids: string[]) => `/api/organizations/${org}/run-comparison?athleteIds=${ids.join(',')}`;
const get = (who: any, org: string, ids: string[]) => fx.send(who, 'get', url(org, ids));

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  orgA = await fx.mkOrg('a');
  orgB = await fx.mkOrg('b');
  u.coach = await fx.mkUser('coach', { [orgA]: 'coach' });
  u.orgAdmin = await fx.mkUser('orgadmin', { [orgA]: 'org_admin' });
  u.siteAdmin = await fx.mkUser('site', {}, { isSiteAdmin: true });
  u.coachB = await fx.mkUser('coachb', { [orgB]: 'coach' });
  // Athlete in A, coach elsewhere: the session role (first organization by name) says nothing about A
  u.mixed = await fx.mkUser('mixed', { [orgB]: 'coach', [orgA]: 'athlete' });
  u.parent = await fx.mkUser('parent');
  u.one = await fx.mkUser('one', { [orgA]: 'athlete' }, { gender: 'Female', birthDate: '2011-03-01' });
  u.two = await fx.mkUser('two', { [orgA]: 'athlete' });
  u.other = await fx.mkUser('other', { [orgB]: 'athlete' });
  u.departed = await fx.mkUser('departed', {});
  u.deleted = await fx.mkUser('deleted', { [orgA]: 'athlete' }, { deletedAt: new Date() });

  const device = { importSource: 'dashr', calculationMetadata: { formula: 'direct_import', runId: `${PREFIX}run1`, runIndex: 2, runAt: `${today}T10:00:00` } };
  await addRow(u.one, orgA, 'DASH_40YD', '5.020', { ...device, notes: 'Imported from secret-file.csv' });
  await addRow(u.one, orgA, 'DASH_10YD', '1.780', { ...device, calculationMetadata: { ...device.calculationMetadata, formula: 'direct_import_split', parentMetric: 'DASH_40YD' } });
  await addRow(u.one, orgA, 'FLY10_TIME', '1.020', { importSource: 'mcp' });
  await addRow(u.one, orgA, 'DASH_40YD', '4.001', { isVerified: false });
  await addRow(u.one, orgA, 'FLY10_TIME', '0.500', { calculationMetadata: { derivedFrom: 'DASH_40YD' } });
  await addRow(u.one, orgA, 'VERTICAL_JUMP', '20.000');
  await addRow(u.one, orgA, 'DASH_40YD', '4.002', { date: longAgo });
  await addRow(u.one, orgB, 'DASH_40YD', '4.003');
  await addRow(u.one, null, 'DASH_40YD', '4.004');
  await addRow(u.two, orgA, 'DASH_40YD', '5.200', { notes: 'OCR Import: private words' });
  await addRow(u.other, orgB, 'DASH_40YD', '4.900');
  await addRow(u.departed, orgA, 'DASH_40YD', '4.800');
  await addRow(u.deleted, orgA, 'DASH_40YD', '4.700');
}, 60000);

afterAll(() => fx.purge());

describe('GET /api/organizations/:organizationId/run-comparison', () => {
  it('lets a site admin read an organization they do not belong to', async () => {
    expect((await get(u.siteAdmin, orgA, [u.one.id])).status).toBe(200);
  });

  it('refuses everyone but coaches and org admins of that organization', async () => {
    for (const who of [u.one, u.parent, u.coachB, u.mixed]) {
      expect((await get(who, orgA, [u.one.id])).status).toBe(403);
    }
    for (const who of [u.coach, u.orgAdmin]) {
      expect((await get(who, orgA, [u.one.id])).status).toBe(200);
    }
  });

  it('returns only this organization\'s verified, recent, measured runs', async () => {
    const res = await get(u.coach, orgA, [u.one.id]);
    const [athlete] = res.body.athletes;
    expect(athlete).toMatchObject({ id: u.one.id, name: 'Test one', gender: 'Female' });
    expect(athlete.rows.map((r: any) => `${r.metric} ${r.value}`).sort()).toEqual(
      ['DASH_10YD 1.780', 'DASH_40YD 5.020', 'FLY10_TIME 1.020'],
    );
  });

  it('marks only device imports as device, keeps run order, and drops notes and file names', async () => {
    const res = await get(u.coach, orgA, [u.one.id, u.two.id]);
    const rows = res.body.athletes.flatMap((a: any) => a.rows);
    const dash = rows.find((r: any) => r.value === '5.020');
    expect(dash).toMatchObject({ source: 'device', runIndex: 2, runAt: `${today}T10:00:00`, age: 15 });
    expect(rows.find((r: any) => r.value === '1.020').source).toBe('manual'); // MCP entry
    expect(rows.find((r: any) => r.value === '5.200').source).toBe('photo');
    expect(JSON.stringify(res.body)).not.toMatch(/secret-file|private words/);
  });

  it('leaves out athletes who are not current athletes of the organization', async () => {
    const res = await get(u.coach, orgA, [u.two.id, u.other.id, u.departed.id, u.deleted.id, u.coach.id]);
    expect(res.body.athletes.map((a: any) => a.id)).toEqual([u.two.id]);
  });

  it('answers 400 for no athlete or more than six', async () => {
    expect((await fx.send(u.coach, 'get', `/api/organizations/${orgA}/run-comparison`)).status).toBe(400);
    const seven = Array.from({ length: 7 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
    expect((await get(u.coach, orgA, seven)).status).toBe(400);
  });

  it('caps the rows per athlete and drops the cut date whole', async () => {
    const many = await fx.mkUser('many', { [orgA]: 'athlete' });
    const older = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const rows = (n: number, date: string) => Array.from({ length: n }, () => ({
      userId: many.id, submittedBy: u.coach.id, organizationId: orgA, metric: 'DASH_40YD', value: '5.000', units: 's', date, age: 15, isVerified: true,
    }));
    await db.insert(measurements).values([...rows(1500, today), ...rows(600, older)] as any);
    const [athlete] = (await get(u.coach, orgA, [many.id, u.two.id])).body.athletes.filter((a: any) => a.id === many.id);
    expect(athlete.rows).toHaveLength(1500);
    expect(athlete.cappedFrom).toBe(today);
  });

  it('keeps rows when one date alone is over the cap, without a half run', async () => {
    const bulk = await fx.mkUser('bulk', { [orgA]: 'athlete' });
    const rows = Array.from({ length: 2100 }, (_, i) => ({
      userId: bulk.id, submittedBy: u.coach.id, organizationId: orgA, metric: 'DASH_40YD', value: '5.000', units: 's', date: today, age: 15,
      isVerified: true, calculationMetadata: { runId: `run-${String(Math.floor(i / 3)).padStart(4, '0')}` },
    }));
    await db.insert(measurements).values(rows as any);
    const athlete = (await get(u.coach, orgA, [bulk.id])).body.athletes[0];
    expect(athlete.rows).toHaveLength(1998);
    expect(athlete.cappedFrom).toBe(today);
  });
});

describe('GET /api/organizations/:organizationId/run-comparison/fly', () => {
  const fly = (who: any, query = '') => fx.send(who, 'get', `/api/organizations/${orgA}/run-comparison/fly${query}`);

  it('refuses athletes and coaches of another organization', async () => {
    for (const who of [u.one, u.coachB, u.mixed, u.parent]) expect((await fly(who)).status).toBe(403);
  });

  it('shows one day of measured flies of current athletes', async () => {
    const res = await fly(u.coach);
    expect(res.status).toBe(200);
    expect(res.body.date).toBe(today);
    expect(res.body.athletes.map((a: any) => [a.id, a.rows.map((r: any) => r.value)])).toEqual([[u.one.id, ['1.020']]]);
  });

  it('answers 400 for a date that is not on the calendar, not another day', async () => {
    expect((await fly(u.coach, '?date=2026-02-31')).status).toBe(400);
  });

  it('lists only the days of the unit asked for', async () => {
    expect((await fly(u.coach, '?unit=M')).body).toEqual({ dates: [], date: null, athletes: [] });
    expect((await fly(u.coach, '?unit=furlong')).status).toBe(400);
  });

  it('keeps to a team, and a team of nobody shows nothing', async () => {
    const [team] = await db.insert(teams).values({ name: `${PREFIX}team`, organizationId: orgA } as any).returning();
    expect((await fly(u.coach, `?teamId=${team.id}`)).body).toEqual({ dates: [], date: null, athletes: [] });
    await db.insert(userTeams).values({ userId: u.one.id, teamId: team.id } as any);
    expect((await fly(u.coach, `?teamId=${team.id}`)).body.athletes.map((a: any) => a.id)).toEqual([u.one.id]);
  });
});

describe('GET /api/organizations/:organizationId/run-comparison/scatter', () => {
  it('keeps only the picked team', async () => {
    const [team] = await db.insert(teams).values({ name: `${fx.PREFIX ?? 'rc'}-scatter-${Date.now()}`, organizationId: orgA } as any).returning();
    const res = await fx.send(u.coach, 'get', `/api/organizations/${orgA}/run-comparison/scatter?teamId=${team.id}`);
    expect(res.status).toBe(200);
    expect(res.body.points).toEqual([]);
  });

  const scatter = (who: any, query = '') => fx.send(who, 'get', `/api/organizations/${orgA}/run-comparison/scatter${query}`);

  it('does not name a player who has left the team', async () => {
    const [team] = await db.insert(teams).values({ name: `${PREFIX}left`, organizationId: orgA } as any).returning();
    await db.insert(userTeams).values({ userId: u.two.id, teamId: team.id, leftAt: new Date(Date.now() - 86400000) } as any);
    expect((await scatter(u.coach, `?teamId=${team.id}`)).body.missing).toEqual([]);
  });

  it('refuses athletes and coaches of another organization', async () => {
    for (const who of [u.one, u.coachB, u.mixed, u.parent]) expect((await scatter(who)).status).toBe(403);
  });

  it('pairs a 0–10 with a fly within 30 days and says who has neither', async () => {
    const late = await fx.mkUser('late', { [orgA]: 'athlete' });
    const old = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
    await addRow(late, orgA, 'DASH_10YD', '1.700', { date: old });
    await addRow(late, orgA, 'FLY10_TIME', '1.000');
    const res = await scatter(u.coach);
    expect(res.status).toBe(200);
    // u.one: a timed 0–10 and an agent-entered fly, today
    expect(res.body.points).toEqual([expect.objectContaining({ id: u.one.id, ten: 1.78, fly: 1.02, typed: true })]);
    expect(res.body.missing).toContainEqual({ name: late.fullName, reason: 'tests more than 30 days apart' });
    expect(res.body.missing).toContainEqual({ name: u.two.fullName, reason: 'no 0–10 or fly' });
    expect(res.body.missing.map((m: any) => m.name)).not.toContain(u.departed.fullName);
    expect((await scatter(u.coach, '?runIn=10')).status).toBe(400);
  });
});
