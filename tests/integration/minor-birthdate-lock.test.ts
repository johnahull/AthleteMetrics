/**
 * A minor (under 18 per the birth date or birth year on file) must not change or clear their own birth date.
 * One test per self-write path; the shared rule is isOwnBirthDateLocked (packages/shared/coppa-utils.ts).
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { users, organizations, userOrganizations, invitations, teams } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { adultBirthDate, exactlyAge, minorBirthDate } from '../shared/age-helpers';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PREFIX = 'minordob_';
const PASSWORD = 'ValidPass1!!';
const MINOR_DOB = minorBirthDate();
const MINOR_YEAR = Number(MINOR_DOB.slice(0, 4));
const ADULT_DOB = adultBirthDate();

type Role = 'org_admin' | 'coach' | 'athlete';
let app: Express;
let hash: string;
let orgA: string;
let orgB: string;
const teamName = `${PREFIX}team`;

const uid = () => crypto.randomBytes(5).toString('hex');

async function makeUser(
  memberships: Array<[string, Role]>,
  opts: { birthDate?: string | null; birthYear?: number | null; isSiteAdmin?: boolean } = {},
) {
  const suffix = uid();
  const birthDate = opts.birthDate === undefined ? MINOR_DOB : opts.birthDate;
  const [user] = await db.insert(users).values({
    username: `${PREFIX}${suffix}`,
    firstName: 'Minor',
    lastName: `Dob${suffix}`,
    fullName: `Minor Dob${suffix}`,
    emails: [`${PREFIX}${suffix}@example.com`],
    password: hash,
    birthDate,
    birthYear: opts.birthYear === undefined ? (birthDate ? Number(birthDate.slice(0, 4)) : null) : opts.birthYear,
    isSiteAdmin: opts.isSiteAdmin ?? false,
    isEmailVerified: true,
  }).returning();
  for (const [organizationId, role] of memberships) {
    await db.insert(userOrganizations).values({ userId: user.id, organizationId, role });
  }
  return user;
}

async function signedIn(user: { username: string }) {
  const agent = request.agent(app);
  expect((await agent.post('/api/auth/login').send({ username: user.username, password: PASSWORD })).status).toBe(200);
  return agent;
}

const reload = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0];

async function invite(email: string, invitedBy: string, role: Role, birthDate?: string) {
  const raw = crypto.randomUUID();
  await db.insert(invitations).values({
    email, firstName: 'Minor', lastName: 'Dob', organizationId: orgB, teamIds: [], role, invitedBy, birthDate,
    token: crypto.createHash('sha256').update(raw).digest('hex'),
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return raw;
}

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  hash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  [{ id: orgA }] = await db.insert(organizations).values({ name: `${PREFIX}A_${uid()}` }).returning();
  [{ id: orgB }] = await db.insert(organizations).values({ name: `${PREFIX}B_${uid()}` }).returning();
  await db.insert(teams).values({ name: teamName, organizationId: orgA, level: 'Club' });
});

afterAll(async () => {
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgA, orgB].filter(Boolean) });
});

describe('PUT /api/athletes/:id', () => {
  it.each([['another date', ADULT_DOB], ['another minor date', exactlyAge(15)], ['an empty date', '']])(
    'refuses a minor changing their own birth date to %s, and writes nothing', async (_label, birthDate) => {
      const minor = await makeUser([[orgA, 'athlete']]);
      const res = await (await signedIn(minor)).put(`/api/athletes/${minor.id}`).send({ birthDate, school: 'Changed' });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/birth date/i);
      const after = await reload(minor.id);
      expect(after.birthDate).toBe(MINOR_DOB);
      expect(after.birthYear).toBe(MINOR_YEAR);
      expect(after.school).toBeNull();
    });

  it('refuses a 17-year-old, allows someone who is 18 today', async () => {
    const seventeen = await makeUser([[orgA, 'athlete']], { birthDate: exactlyAge(17) });
    const eighteen = await makeUser([[orgA, 'athlete']], { birthDate: exactlyAge(18) });
    expect((await (await signedIn(seventeen)).put(`/api/athletes/${seventeen.id}`).send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await (await signedIn(eighteen)).put(`/api/athletes/${eighteen.id}`).send({ birthDate: ADULT_DOB })).status).toBe(200);
    expect((await reload(eighteen.id)).birthDate).toBe(ADULT_DOB);
  });

  it.each<[string, Role]>([['coach', 'coach'], ['org admin', 'org_admin']])(
    'refuses a minor who is also a %s in another organization', async (_label, role) => {
      const minor = await makeUser([[orgA, role], [orgB, 'athlete']]);
      expect((await (await signedIn(minor)).put(`/api/athletes/${minor.id}`).send({ birthDate: ADULT_DOB })).status).toBe(403);
      expect((await reload(minor.id)).birthDate).toBe(MINOR_DOB);
    });

  it('refuses a minor who is a site admin', async () => {
    const minor = await makeUser([[orgA, 'athlete']], { isSiteAdmin: true });
    expect((await (await signedIn(minor)).put(`/api/athletes/${minor.id}`).send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await reload(minor.id)).birthDate).toBe(MINOR_DOB);
  });

  it('saves other fields when the form resends the unchanged birth date', async () => {
    const minor = await makeUser([[orgA, 'athlete']]);
    const res = await (await signedIn(minor)).put(`/api/athletes/${minor.id}`).send({ birthDate: MINOR_DOB, school: 'Same Date High' });
    expect(res.status).toBe(200);
    expect(await reload(minor.id)).toMatchObject({ birthDate: MINOR_DOB, school: 'Same Date High' });
  });

  it('ignores a birthYear sent by a minor', async () => {
    const minor = await makeUser([[orgA, 'athlete']]);
    await (await signedIn(minor)).put(`/api/athletes/${minor.id}`).send({ birthYear: 1990, school: 'Year High' });
    expect((await reload(minor.id)).birthYear).toBe(MINOR_YEAR);
  });

  it('lets a coach, an org admin and a site admin correct it, and an adult change their own', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const admin = await makeUser([[orgA, 'org_admin']], { birthDate: ADULT_DOB });
    const site = await makeUser([], { birthDate: ADULT_DOB, isSiteAdmin: true });
    for (const editor of [coach, admin, site]) {
      const minor = await makeUser([[orgA, 'athlete']]);
      expect((await (await signedIn(editor)).put(`/api/athletes/${minor.id}`).send({ birthDate: '2009-02-03' })).status).toBe(200);
      expect((await reload(minor.id)).birthDate).toBe('2009-02-03');
    }
    expect((await (await signedIn(coach)).put(`/api/athletes/${coach.id}`).send({ birthDate: '1991-02-03' })).status).toBe(200);
  });

  it('lets a user with no birth date set a minor one once, then locks it', async () => {
    // A coach: the profile gate does not stop them from reaching this route without a birth date
    const user = await makeUser([[orgA, 'coach']], { birthDate: null });
    const agent = await signedIn(user);
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: MINOR_DOB })).status).toBe(200);
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await reload(user.id)).birthDate).toBe(MINOR_DOB);
  });

  it('refuses a birth date that contradicts a minor birth year on file', async () => {
    const user = await makeUser([[orgA, 'coach']], { birthDate: null, birthYear: MINOR_YEAR });
    const agent = await signedIn(user);
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: MINOR_DOB })).status).toBe(200);
  });

  it('clears the birth year with the date, so a cleared athlete can set a new date once', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']]);
    expect((await (await signedIn(coach)).put(`/api/athletes/${minor.id}`).send({ birthDate: '' })).status).toBe(200);
    expect(await reload(minor.id)).toMatchObject({ birthDate: null, birthYear: null });
    const res = await (await signedIn(minor)).post('/api/profile/complete').send({ birthDate: exactlyAge(15) });
    expect(res.status).toBe(200);
  });
});

describe('PUT /api/profile', () => {
  it('ignores birthDate and birthYear', async () => {
    const minor = await makeUser([[orgA, 'athlete']]);
    await (await signedIn(minor)).put('/api/profile').send({ firstName: 'Renamed', birthDate: ADULT_DOB, birthYear: 1990 });
    expect(await reload(minor.id)).toMatchObject({ firstName: 'Renamed', birthDate: MINOR_DOB, birthYear: MINOR_YEAR });
  });
});

describe('POST /api/profile/complete', () => {
  it('refuses a birth date that contradicts a minor birth year on file', async () => {
    const minor = await makeUser([[orgA, 'athlete']], { birthDate: null, birthYear: MINOR_YEAR });
    const agent = await signedIn(minor);
    expect((await agent.post('/api/profile/complete').send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await reload(minor.id)).birthDate).toBeNull();
    expect((await agent.post('/api/profile/complete').send({ birthDate: MINOR_DOB })).status).toBe(200);
  });
});

describe('POST /api/invitations/:token/accept on an existing account', () => {
  const body = (birthDate: string) => ({ firstName: 'Minor', lastName: 'Dob', legalAcceptedAt: new Date().toISOString(), birthDate });

  it('keeps the birth date on file', async () => {
    const admin = await makeUser([[orgB, 'org_admin']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']]);
    const token = await invite(minor.emails[0], admin.id, 'athlete');
    expect((await (await signedIn(minor)).post(`/api/invitations/${token}/accept`).send(body(ADULT_DOB))).status).toBeLessThan(300);
    expect((await reload(minor.id)).birthDate).toBe(MINOR_DOB);
  });

  it('refuses a birth date that contradicts a minor birth year on file, without using the invitation', async () => {
    const admin = await makeUser([[orgB, 'org_admin']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'coach']], { birthDate: null, birthYear: MINOR_YEAR });
    const token = await invite(minor.emails[0], admin.id, 'athlete');
    const agent = await signedIn(minor);
    expect((await agent.post(`/api/invitations/${token}/accept`).send(body(ADULT_DOB))).status).toBe(403);
    expect((await reload(minor.id)).birthDate).toBeNull();
    expect((await agent.post(`/api/invitations/${token}/accept`).send(body(MINOR_DOB))).status).toBeLessThan(300);
    expect((await reload(minor.id)).birthDate).toBe(MINOR_DOB);
  });
});

describe('POST /api/import/athletes', () => {
  const importRow = async (editor: { username: string }, target: { firstName: string; lastName: string }, birthDate: string) =>
    (await signedIn(editor)).post('/api/import/athletes')
      .field('options', JSON.stringify({ organizationId: orgA, athleteMode: 'smart_import', teamHandling: 'require_existing' }))
      .attach('file', Buffer.from(
        `firstName,lastName,birthDate,teamName,school\n${target.firstName},${target.lastName},${birthDate},${teamName},Import High`,
      ), 'athletes.csv');

  it("keeps a minor importer's own birth date, warns, and saves the rest of the row", async () => {
    // A site admin who is an athlete here: the importer can match their own row
    const minor = await makeUser([[orgA, 'athlete']], { isSiteAdmin: true });
    const res = await importRow(minor, minor, ADULT_DOB);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body.warnings)).toMatch(/birth date/i);
    expect(await reload(minor.id)).toMatchObject({ birthDate: MINOR_DOB, school: 'Import High' });
  });

  it("keeps a minor importer's birth date and year when the cell is empty or only a birth year is given", async () => {
    const minor = await makeUser([[orgA, 'athlete']], { isSiteAdmin: true });
    const res = await (await signedIn(minor)).post('/api/import/athletes')
      .field('options', JSON.stringify({ organizationId: orgA, athleteMode: 'smart_import', teamHandling: 'require_existing' }))
      .attach('file', Buffer.from(
        `firstName,lastName,birthDate,birthYear,teamName,school\n${minor.firstName},${minor.lastName},,1990,${teamName},Import High`,
      ), 'athletes.csv');
    expect(res.status).toBe(200);
    expect(await reload(minor.id)).toMatchObject({ birthDate: MINOR_DOB, birthYear: MINOR_YEAR, school: 'Import High' });
  });

  it('still lets a coach correct an athlete by import', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']]);
    expect((await importRow(coach, minor, '2009-02-03')).status).toBe(200);
    expect((await reload(minor.id)).birthDate).toBe('2009-02-03');
  });
});
