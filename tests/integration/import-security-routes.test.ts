/**
 * CSV import/export security, driven through the real routes: sign-in, the role in the row's organization,
 * upload type / size / row limits, and formula injection on the way in and out.
 * Organization scope of the athlete import and the exports: import-export-org-scope.test.ts.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import bcrypt from 'bcrypt';
import { db } from '../../packages/api/db';
import { measurements, organizations, teams, userOrganizations, userTeams, users } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'ImportSec123!';
// multer reads this once, when the routes are loaded; 5 MB is the default
const MAX_FILE_BYTES = Number(process.env.MAX_CSV_FILE_SIZE || 5242880);

describe('CSV import and export security', () => {
  let app: Express;
  const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const tag = suffix.replace(/[^a-z]/gi, '') + 'x';
  const lastName = `Impsec${tag}`;
  let orgA: string, orgB: string, teamA: string, teamB: string;
  const teamNameA = `Sec Team A ${suffix}`;
  const teamNameB = `Sec Team B ${suffix}`;
  let coach: any, athlete: any, victimB: any;
  const cookies: Record<string, string> = {};

  const mk = async (firstName: string, hashed: string) =>
    (
      await db
        .insert(users)
        .values({
          username: `impsec${firstName.toLowerCase().replace(/[^a-z]/g, '')}${suffix}`,
          emails: [],
          password: hashed,
          firstName,
          lastName,
          fullName: `${firstName} ${lastName}`,
          birthDate: '2000-05-05',
          birthYear: 2000,
        })
        .returning()
    )[0];

  const upload = (path: string, who: string | null, content: string | Buffer, filename = 'rows.csv', contentType = 'text/csv') => {
    const req = request(app).post(path);
    if (who) req.set('Cookie', cookies[who]);
    return req.attach('file', Buffer.from(content), { filename, contentType });
  };
  const athletesCsv = (...firstNames: string[]) =>
    ['firstName,lastName,teamName', ...firstNames.map(f => `${f},${lastName},${teamNameA}`)].join('\n');
  const measurementsCsv = (firstName: string, teamName: string, notes = '') =>
    `firstName,lastName,teamName,date,metric,value,notes\n${firstName},${lastName},${teamName},2025-03-01,VERTICAL_JUMP,20,${notes}`;
  const namesInDb = async () =>
    (await db.select({ firstName: users.firstName }).from(users).where(eq(users.lastName, lastName))).map(u => u.firstName);
  const rowsOf = (userId: string) => db.select().from(measurements).where(eq(measurements.userId, userId));

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    // The same status rule as the server's error handler (packages/api/index.ts)
    app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
      res.status(err.status || err.statusCode || 500).json({ code: err.code, message: err.message });
    });

    orgA = (await db.insert(organizations).values({ name: `Aaa ImpSec ${suffix}` }).returning())[0].id;
    orgB = (await db.insert(organizations).values({ name: `Bbb ImpSec ${suffix}` }).returning())[0].id;
    teamA = (await db.insert(teams).values({ name: teamNameA, organizationId: orgA, level: 'Club' }).returning())[0].id;
    teamB = (await db.insert(teams).values({ name: teamNameB, organizationId: orgB, level: 'Club' }).returning())[0].id;

    const hashed = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
    coach = await mk('Coach', hashed);
    athlete = await mk('Athlete', hashed);
    victimB = await mk('Victim', hashed);
    await db.insert(userOrganizations).values([
      { userId: coach.id, organizationId: orgA, role: 'coach' },
      { userId: athlete.id, organizationId: orgA, role: 'athlete' },
      { userId: victimB.id, organizationId: orgB, role: 'athlete' },
    ]);
    const joinedAt = new Date('2020-01-01');
    await db.insert(userTeams).values([
      { userId: athlete.id, teamId: teamA, joinedAt, isActive: true },
      { userId: victimB.id, teamId: teamB, joinedAt, isActive: true },
    ]);

    for (const [name, u] of Object.entries({ coach, athlete })) {
      const login = await request(app).post('/api/auth/login').send({ username: u.username, password: PASSWORD });
      expect(login.status, `${name} login`).toBe(200);
      cookies[name] = login.headers['set-cookie'][0];
    }
  });

  afterAll(async () => {
    const imported = await db.select({ id: users.id }).from(users).where(eq(users.lastName, lastName));
    await purgeTestRows({ userIds: imported.map(u => u.id), orgIds: [orgA, orgB].filter(Boolean) });
  });

  describe('sign-in is required', () => {
    it.each(['/api/import/athletes', '/api/import/measurements', '/api/import/parse-csv', '/api/import/photo'])(
      'POST %s answers 401 without a session',
      async (path) => {
        expect((await upload(path, null, athletesCsv('Anon'))).status).toBe(401);
        expect(await namesInDb()).not.toContain('Anon');
      },
    );

    it.each(['/api/export/athletes', '/api/export/measurements', '/api/export/teams'])(
      'GET %s answers 401 without a session',
      async (path) => {
        expect((await request(app).get(path)).status).toBe(401);
      },
    );
  });

  describe('role and organization', () => {
    it('refuses an athlete importing measurements', async () => {
      const res = await upload('/api/import/measurements', 'athlete', measurementsCsv('Athlete', teamNameA));
      expect(res.status).toBe(403);
      expect(await rowsOf(athlete.id)).toHaveLength(0);
    });

    it('refuses an athlete importing athletes', async () => {
      const res = await upload('/api/import/athletes', 'athlete', athletesCsv('Sneaky'));
      expect(res.status).toBe(403);
      expect(await namesInDb()).not.toContain('Sneaky');
    });

    it('writes no measurement for an athlete of another organization', async () => {
      const res = await upload('/api/import/measurements', 'coach', measurementsCsv('Victim', teamNameB));
      expect(res.status).toBe(200);
      expect(res.body.errors).toHaveLength(1);
      expect(await rowsOf(victimB.id)).toHaveLength(0);
    });

    it('refuses a measurement import that names another organization', async () => {
      const res = await upload('/api/import/measurements', 'coach', measurementsCsv('Athlete', teamNameA))
        .field('options', JSON.stringify({ organizationId: orgB }));
      expect(res.status).toBe(403);
      expect(await rowsOf(athlete.id)).toHaveLength(0);
    });
  });

  describe('upload limits', () => {
    it.each([
      ['a non-.csv name', 'rows.exe', 'text/csv'],
      ['a non-CSV content type', 'rows.csv', 'application/octet-stream'],
    ])('rejects %s and imports nothing', async (_label, filename, contentType) => {
      for (const path of ['/api/import/athletes', '/api/import/parse-csv']) {
        const res = await upload(path, 'coach', athletesCsv('Wrongtype'), filename, contentType);
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.body.message).toBe('Invalid file type. Only CSV files are allowed.');
      }
      expect(await namesInDb()).not.toContain('Wrongtype');
    });

    it('rejects a file over the size limit and imports nothing', async () => {
      const csv = athletesCsv('Toobig');
      const res = await upload('/api/import/athletes', 'coach', csv + ' '.repeat(MAX_FILE_BYTES + 1 - csv.length));
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.body.code).toBe('LIMIT_FILE_SIZE');
      expect(await namesInDb()).not.toContain('Toobig');
    });

    it('rejects more data rows than MAX_CSV_ROWS and imports none of them', async () => {
      vi.stubEnv('MAX_CSV_ROWS', '2');
      const res = await upload('/api/import/athletes', 'coach', athletesCsv('Rowone', 'Rowtwo', 'Rowthree'));
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('maximum row limit');
      expect(await namesInDb()).not.toContain('Rowone');
    });
  });

  describe('POST /api/import/parse-csv', () => {
    it('answers headers, mappings and at most 20 rows, and writes nothing', async () => {
      const res = await upload('/api/import/parse-csv', 'coach', athletesCsv(...Array(25).fill('Previewonly')))
        .field('type', 'athletes');
      expect(res.status).toBe(200);
      expect(res.body.headers).toEqual(['firstName', 'lastName', 'teamName']);
      expect(res.body.suggestedMappings.map((m: any) => m.systemField)).toEqual(['firstName', 'lastName', 'teamName']);
      expect(res.body.rows).toHaveLength(20);
      expect(await namesInDb()).not.toContain('Previewonly');
    });

    it('rejects a request without a file, and an empty file', async () => {
      expect((await request(app).post('/api/import/parse-csv').set('Cookie', cookies.coach)).status).toBe(400);
      expect((await upload('/api/import/parse-csv', 'coach', '\n\n')).status).toBe(400);
    });
  });

  describe('formula injection', () => {
    const FORMULAS = ['=1+1', '+1+1', '@SUM(A1)', '|calc', '%COMSPEC%'];

    it('stores imported formula names with a leading quote', async () => {
      const res = await upload('/api/import/athletes', 'coach', athletesCsv(...FORMULAS));
      expect(res.status).toBe(200);
      const names = await namesInDb();
      for (const formula of FORMULAS) {
        expect(names).toContain(`'${formula}`);
        expect(names).not.toContain(formula);
      }
    });

    it('stores an imported formula that starts with "-<digit>" with a leading quote', async () => {
      expect((await upload('/api/import/athletes', 'coach', athletesCsv('-1+1'))).status).toBe(200);
      expect(await namesInDb()).toContain("'-1+1");
    });

    it('quotes formulas already in the database when athletes and measurements are exported', async () => {
      const raw = await mk('=HYPERLINK(1)', 'x');
      await db.insert(userOrganizations).values({ userId: raw.id, organizationId: orgA, role: 'athlete' });
      await db.insert(measurements).values({
        userId: raw.id, organizationId: orgA, metric: 'VERTICAL_JUMP', value: '20', units: 'in', age: 25,
        date: '2025-03-01', submittedBy: coach.id, notes: '@SUM(A1)',
      });

      for (const kind of ['athletes', 'measurements']) {
        const res = await request(app).get(`/api/export/${kind}?organizationId=${orgA}`).set('Cookie', cookies.coach);
        expect(res.status).toBe(200);
        expect(res.text).toContain("'=HYPERLINK(1)");
        expect(res.text).not.toMatch(/(^|,)"?=HYPERLINK/m);
        if (kind === 'measurements') expect(res.text).toContain("'@SUM(A1)");
      }
    });

    it('quotes formulas in the teams export', async () => {
      const [team] = await db.insert(teams)
        .values({ name: `=1+1 ${suffix}`, organizationId: orgA, level: 'Club' }).returning();
      const res = await request(app).get(`/api/export/teams?organizationId=${orgA}`).set('Cookie', cookies.coach);
      await db.delete(teams).where(eq(teams.id, team.id));
      expect(res.text).toContain(`'=1+1 ${suffix}`);
    });
  });

  describe('column mapping', () => {
    const send = (type: 'athletes' | 'measurements', content: string, options: Record<string, unknown>, fields: Record<string, string> = {}) =>
      request(app).post(`/api/import/${type}`).set('Cookie', cookies.coach)
        .field('options', JSON.stringify({ organizationId: orgA, ...options }))
        .field(fields)
        .attach('file', Buffer.from(content), { filename: 'rows.csv', contentType: 'text/csv' });

    it('imports renamed athlete columns as mapped and leaves out the others', async () => {
      const res = await send('athletes', `Given,Family,Squad,school,gender\nMapped,${lastName},${teamNameA},Not Wanted,Female`, {
        columnMappings: { Given: 'firstName', Family: 'lastName', Squad: 'teamName', school: '' },
      });
      expect(res.body.errors).toEqual([]);
      const [row] = await db.select().from(users).where(eq(users.firstName, 'Mapped'));
      expect(row).toMatchObject({ lastName, school: null, gender: null });
    });

    it.each([
      ['no sports column', { sports: '' }, 'Basketball', 172],
      ['only names and a team', { sports: '', height: '' }, 'Basketball', 60],
      ['an empty sports cell', {}, '', 172],
      ['an unknown sport', {}, 'No Such Sport', 172],
    ])('keeps the sports of an existing athlete with %s', async (_label, unmapped, sport, height) => {
      await db.update(users).set({ sports: ['SOCCER'], height: 60 }).where(eq(users.id, athlete.id));
      const res = await send('athletes', `First,Last,Squad,sports,height\nAthlete,${lastName},${teamNameA},${sport},172`, {
        columnMappings: { First: 'firstName', Last: 'lastName', Squad: 'teamName', sports: 'sports', height: 'height', ...unmapped },
      });
      expect(res.body.errors).toEqual([]);
      const [row] = await db.select().from(users).where(eq(users.id, athlete.id));
      expect(row).toMatchObject({ sports: ['SOCCER'], height });
    });

    it('refuses a mapped column name that the file has twice', async () => {
      const columnMappings = { Given: 'firstName', lastName: 'lastName', Squad: 'teamName' };
      const twice = await send('athletes', `Given,Given,lastName,Squad\nTwice,Other,${lastName},${teamNameA}`, { columnMappings });
      expect(twice.status).toBe(400);
      expect(twice.body.message).toContain('"Given"');
      expect(await namesInDb()).not.toContain('Other');
      const unmapped = await send('athletes', `Given,lastName,Squad,x,x\nOnce,${lastName},${teamNameA},1,2`, { columnMappings });
      expect(unmapped.body.errors).toEqual([]);
    });

    it('checks the teams of the mapped column in the preview', async () => {
      const res = await send('athletes', `Given,Family,Squad\nPreview,${lastName},No Such ${suffix}`, {
        columnMappings: { Given: 'firstName', Family: 'lastName', Squad: 'teamName' },
      }, { preview: 'true' });
      expect(res.body.missingTeams).toMatchObject([{ teamName: `No Such ${suffix}`, athleteNames: [`Preview ${lastName}`] }]);
      expect(await namesInDb()).not.toContain('Preview');
    });

    it('imports renamed measurement columns', async () => {
      const res = await send('measurements', `Given,Family,Squad,Day,Test,Result\nAthlete,${lastName},${teamNameA},2025-04-02,VERTICAL_JUMP,27`, {
        columnMappings: { Given: 'firstName', Family: 'lastName', Squad: 'teamName', Day: 'date', Test: 'metric', Result: 'value' },
      });
      expect(res.body.errors).toEqual([]);
      expect((await rowsOf(athlete.id)).map(r => [r.date, Number(r.value)])).toContainEqual(['2025-04-02', 27]);
    });

    it.each([
      ['two columns for one field', { firstName: 'firstName', Given: 'firstName' }],
      ['a list', ['firstName']],
      ['a field that is not text', { Given: 1 }],
    ])('refuses %s', async (_label, columnMappings) => {
      const res = await send('athletes', `firstName,Given,lastName\nRefused,Refused,${lastName}`, { columnMappings });
      expect(res.status).toBe(400);
      expect(await namesInDb()).not.toContain('Refused');
    });

    it('suggests each field once, for the exact name first', async () => {
      const res = await request(app).post('/api/import/parse-csv').set('Cookie', cookies.coach).field('type', 'measurements')
        .attach('file', Buffer.from('birthDate,Date,First Name,\n2008-01-01,2025-01-01,Al,'), { filename: 'rows.csv', contentType: 'text/csv' });
      expect(res.body.suggestedMappings.map((m: any) => [m.csvColumn, m.systemField])).toEqual([['Date', 'date'], ['First Name', 'firstName']]);
    });
  });
});
