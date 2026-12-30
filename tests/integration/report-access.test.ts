/**
 * Reading a team or individual report (GET list, GET /:id, generate, GET/POST pdf) needs more than membership of
 * the report's organization: a writer (coach / org_admin / site admin) of the report's OWN organization, the
 * report's creator, an athlete the report was shared with, or the linked parent of such an athlete. Anyone else
 * gets 404. A non-writer always gets the data of the athlete the access comes from (self or linked child): the
 * athleteId in the request is ignored, so a shared report cannot be turned into a teammate's report.
 *
 * Org names start with "Aaa" and "Bbb" so organization A is always the session (primary) organization.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, reports, reportShares, parentAthleteLinks, measurements } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from '../../packages/api/lib/pg-error';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const PASSWORD = 'TestAccess123!';
const TIMEFRAME = { type: 'preset', preset: 'all_time' };
const NOT_FOUND = { message: 'Report not found' };

let app: Express;
let orgA: string;
let orgB: string; // every report lives here
let orgC: string; // another organization, for an athlete outside B
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};
const r: Record<string, any> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const [row] = await db.insert(users).values({
    username: `rptacc_${tag}_${stamp}`, emails: [`rptacc_${tag}_${stamp}@test.com`],
    password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS), firstName: 'Acc', lastName: tag, fullName: `Acc ${tag}`,
    birthDate: '1995-01-01', gender: 'Female', isActive: true, isEmailVerified: true, ...extra,
  } as any).returning();
  u[tag] = row;
};
const login = async (tag: string) => {
  const res = await request(app).post('/api/auth/login').send({ username: u[tag].username, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login ${tag} ${res.status} ${JSON.stringify(res.body)}`);
  cookies[tag] = res.headers['set-cookie'][0];
};
const mkReport = async (key: string, reportType: 'team' | 'individual', createdBy: string, athleteId?: string) => {
  const config = reportType === 'team'
    ? { timeframe: TIMEFRAME, metrics: ['FLY10_TIME'] }
    : { timeframe: TIMEFRAME, metrics: ['FLY10_TIME'], athleteId };
  const [row] = await db.insert(reports).values({
    name: `rptacc_${stamp}_${key}`, organizationId: orgB, createdBy, reportType, config,
  } as any).returning();
  r[key] = row;
};
const share = (reportKey: string, athleteTag: string, extra: Record<string, unknown> = {}) =>
  db.insert(reportShares).values({ reportId: r[reportKey].id, athleteId: u[athleteTag].id, sharedBy: u.coachB.id, organizationId: orgB, ...extra });

const get = (who: string, path: string) => request(app).get(path).set('Cookie', cookies[who]);
const post = (who: string, path: string, body: object = {}) => request(app).post(path).set('Cookie', cookies[who]).send(body);
const generate = (who: string, key: string, athleteId?: string) => post(who, `/api/reports/${r[key].id}/generate`, athleteId ? { athleteId } : {});
const postPdf = (who: string, key: string, athleteId?: string) => post(who, `/api/reports/${r[key].id}/pdf`, athleteId ? { athleteId } : {});
const getPdf = (who: string, key: string, athleteId?: string) =>
  get(who, `/api/reports/${r[key].id}/pdf${athleteId ? `?athleteId=${athleteId}` : ''}`);
const listIds = async (who: string, query = '') => {
  const res = await get(who, `/api/reports?limit=100${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.reports as Array<{ id: string }>).map((x) => x.id);
};

beforeAll(async () => {
  app = express();
  app.use(express.json());
  // A fresh client IP per request: the report generation limiter (20 per window) has no test bypass
  let ipCounter = 0;
  app.use((req, _res, next) => {
    ipCounter += 1;
    Object.defineProperty(req, 'ip', { value: `10.7.${Math.floor(ipCounter / 250)}.${ipCounter % 250}` });
    next();
  });
  await registerRoutes(app);

  [{ id: orgA }] = await db.insert(organizations).values({ name: `Aaa Org rptacc ${stamp}`, isActive: true } as any).returning();
  [{ id: orgB }] = await db.insert(organizations).values({ name: `Bbb Org rptacc ${stamp}`, isActive: true } as any).returning();
  [{ id: orgC }] = await db.insert(organizations).values({ name: `Ccc Org rptacc ${stamp}`, isActive: true } as any).returning();

  for (const tag of ['coachB', 'athlete', 'teammate', 'otherKid', 'coachAathleteB', 'athleteAcoachB']) await mkUser(tag);
  await mkUser('parent');
  await mkUser('otherParent');
  // No longer members of B: a former coach and a former athlete who created reports there, and a shared athlete
  for (const tag of ['formerCoach', 'formerAthlete', 'leftKid', 'cAthlete']) await mkUser(tag);
  await mkUser('leftKidParent');
  await mkUser('unverifiedParent', { isEmailVerified: false });
  await mkUser('inactiveParent');
  // Under 13: an eval share is never listed or counted for them
  const young = new Date();
  young.setFullYear(young.getFullYear() - 11);
  await mkUser('youngKid', { birthDate: young.toISOString().slice(0, 10), isMinor: true });

  await db.insert(userOrganizations).values([
    { userId: u.coachB.id, organizationId: orgB, role: 'coach' },
    { userId: u.athlete.id, organizationId: orgB, role: 'athlete' },
    { userId: u.teammate.id, organizationId: orgB, role: 'athlete' },
    { userId: u.otherKid.id, organizationId: orgB, role: 'athlete' },
    { userId: u.coachAathleteB.id, organizationId: orgA, role: 'coach' },
    { userId: u.coachAathleteB.id, organizationId: orgB, role: 'athlete' },
    { userId: u.athleteAcoachB.id, organizationId: orgA, role: 'athlete' },
    { userId: u.athleteAcoachB.id, organizationId: orgB, role: 'coach' },
    { userId: u.cAthlete.id, organizationId: orgC, role: 'athlete' },
    { userId: u.youngKid.id, organizationId: orgB, role: 'athlete' },
  ] as any);
  await db.insert(parentAthleteLinks).values([
    { parentEmail: `rptacc_p1_${stamp}@test.com`, parentUserId: u.parent.id, athleteUserId: u.athlete.id, organizationId: orgB, isActive: true },
    { parentEmail: `rptacc_p2_${stamp}@test.com`, parentUserId: u.otherParent.id, athleteUserId: u.otherKid.id, organizationId: orgB, isActive: true },
    { parentEmail: `rptacc_p3_${stamp}@test.com`, parentUserId: u.leftKidParent.id, athleteUserId: u.leftKid.id, organizationId: orgB, isActive: true },
    { parentEmail: `rptacc_p4_${stamp}@test.com`, parentUserId: u.unverifiedParent.id, athleteUserId: u.athlete.id, organizationId: orgB, isActive: true },
    // Inactive link to the shared athlete; the active one to otherKid keeps the parent role
    { parentEmail: `rptacc_p5_${stamp}@test.com`, parentUserId: u.inactiveParent.id, athleteUserId: u.athlete.id, organizationId: orgB, isActive: false },
    { parentEmail: `rptacc_p6_${stamp}@test.com`, parentUserId: u.inactiveParent.id, athleteUserId: u.otherKid.id, organizationId: orgB, isActive: true },
  ] as any);

  await mkReport('team', 'team', u.coachB.id);
  await mkReport('teamShared', 'team', u.coachB.id);
  await mkReport('teammateReport', 'individual', u.coachB.id, u.teammate.id);
  await mkReport('athleteReport', 'individual', u.coachB.id, u.athlete.id);
  await mkReport('ownReport', 'individual', u.athlete.id, u.athlete.id);
  await share('teamShared', 'athlete');
  await share('athleteReport', 'athlete');
  await mkReport('teamDismissed', 'team', u.coachB.id);
  await share('teamDismissed', 'athlete', { dismissedAt: new Date() });
  await mkReport('formerCoachTeam', 'team', u.formerCoach.id);
  await mkReport('formerAthleteOwn', 'individual', u.formerAthlete.id, u.formerAthlete.id);
  await mkReport('leftKidReport', 'individual', u.coachB.id, u.leftKid.id);
  await mkReport('leftKidTeam', 'team', u.coachB.id);
  await share('leftKidReport', 'leftKid');
  await share('leftKidTeam', 'leftKid');
  // Created by the athlete (still a member, never a writer) but not about themselves
  await mkReport('athleteMadeTeammate', 'individual', u.athlete.id, u.teammate.id);
  await mkReport('athleteMadeTeam', 'team', u.athlete.id);
  [r.youngEval] = await db.insert(reports).values({
    name: `rptacc_${stamp}_youngEval`, organizationId: orgB, createdBy: u.coachB.id, reportType: 'eval', config: { model: {} },
  } as any).returning();
  await share('youngEval', 'youngKid');

  for (const tag of Object.keys(u)) await login(tag);
});

afterAll(async () => {
  const ids = Object.values(r).map((x) => x.id);
  await db.delete(reports).where(inArray(reports.createdBy, Object.values(u).map((x) => x.id)));
  if (ids.length) await db.delete(reports).where(inArray(reports.id, ids));
  await purgeTestRows({ usernameLike: [`rptacc_%_${stamp}`], orgIds: [orgA, orgB, orgC] });
});

describe('an athlete of the report organization', () => {
  it('lists only the reports they created, not the organization\'s', async () => {
    const ids = await listIds('athlete');
    expect(ids).toContain(r.ownReport.id);
    for (const key of ['team', 'teamShared', 'teammateReport', 'athleteReport']) expect(ids).not.toContain(r[key].id);
    expect(await listIds('athlete', `&organizationId=${orgB}`)).toEqual([r.ownReport.id]);
  });

  it('gets 404 on a teammate\'s report and an unshared team report (read, generate, pdf)', async () => {
    for (const key of ['teammateReport', 'team']) {
      const res = await get('athlete', `/api/reports/${r[key].id}`);
      expect(res.status, key).toBe(404);
      expect(res.body).toEqual(NOT_FOUND);
      expect((await generate('athlete', key, u.teammate.id)).status, key).toBe(404);
      expect((await postPdf('athlete', key, u.teammate.id)).status, key).toBe(404);
      expect((await getPdf('athlete', key, u.teammate.id)).status, key).toBe(404);
    }
  });

  it('a shared individual report always generates their own data, whatever athleteId is sent', async () => {
    expect((await get('athlete', `/api/reports/${r.athleteReport.id}`)).status).toBe(200);
    for (const body of [u.teammate.id, undefined]) {
      const res = await generate('athlete', 'athleteReport', body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.athlete.userId).toBe(u.athlete.id);
    }
    const pdf = await postPdf('athlete', 'athleteReport', u.teammate.id);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await getPdf('athlete', 'athleteReport', u.teammate.id)).status).toBe(200);
  });

  it('a shared report gives the athlete the data of the selected sections, with nothing of a teammate or for coaches only', async () => {
    const measure = (tag: string, date: string, value: string) => ({
      userId: u[tag].id, submittedBy: u.coachB.id, organizationId: orgB, metric: 'FLY10_TIME', date, value, units: 's', age: 30, isVerified: true,
    });
    await db.insert(measurements).values([
      measure('athlete', '2024-01-10', '1.40'), measure('athlete', '2024-02-10', '1.30'),
      measure('teammate', '2024-02-10', '1.21'), measure('otherKid', '2024-02-10', '1.52'),
    ] as any);
    const [row] = await db.insert(reports).values({
      name: `rptacc_${stamp}_sections`, organizationId: orgB, createdBy: u.coachB.id, reportType: 'individual',
      config: { timeframe: TIMEFRAME, metrics: ['FLY10_TIME'], athleteId: u.athlete.id, charts: { trends: true, distribution: true } },
      coachNotes: { whatISaw: 'secret coach words' }, resultNotes: { FLY10_TIME: { text: 'x', status: 'ahead', editedBy: u.coachB.id, editedAt: 'y' } },
    } as any).returning();
    r.sections = row;
    await share('sections', 'athlete');

    const res = await generate('athlete', 'sections', u.teammate.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.athlete.measurements).toEqual({ FLY10_TIME: 1.3 });
    expect(res.body.trends.FLY10_TIME.series.map((p: { value: number }) => p.value)).toEqual([1.4, 1.3]);
    expect(res.body.distributions.FLY10_TIME.athleteValue).toBe(1.3);

    const [{ id: shareId }] = await db.select({ id: reportShares.id }).from(reportShares).where(eq(reportShares.reportId, row.id));
    const detail = await get('athlete', `/api/my/reports/${shareId}`);
    expect(detail.status).toBe(200);
    for (const text of [JSON.stringify(res.body), JSON.stringify(detail.body.report)]) {
      for (const tag of ['teammate', 'otherKid']) {
        expect(text).not.toContain(u[tag].id);
        expect(text).not.toContain(u[tag].fullName);
      }
      expect(text).not.toMatch(/secret coach words|coachNotes|editedBy/);
    }
    // The share would count in the listing tests below
    await db.delete(reports).where(eq(reports.id, row.id));
  });

  it('a shared team report generates and downloads', async () => {
    expect((await get('athlete', `/api/reports/${r.teamShared.id}`)).status).toBe(200);
    const res = await generate('athlete', 'teamShared');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.reportType).toBe('team');
    expect((await postPdf('athlete', 'teamShared')).status).toBe(200);
    expect((await getPdf('athlete', 'teamShared')).status).toBe(200);
  });

  it('their own report works and is pinned to themselves', async () => {
    expect((await get('athlete', `/api/reports/${r.ownReport.id}`)).status).toBe(200);
    const res = await generate('athlete', 'ownReport', u.teammate.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.athlete.userId).toBe(u.athlete.id);
  });
});

describe('creating a report', () => {
  const body = (reportType: 'team' | 'individual', athleteIds?: string[]) => ({
    name: `rptacc_${stamp}_created`, organizationId: orgB, reportType,
    config: { timeframe: TIMEFRAME, metrics: ['FLY10_TIME'], ...(athleteIds ? { athleteIds } : {}) },
  });

  it('a non-writer may create only an individual report about themselves', async () => {
    expect((await post('athlete', '/api/reports', body('team'))).status).toBe(403);
    expect((await post('athlete', '/api/reports', body('individual', [u.teammate.id]))).status).toBe(403);
    expect((await post('athlete', '/api/reports', body('individual', [u.athlete.id, u.teammate.id]))).status).toBe(403);
    expect((await post('coachAathleteB', '/api/reports', body('team'))).status).toBe(403);
    const own = await post('athlete', '/api/reports', body('individual', [u.athlete.id]));
    expect(own.status, JSON.stringify(own.body)).toBe(201);
  });

  it('create and read agree: [me, me] is saved as one report about me that I can open; a conflicting athleteId cannot sneak in', async () => {
    const dup = await post('athlete', '/api/reports', body('individual', [u.athlete.id, u.athlete.id]));
    expect(dup.status, JSON.stringify(dup.body)).toBe(201);
    const id = (dup.body.id ?? dup.body.reports?.[0]?.id) as string;
    r.dupSelf = { id };
    expect((await get('athlete', `/api/reports/${id}`)).status).toBe(200);
    const data = await post('athlete', `/api/reports/${id}/generate`, {});
    expect(data.status, JSON.stringify(data.body)).toBe(200);
    expect(data.body.athlete.userId).toBe(u.athlete.id);
    expect(await listIds('athlete')).toContain(id);
    // The create path reads athleteIds before athleteId, so athleteId = me cannot cover a teammate in athleteIds
    const mixed = await post('athlete', '/api/reports', {
      ...body('individual', [u.teammate.id]),
      config: { timeframe: TIMEFRAME, metrics: ['FLY10_TIME'], athleteId: u.athlete.id, athleteIds: [u.teammate.id] },
    });
    expect(mixed.status).toBe(403);
  });

  it('a writer of the organization can create any kind', async () => {
    expect((await post('coachB', '/api/reports', body('team'))).status).toBe(201);
    expect((await post('athleteAcoachB', '/api/reports', body('individual', [u.teammate.id]))).status).toBe(201);
  });
});

describe('a parent', () => {
  it('a linked parent of the shared athlete opens the report and gets the child\'s data', async () => {
    expect((await get('parent', `/api/reports/${r.athleteReport.id}`)).status).toBe(200);
    const res = await generate('parent', 'athleteReport', u.teammate.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.athlete.userId).toBe(u.athlete.id);
    expect((await postPdf('parent', 'athleteReport', u.teammate.id)).status).toBe(200);
    expect((await generate('parent', 'teamShared')).status).toBe(200);
  });

  it('a linked parent cannot open a report that was not shared with the child', async () => {
    expect((await get('parent', `/api/reports/${r.teammateReport.id}`)).status).toBe(404);
    expect((await generate('parent', 'team')).status).toBe(404);
  });

  it('an unlinked parent gets 404', async () => {
    expect((await get('otherParent', `/api/reports/${r.athleteReport.id}`)).status).toBe(404);
    expect((await generate('otherParent', 'athleteReport', u.otherKid.id)).status).toBe(404);
    expect((await postPdf('otherParent', 'athleteReport', u.otherKid.id)).status).toBe(404);
  });
});

describe('users with a different role in each organization', () => {
  it('coach in A, athlete in B: 404 on B\'s reports unless shared', async () => {
    for (const key of ['team', 'teammateReport']) {
      expect((await get('coachAathleteB', `/api/reports/${r[key].id}`)).status, key).toBe(404);
      expect((await generate('coachAathleteB', key, u.teammate.id)).status, key).toBe(404);
      expect((await postPdf('coachAathleteB', key, u.teammate.id)).status, key).toBe(404);
    }
    expect(await listIds('coachAathleteB', `&organizationId=${orgB}`)).toEqual([]);
  });

  it('athlete in A, coach in B: full access to B\'s reports, athleteId honored', async () => {
    expect((await get('athleteAcoachB', `/api/reports/${r.team.id}`)).status).toBe(200);
    const res = await generate('athleteAcoachB', 'teammateReport', u.teammate.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.athlete.userId).toBe(u.teammate.id);
    expect((await generate('athleteAcoachB', 'team')).status).toBe(200);
    expect((await postPdf('athleteAcoachB', 'team')).status).toBe(200);
    const ids = await listIds('athleteAcoachB', `&organizationId=${orgB}`);
    for (const key of ['team', 'teamShared', 'teammateReport', 'athleteReport', 'ownReport']) expect(ids).toContain(r[key].id);
  });
});

describe('access ends with membership of the report organization', () => {
  it('a creator who left the organization gets 404 (individual and team)', async () => {
    for (const [who, key] of [['formerAthlete', 'formerAthleteOwn'], ['formerCoach', 'formerCoachTeam']]) {
      expect((await get(who, `/api/reports/${r[key].id}`)).status, key).toBe(404);
      expect((await generate(who, key, u[who].id)).status, key).toBe(404);
      expect((await postPdf(who, key, u[who].id)).status, key).toBe(404);
      expect(await listIds(who), key).not.toContain(r[key].id);
    }
  });

  it('a shared athlete who left the organization gets 404, and so does their parent', async () => {
    for (const who of ['leftKid', 'leftKidParent']) {
      for (const key of ['leftKidReport', 'leftKidTeam']) {
        expect((await get(who, `/api/reports/${r[key].id}`)).status, `${who} ${key}`).toBe(404);
        expect((await generate(who, key)).status, `${who} ${key}`).toBe(404);
      }
    }
  });
});

describe('edge cases of shares and parent links', () => {
  it('a dismissed share still gives access (dismiss only hides it from the list)', async () => {
    expect((await get('athlete', `/api/reports/${r.teamDismissed.id}`)).status).toBe(200);
    expect((await generate('athlete', 'teamDismissed')).status).toBe(200);
  });

  it('a share of one report gives nothing on another report', async () => {
    // athlete holds shares of athleteReport and teamShared only
    expect((await get('athlete', `/api/reports/${r.teammateReport.id}`)).status).toBe(404);
    expect((await generate('parent', 'teammateReport', u.athlete.id)).status).toBe(404);
  });

  it('a parent with an unverified email gets 404', async () => {
    expect((await get('unverifiedParent', `/api/reports/${r.athleteReport.id}`)).status).toBe(404);
    expect((await generate('unverifiedParent', 'athleteReport')).status).toBe(404);
  });

  it('a parent whose link to the shared athlete is inactive gets 404', async () => {
    expect((await get('inactiveParent', `/api/reports/${r.athleteReport.id}`)).status).toBe(404);
    expect((await generate('inactiveParent', 'teamShared')).status).toBe(404);
  });
});

describe('a writer naming an athlete', () => {
  it('gets 400 for an athlete who is not in the report organization, and no data', async () => {
    for (const call of [generate, postPdf, getPdf]) {
      const res = await call('coachB', 'teammateReport', u.cAthlete.id);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Athlete is not in this organization' });
    }
  });

  it('can still open an old report about its own athlete who has since left the organization', async () => {
    const res = await generate('coachB', 'leftKidReport', u.leftKid.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.athlete.userId).toBe(u.leftKid.id);
    expect((await postPdf('coachB', 'leftKidReport', u.leftKid.id)).status).toBe(200);
    // ... but not another athlete outside the organization through that report
    expect((await generate('coachB', 'leftKidReport', u.cAthlete.id)).status).toBe(400);
  });

  it('a team report ignores the athleteId', async () => {
    expect((await generate('coachB', 'team', u.cAthlete.id)).status).toBe(200);
    expect((await postPdf('coachB', 'team', u.cAthlete.id)).status).toBe(200);
  });
});

describe('creator access is only for an individual report about the creator', () => {
  it('a report the athlete created about someone else, or a team report they created: 404 and not listed', async () => {
    for (const key of ['athleteMadeTeammate', 'athleteMadeTeam']) {
      expect((await get('athlete', `/api/reports/${r[key].id}`)).status, key).toBe(404);
      expect((await generate('athlete', key, u.teammate.id)).status, key).toBe(404);
      expect(await listIds('athlete'), key).not.toContain(r[key].id);
    }
    expect(await listIds('athlete')).toContain(r.ownReport.id);
  });

  it('PUT and DELETE: a non-writer creator may change only their own report about themselves', async () => {
    const put = (key: string, body: object) => request(app).put(`/api/reports/${r[key].id}`).set('Cookie', cookies.athlete).send(body);
    const del = (key: string) => request(app).delete(`/api/reports/${r[key].id}`).set('Cookie', cookies.athlete);
    for (const key of ['athleteMadeTeammate', 'athleteMadeTeam']) {
      expect((await put(key, { name: `rptacc_${stamp}_renamed` })).status, key).toBe(403);
      expect((await del(key)).status, key).toBe(403);
    }
    // Retargeting their own report at a teammate is refused; a plain rename works
    const retarget = await put('ownReport', { config: { timeframe: TIMEFRAME, metrics: ['FLY10_TIME'], athleteId: u.teammate.id } });
    expect(retarget.status, JSON.stringify(retarget.body)).toBe(403);
    expect((await put('ownReport', { name: `rptacc_${stamp}_ownReport` })).status).toBe(200);
  });
});

describe('share listings follow membership of the report organization', () => {
  it('/api/my/reports and the unread count leave out shares of an organization the athlete left', async () => {
    const mine = await get('leftKid', '/api/my/reports');
    expect(mine.status).toBe(200);
    expect(mine.body.reports).toEqual([]);
    expect((await get('leftKid', '/api/my/reports/unread-count')).body.unreadCount).toBe(0);
    const current = (await get('athlete', '/api/my/reports')).body.reports.map((x: any) => x.reportId);
    expect(current).toContain(r.athleteReport.id);
  });

  it('/api/my/reports/:shareId is 404 once the athlete left the organization', async () => {
    const [row] = await db.select({ id: reportShares.id }).from(reportShares)
      .where(and(eq(reportShares.reportId, r.leftKidReport.id), eq(reportShares.athleteId, u.leftKid.id)));
    expect((await get('leftKid', `/api/my/reports/${row.id}`)).status).toBe(404);
  });

  it('a parent\'s child report list leaves them out too', async () => {
    const left = await get('leftKidParent', `/api/parent/children/${u.leftKid.id}/reports`);
    expect(left.status).toBe(200);
    expect(left.body).toEqual([]);
    const current = await get('parent', `/api/parent/children/${u.athlete.id}/reports`);
    expect(current.body.map((x: any) => x.id)).toContain(r.athleteReport.id);
  });
});

describe('share listings count each share once', () => {
  it('a duplicate membership row does not duplicate shares in /api/my/reports, the unread count or the parent list', async () => {
    // user_organizations has no unique constraint on (user_id, organization_id) in every database shape
    let dupId: string | undefined;
    try {
      [{ id: dupId }] = await db.insert(userOrganizations).values({ userId: u.athlete.id, organizationId: orgB, role: 'athlete' } as any)
        .returning({ id: userOrganizations.id });
    } catch (err) {
      // Only a unique violation is expected (then duplicates cannot happen here and the assertions still hold)
      if (getPgErrorCode(err) !== PG_UNIQUE_VIOLATION) throw err;
    }
    if (dupId) {
      const rows = await db.select({ id: userOrganizations.id }).from(userOrganizations)
        .where(and(eq(userOrganizations.userId, u.athlete.id), eq(userOrganizations.organizationId, orgB)));
      expect(rows).toHaveLength(2);
    }
    try {
      const mine = (await get('athlete', '/api/my/reports')).body.reports.map((x: any) => x.shareId);
      expect(new Set(mine).size).toBe(mine.length);
      // athleteReport and teamShared are unviewed; teamDismissed is dismissed
      expect((await get('athlete', '/api/my/reports/unread-count')).body.unreadCount).toBe(2);
      const parentIds = (await get('parent', `/api/parent/children/${u.athlete.id}/reports`)).body.map((x: any) => x.id);
      expect(new Set(parentIds).size).toBe(parentIds.length);
    } finally {
      if (dupId) await db.delete(userOrganizations).where(eq(userOrganizations.id, dupId));
    }
  });

  it('an eval share hidden from an under-13 athlete is not counted as unread either', async () => {
    expect((await get('youngKid', '/api/my/reports')).body.reports).toEqual([]);
    expect((await get('youngKid', '/api/my/reports/unread-count')).body.unreadCount).toBe(0);
  });
});

describe('an individual report belongs to its own athlete only', () => {
  const NOT_OWN = { message: 'An individual report can only be shared with its own athlete' };

  beforeAll(async () => {
    await mkReport('shareTarget', 'individual', u.coachB.id, u.teammate.id);
    await mkReport('shareBulk', 'individual', u.coachB.id, u.teammate.id);
    await mkReport('strayShare', 'individual', u.coachB.id, u.teammate.id);
    // Shape of old rows: the athlete only as the single entry of athleteIds
    [r.strayIds] = await db.insert(reports).values({
      name: `rptacc_${stamp}_strayIds`, organizationId: orgB, createdBy: u.coachB.id, reportType: 'individual',
      config: { timeframe: TIMEFRAME, metrics: ['FLY10_TIME'], athleteIds: [u.teammate.id] },
    } as any).returning();
    // Shares made before the share routes checked the athlete
    await share('strayShare', 'otherKid');
    await share('strayIds', 'otherKid');
  });

  const sharesOf = async (key: string) =>
    (await db.select({ athleteId: reportShares.athleteId }).from(reportShares).where(eq(reportShares.reportId, r[key].id)))
      .map((s) => s.athleteId);

  it('share: 400 for another athlete, 201 for its own', async () => {
    const other = await post('coachB', `/api/reports/${r.shareTarget.id}/share`, { athleteId: u.otherKid.id });
    expect(other.status, JSON.stringify(other.body)).toBe(400);
    expect(other.body).toEqual(NOT_OWN);
    expect((await post('coachB', `/api/reports/${r.shareTarget.id}/share`, { athleteId: u.teammate.id })).status).toBe(201);
    expect(await sharesOf('shareTarget')).toEqual([u.teammate.id]);
  });

  it('share-bulk: skips everyone but its own athlete', async () => {
    const res = await post('coachB', `/api/reports/${r.shareBulk.id}/share-bulk`, { athleteIds: [u.otherKid.id, u.teammate.id] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ shared: 1, skipped: 1 });
    expect(await sharesOf('shareBulk')).toEqual([u.teammate.id]);
  });

  it('an existing share of another athlete\'s report gives nothing: read, lists, unread count, parent', async () => {
    for (const key of ['strayShare', 'strayIds']) {
      for (const who of ['otherKid', 'otherParent']) {
        expect((await get(who, `/api/reports/${r[key].id}`)).status, `${who} ${key}`).toBe(404);
        expect((await generate(who, key)).status, `${who} ${key}`).toBe(404);
      }
    }
    const stray = [r.strayShare.id, r.strayIds.id];
    const mine = (await get('otherKid', '/api/my/reports')).body.reports as Array<{ reportId: string }>;
    expect(mine.map((x) => x.reportId).filter((id) => stray.includes(id))).toEqual([]);
    expect((await get('otherKid', '/api/my/reports/unread-count')).body.unreadCount).toBe(mine.length);
    const child = (await get('otherParent', `/api/parent/children/${u.otherKid.id}/reports`)).body as Array<{ id: string }>;
    expect(child.map((x) => x.id).filter((id) => stray.includes(id))).toEqual([]);
    const [row] = await db.select({ id: reportShares.id }).from(reportShares).where(eq(reportShares.reportId, r.strayShare.id));
    expect((await get('otherKid', `/api/my/reports/${row.id}`)).status).toBe(404);
  });
});
