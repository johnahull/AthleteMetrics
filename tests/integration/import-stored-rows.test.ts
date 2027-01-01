/**
 * What the CSV and photo imports store, and what they do not trigger. Written against the storage writer that
 * MeasurementService replaced, so an import row keeps its team, season, organization, unit and value as before.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import crypto from 'crypto';
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { db } from '../../packages/api/db';
import { measurements, organizations, siteMetrics, teams, userOrganizations, userTeams, users } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));
vi.mock('../../packages/api/ocr/ocr-service', () => ({ ocrService: { extractTextFromImage: vi.fn() } }));
vi.mock('../../packages/api/services/measurement-notification-service', () => ({
  notifyNewMeasurement: vi.fn().mockResolvedValue(undefined),
}));

import { registerRoutes } from '../../packages/api/routes';
import { ocrService } from '../../packages/api/ocr/ocr-service';
import { AchievementService } from '../../packages/api/services/achievement-service';
import { notifyNewMeasurement } from '../../packages/api/services/measurement-notification-service';

const tag = crypto.randomBytes(4).toString('hex');
const PREFIX = `improws_${tag}_`;
const PASSWORD = 'ImportRows123!';
const PAIRED = `ZZ_PAIRED_${tag}`.toUpperCase();
const DERIVED = `ZZ_DERIVED_${tag}`.toUpperCase();
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('rows stored by the CSV and photo imports', () => {
  let app: Express;
  let orgId: string;
  let teamId: string;
  let coachId: string;
  let siteAdminId: string;
  let coachCookie: string;
  let siteAdminCookie: string;
  let athleteId: string;
  let lastName: string;
  const teamName = `${PREFIX}team`;

  const makeUser = async (name: string, extra: Partial<typeof users.$inferInsert> = {}) => {
    const username = `${PREFIX}${name}`;
    const [user] = await db.insert(users).values({
      username, emails: [`${username}@test.com`], password: await bcrypt.hash(PASSWORD, 4),
      firstName: 'Row', lastName: name, fullName: `Row ${name}`, birthDate: '2008-06-01', ...extra,
    }).returning();
    return user.id;
  };
  const login = async (name: string) => {
    const res = await request(app).post('/api/auth/login').send({ username: `${PREFIX}${name}`, password: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.headers['set-cookie'][0];
  };
  const onTeam = (id: string, joinedAt = '2020-01-01') =>
    db.insert(userTeams).values({ userId: athleteId, teamId: id, joinedAt: new Date(joinedAt), isActive: true });

  const HEADER = ['firstName', 'lastName', 'teamName', 'date', 'metric', 'value', 'units', 'flyInDistance', 'notes'] as const;
  type Row = Partial<Record<(typeof HEADER)[number], string>>;
  const importCsv = (rows: Row[], cookie = coachCookie, organizationId?: string) => {
    const lines = rows.map((row) => {
      const full: Row = { firstName: 'Row', lastName, teamName, date: '2026-03-10', metric: 'VERTICAL_JUMP', value: '30', ...row };
      return HEADER.map((h) => full[h] ?? '').join(',');
    });
    return request(app).post('/api/import/measurements').set('Cookie', cookie)
      .field('options', JSON.stringify({ measurementMode: 'match_only', organizationId }))
      .attach('file', Buffer.from([HEADER.join(','), ...lines].join('\n')), 'm.csv');
  };
  const importPhoto = (metric: string, value: string, date = '2026-03-10') => {
    vi.mocked(ocrService.extractTextFromImage).mockResolvedValue({
      text: 'raw', confidence: 90, warnings: [],
      extractedData: [{ firstName: 'Row', lastName, metric, value, date, rawText: 'raw', confidence: 90 }],
    } as any);
    return request(app).post('/api/import/photo').set('Cookie', coachCookie)
      .field('options', JSON.stringify({ organizationId: orgId, measurementMode: 'match_only' }))
      .attach('file', PNG, 'scores.png');
  };
  const saved = () => db.select().from(measurements).where(eq(measurements.userId, athleteId));
  const importOne = async (row: Row, cookie = coachCookie, organizationId?: string) => {
    const res = await importCsv([row], cookie, organizationId);
    expect(res.body.errors, JSON.stringify(res.body)).toEqual([]);
    // The database may have derived metrics of its own (top speed)
    const rows = (await saved()).filter((m) => !m.isCalculated);
    expect(rows).toHaveLength(1);
    return rows[0];
  };

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    [{ id: orgId }] = await db.insert(organizations).values({ name: `${PREFIX}org` }).returning();
    [{ id: teamId }] = await db.insert(teams).values({ name: teamName, organizationId: orgId, level: 'HS', season: '2026-Spring' }).returning();
    coachId = await makeUser('coach');
    await db.insert(userOrganizations).values({ userId: coachId, organizationId: orgId, role: 'coach' });
    siteAdminId = await makeUser('siteadmin', { isSiteAdmin: true });
    coachCookie = await login('coach');
    siteAdminCookie = await login('siteadmin');
    await db.insert(siteMetrics).values([
      {
        code: PAIRED, label: 'Paired', unit: 'lbs',
        auxiliaryInputConfig: {
          label: 'Reps', unit: 'reps', required: true, computeFormula: 'load * (1 + reps / 30)',
          primaryInputLabel: 'Load', primaryInputUnit: 'lbs',
        },
      },
      {
        code: DERIVED, label: 'Derived', unit: 'x', isDerived: true, formula: 'T_TEST * 2', dependentMetrics: ['T_TEST'],
        calculationConfig: { dateMatchStrategy: 'same_date', missingSourceBehavior: 'skip' },
      },
    ]);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.mocked(notifyNewMeasurement).mockClear();
    lastName = `ath${crypto.randomBytes(4).toString('hex')}`;
    athleteId = await makeUser(lastName);
    await db.insert(userOrganizations).values({
      userId: athleteId, organizationId: orgId, role: 'athlete', createdAt: new Date('2020-01-01'),
    });
  });

  afterAll(async () => {
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgId] });
    await db.delete(siteMetrics).where(inArray(siteMetrics.code, [PAIRED, DERIVED]));
  });

  describe('CSV', () => {
    it('stores a row for a named team', async () => {
      await onTeam(teamId);
      expect(await importOne({ metric: 'FLY10_TIME', value: '1.52', flyInDistance: '20', notes: 'windy' })).toMatchObject({
        userId: athleteId, submittedBy: coachId, date: '2026-03-10', age: 17, metric: 'FLY10_TIME', value: '1.520',
        units: 's', notes: 'windy', mediaUrl: null, auxiliaryValue: null,
        isVerified: true, verifiedBy: coachId,
        // The season of a named team is not copied
        teamId, teamNameSnapshot: teamName, organizationId: orgId, season: null, teamContextAuto: false,
        isCalculated: false, calculationMetadata: null, calculatedFromMeasurementIds: null, importSource: null,
        eventId: null, eventNameSnapshot: null, eventDateSnapshot: null, flyInDistance: '20.000',
      });
    });

    it('takes the only team of the athlete, also for results older than the team membership', async () => {
      await onTeam(teamId, '2026-10-01');
      expect(await importOne({ teamName: 'No such team' })).toMatchObject({
        teamId, teamNameSnapshot: teamName, organizationId: orgId, season: '2026-Spring', teamContextAuto: true,
      });
    });

    it('chooses no team when the athlete is on several', async () => {
      const [other] = await db.insert(teams).values({ name: `${PREFIX}t2_${lastName}`, organizationId: orgId, level: 'HS' }).returning();
      await onTeam(teamId);
      await onTeam(other.id);
      expect(await importOne({ teamName: 'No such team' })).toMatchObject({
        teamId: null, teamNameSnapshot: null, organizationId: orgId, season: null, teamContextAuto: false,
      });
    });

    it('guesses no organization for a site admin: refused without one, stored in the selected one', async () => {
      const res = await importCsv([{ teamName: 'No such team' }], siteAdminCookie);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.message).toMatch(/select an organization/i);
      expect(await saved()).toHaveLength(0);
      expect(await importOne({ teamName: 'No such team' }, siteAdminCookie, orgId)).toMatchObject({
        teamId: null, organizationId: orgId, isVerified: true, verifiedBy: siteAdminId,
      });
    });

    it.each([
      ['the unit of the file', { metric: 'VERTICAL_JUMP', units: 'cm' }, 'cm'],
      ['the configured unit when the file has none', { metric: 'VERTICAL_JUMP' }, 'in'],
      ['seconds for an unknown metric', { metric: 'ZZ_NOT_A_METRIC' }, 's'],
    ])('stores %s', async (_name, row, units) => {
      expect((await importOne(row)).units).toBe(units);
    });

    it('stores the value of a paired-input metric as the final result', async () => {
      expect(await importOne({ metric: PAIRED, value: '225', units: 'kg' })).toMatchObject({
        value: '225.000', units: 'kg', auxiliaryValue: null, isCalculated: false, calculationMetadata: null,
      });
    });

    it('keeps a fly-in distance of 0 on a metric without a fixed run-in', async () => {
      expect(Number((await importOne({ flyInDistance: '0' })).flyInDistance ?? NaN)).toBe(0);
    });

    it('reads a month/day/year date and refuses a day that does not exist, keeping the other rows', async () => {
      const res = await importCsv([{ date: '3/11/2026' }, { date: '2026-02-30' }, { date: '2026-03-12' }]);
      expect(res.body.errors.map((e: any) => e.row)).toEqual([3]);
      expect((await saved()).map((m) => m.date).sort()).toEqual(['2026-03-11', '2026-03-12']);
    });

    it('refuses an athlete whose account was deleted', async () => {
      await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, athleteId));
      const res = await importCsv([{}]);
      expect(res.body.errors).toHaveLength(1);
      expect(await saved()).toHaveLength(0);
    });

    it('calculates derived metrics, marked as a bulk import', async () => {
      const res = await importCsv([{ metric: 'T_TEST', value: '10' }]);
      expect(res.body.errors).toEqual([]);
      const derived = (await saved()).find((m) => m.metric === DERIVED);
      expect(derived).toMatchObject({ value: '20.000', isCalculated: true });
      expect(derived!.calculationMetadata!.triggeredBy).toMatchObject({ event: 'bulk_import', userId: coachId });
    });

    it('sends no notification and checks no achievement', async () => {
      const achievements = vi.spyOn(AchievementService.prototype, 'checkAchievements');
      await importOne({});
      expect(notifyNewMeasurement).not.toHaveBeenCalled();
      expect(achievements).not.toHaveBeenCalled();
    });
  });

  describe('photo', () => {
    it('stores a row in the import organization, on the only team of the athlete', async () => {
      await onTeam(teamId, '2026-10-01');
      const achievements = vi.spyOn(AchievementService.prototype, 'checkAchievements');
      const res = await importPhoto('T_TEST', '10');
      expect(res.body.results.errors).toEqual([]);
      const rows = await saved();
      expect(rows.find((m) => m.metric === 'T_TEST')).toMatchObject({
        submittedBy: coachId, date: '2026-03-10', age: 17, value: '10.000', units: 's',
        notes: 'OCR Import - Raw: raw (Confidence: 90%)', isVerified: true, verifiedBy: coachId,
        teamId, teamNameSnapshot: teamName, organizationId: orgId, season: '2026-Spring', teamContextAuto: true,
        importSource: null, flyInDistance: null,
      });
      expect(rows.find((m) => m.metric === DERIVED)!.calculationMetadata!.triggeredBy!.event).toBe('bulk_import');
      expect(notifyNewMeasurement).not.toHaveBeenCalled();
      expect(achievements).not.toHaveBeenCalled();
    });

    it("stores 'in' for a metric without a configured unit", async () => {
      await importPhoto('ZZ_NOT_A_METRIC', '5');
      expect((await saved())[0].units).toBe('in');
    });
  });
});
