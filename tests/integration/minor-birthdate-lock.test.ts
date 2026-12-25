/**
 * A minor (under 18 per the birth date or birth year on file) must not change or clear their own birth date, and an
 * account known to be a minor's (isMinor, consent status, parent email) must not enter an adult one as its first.
 * One test per self-write path; the shared rule is isOwnBirthDateLocked (packages/shared/coppa-utils.ts).
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { arrayContains, eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { users, organizations, userOrganizations, invitations, teams } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { OWN_BIRTH_DATE_LOCKED_MESSAGE } from '@shared/coppa-utils';
import { adultBirthDate, exactlyAge, minorBirthDate } from '../shared/age-helpers';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { coppaService } from '../../packages/api/services/coppa-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PREFIX = 'minordob_';
const PASSWORD = 'ValidPass1!!';
const MINOR_DOB = minorBirthDate();
const MINOR_YEAR = Number(MINOR_DOB.slice(0, 4));
const ADULT_DOB = adultBirthDate();

type Role = 'org_admin' | 'coach' | 'athlete';
type Evidence = { isMinor?: boolean; coppaStatus?: 'not_applicable' | 'consented' | 'consent_revoked'; parentEmail?: string | null };
const PARENT_EMAIL = `${PREFIX}parent@example.com`;
/** What the server can hold that marks an account with no birth date as a minor's */
const EVIDENCE: Array<[string, Evidence]> = [
  ['isMinor', { isMinor: true }], ['a consent status', { coppaStatus: 'consented' }], ['a parent email', { parentEmail: PARENT_EMAIL }],
];
let app: Express;
let hash: string;
let orgA: string;
let orgB: string;
const teamName = `${PREFIX}team`;

const uid = () => crypto.randomBytes(5).toString('hex');

async function makeUser(
  memberships: Array<[string, Role]>,
  opts: { birthDate?: string | null; birthYear?: number | null; isSiteAdmin?: boolean } & Evidence = {},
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
    isMinor: opts.isMinor,
    coppaStatus: opts.coppaStatus,
    parentEmail: opts.parentEmail,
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

async function invite(email: string, invitedBy: string, role: Role, birthDate?: string, parentEmail?: string) {
  const raw = crypto.randomUUID();
  await db.insert(invitations).values({
    email, firstName: 'Minor', lastName: 'Dob', organizationId: orgB, teamIds: [], role, invitedBy, birthDate, parentEmail,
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
  await purgeTestRows({ usernameLike: [`${PREFIX}%`, `${PREFIX.replace('_', '')}created%`], orgIds: [orgA, orgB].filter(Boolean) });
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

  it('refuses a minor site admin with only a birth year on file, also after sending an empty date', async () => {
    const user = await makeUser([[orgA, 'athlete']], { birthDate: null, birthYear: MINOR_YEAR, isSiteAdmin: true });
    const agent = await signedIn(user);
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: '' })).status).toBe(200);
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect(await reload(user.id)).toMatchObject({ birthDate: null, birthYear: MINOR_YEAR });
  });

  // Impersonating a coach never gets this far: nobody but a site admin may edit a site admin's record
  it.each([['a birth date', MINOR_DOB], ['only a birth year', null]])(
    'refuses a minor site admin with %s on file who impersonates another site admin to change their own', async (_label, birthDate) => {
    const staff = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB, isSiteAdmin: true });
    const minor = await makeUser([[orgA, 'athlete']], { birthDate, birthYear: MINOR_YEAR, isSiteAdmin: true });
    const agent = await signedIn(minor);
    expect((await agent.post(`/api/admin/impersonate/${staff.id}`)).status).toBe(200);
    const res = await agent.put(`/api/athletes/${minor.id}`).send({ birthDate: ADULT_DOB });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe(OWN_BIRTH_DATE_LOCKED_MESSAGE);
    expect((await reload(minor.id)).birthDate).toBe(birthDate);
  });

  it('clears the birth year with the date, so a cleared athlete can set a new date once', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']]);
    expect((await (await signedIn(coach)).put(`/api/athletes/${minor.id}`).send({ birthDate: '' })).status).toBe(200);
    expect(await reload(minor.id)).toMatchObject({ birthDate: null, birthYear: null });
    const res = await (await signedIn(minor)).post('/api/profile/complete').send({ birthDate: exactlyAge(15) });
    expect(res.status).toBe(200);
  });

  it.each(EVIDENCE)('refuses an adult first birth date when only %s is on file, allows a minor one', async (_label, evidence) => {
    const user = await makeUser([[orgA, 'coach']], { birthDate: null, ...evidence });
    const agent = await signedIn(user);
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: ADULT_DOB, school: 'Changed' })).status).toBe(403);
    expect(await reload(user.id)).toMatchObject({ birthDate: null, birthYear: null, school: null });
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: MINOR_DOB })).status).toBe(200);
  });

  it('lets a coach with an adult birth year and a parent email on file enter their birth date', async () => {
    const adult = await makeUser([[orgA, 'coach']], { birthDate: null, birthYear: Number(ADULT_DOB.slice(0, 4)), parentEmail: PARENT_EMAIL });
    expect((await (await signedIn(adult)).put(`/api/athletes/${adult.id}`).send({ birthDate: ADULT_DOB })).status).toBe(200);
    expect((await reload(adult.id)).birthDate).toBe(ADULT_DOB);
  });

  it('does not let a flagged minor enter an adult date after staff cleared theirs', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']], { isMinor: true });
    expect((await (await signedIn(coach)).put(`/api/athletes/${minor.id}`).send({ birthDate: '' })).status).toBe(200);
    expect(await reload(minor.id)).toMatchObject({ birthDate: null, isMinor: true });
    expect((await (await signedIn(minor)).post('/api/profile/complete').send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await reload(minor.id)).birthDate).toBeNull();
  });

  it('way out: staff enter the adult date of a wrongly flagged athlete, who then passes the profile gate', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const adult = await makeUser([[orgA, 'athlete']], { birthDate: null, isMinor: true, coppaStatus: 'consented', parentEmail: PARENT_EMAIL });
    const agent = await signedIn(adult);
    expect((await agent.post('/api/profile/complete').send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await agent.get('/api/teams')).body?.code).toBe('profile_incomplete');

    expect((await (await signedIn(coach)).put(`/api/athletes/${adult.id}`).send({ birthDate: ADULT_DOB })).status).toBe(200);
    expect(await reload(adult.id)).toMatchObject({ birthDate: ADULT_DOB, isMinor: false, coppaStatus: 'consented' });
    expect((await (await signedIn(adult)).get('/api/teams')).body?.code).not.toBe('profile_incomplete');
  });

  it('flags the account when staff enter a minor date, and ignores an isMinor in the body', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const athlete = await makeUser([[orgA, 'athlete']], { birthDate: null });
    const agent = await signedIn(coach);
    expect((await agent.put(`/api/athletes/${athlete.id}`).send({ birthDate: MINOR_DOB, isMinor: false })).status).toBe(200);
    expect((await reload(athlete.id)).isMinor).toBe(true);
    expect((await agent.put(`/api/athletes/${athlete.id}`).send({ isMinor: false, school: 'X' })).status).toBe(200);
    expect((await reload(athlete.id)).isMinor).toBe(true);
  });

  it.each(EVIDENCE)('refuses an adult clearing their own birth date when %s is on file: they could not enter it again', async (_label, evidence) => {
    const adult = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB, ...evidence });
    const agent = await signedIn(adult);
    const res = await agent.put(`/api/athletes/${adult.id}`).send({ birthDate: '', school: 'Changed' });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/cannot remove your birth date/i);
    expect(await reload(adult.id)).toMatchObject({ birthDate: ADULT_DOB, school: null });
    expect((await agent.put(`/api/athletes/${adult.id}`).send({ birthDate: '1991-02-03' })).status).toBe(200);
  });

  it('lets an adult with no evidence of a minor clear their own birth date', async () => {
    const adult = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    expect((await (await signedIn(adult)).put(`/api/athletes/${adult.id}`).send({ birthDate: '' })).status).toBe(200);
    expect((await reload(adult.id)).birthDate).toBeNull();
  });

  it('flags the account when staff clear an under-18 date, so an adult one cannot follow; an adult date leaves no flag', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']]); // isMinor never set
    const adult = await makeUser([[orgA, 'athlete']], { birthDate: ADULT_DOB });
    const agent = await signedIn(coach);
    for (const user of [minor, adult]) expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: '' })).status).toBe(200);
    expect(await reload(minor.id)).toMatchObject({ birthDate: null, isMinor: true });
    expect(await reload(adult.id)).toMatchObject({ birthDate: null, isMinor: false });
    expect((await (await signedIn(minor)).post('/api/profile/complete').send({ birthDate: ADULT_DOB })).status).toBe(403);
  });

  it('repairs a wrong flag when staff resend the unchanged date, but not when the user does', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']], { isMinor: false });
    const adult = await makeUser([[orgA, 'athlete']], { birthDate: ADULT_DOB, isMinor: true });
    const agent = await signedIn(coach);
    expect((await (await signedIn(adult)).put(`/api/athletes/${adult.id}`).send({ birthDate: ADULT_DOB })).status).toBe(200);
    expect((await reload(adult.id)).isMinor).toBe(true);
    for (const user of [minor, adult]) expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: user.birthDate })).status).toBe(200);
    expect((await reload(minor.id)).isMinor).toBe(true);
    expect((await reload(adult.id)).isMinor).toBe(false);
  });

  it('does not touch the flag when the coach manages only one of the organizations', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const adult = await makeUser([[orgA, 'athlete'], [orgB, 'athlete']], { birthDate: ADULT_DOB, isMinor: true });
    expect((await (await signedIn(coach)).put(`/api/athletes/${adult.id}`).send({ birthDate: ADULT_DOB })).status).toBe(200);
    expect((await reload(adult.id)).isMinor).toBe(true);
  });

  it('answers a future date on the own flagged record with 400', async () => {
    const user = await makeUser([[orgA, 'coach']], { birthDate: null, isMinor: true });
    expect((await (await signedIn(user)).put(`/api/athletes/${user.id}`).send({ birthDate: '2999-01-01' })).status).toBe(400);
    expect((await reload(user.id)).birthDate).toBeNull();
  });

  it.each([['signed in as themself', false], ['impersonating another site admin', true]])(
    'refuses a site admin clearing their own parent email while no birth date is on file, %s', async (_label, impersonate) => {
      const other = await makeUser([], { birthDate: ADULT_DOB, isSiteAdmin: true });
      const user = await makeUser([[orgA, 'athlete']], { birthDate: null, parentEmail: PARENT_EMAIL, isSiteAdmin: true });
      const agent = await signedIn(user);
      if (impersonate) expect((await agent.post(`/api/admin/impersonate/${other.id}`)).status).toBe(200);
      expect((await agent.put(`/api/athletes/${user.id}`).send({ parentEmail: null })).status).toBe(403);
      expect((await reload(user.id)).parentEmail).toBe(PARENT_EMAIL);
      expect((await agent.put(`/api/athletes/${user.id}`).send({ parentEmail: PARENT_EMAIL, school: 'Same' })).status).toBe(200);
    });

  it('lets another org admin clear the parent email of a user with no birth date', async () => {
    const admin = await makeUser([[orgA, 'org_admin']], { birthDate: ADULT_DOB });
    const user = await makeUser([[orgA, 'athlete']], { birthDate: null, parentEmail: PARENT_EMAIL });
    expect((await (await signedIn(admin)).put(`/api/athletes/${user.id}`).send({ parentEmail: null })).status).toBe(200);
    expect((await reload(user.id)).parentEmail).toBeNull();
  });
});

describe('PUT /api/profile', () => {
  it('refuses a coach clearing their parent email to then enter an adult birth date', async () => {
    const user = await makeUser([[orgA, 'coach']], { birthDate: null, parentEmail: PARENT_EMAIL });
    const agent = await signedIn(user);
    expect((await agent.put('/api/profile').send({ firstName: 'Changed', parentEmail: null })).status).toBe(403);
    expect(await reload(user.id)).toMatchObject({ firstName: 'Minor', parentEmail: PARENT_EMAIL });
    expect((await agent.put(`/api/athletes/${user.id}`).send({ birthDate: ADULT_DOB })).status).toBe(403);
    expect((await agent.put('/api/profile').send({ firstName: 'Changed' })).status).toBe(200);
  });

  it('lets a user with a birth date on file, or with no parent email, send an empty one', async () => {
    const adult = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB, parentEmail: PARENT_EMAIL });
    const none = await makeUser([[orgA, 'coach']], { birthDate: null });
    for (const user of [adult, none]) {
      expect((await (await signedIn(user)).put('/api/profile').send({ parentEmail: null })).status).toBe(200);
      expect((await reload(user.id)).parentEmail).toBeNull();
    }
  });

  it('ignores birthDate and birthYear', async () => {
    const minor = await makeUser([[orgA, 'athlete']]);
    await (await signedIn(minor)).put('/api/profile').send({ firstName: 'Renamed', birthDate: ADULT_DOB, birthYear: 1990 });
    expect(await reload(minor.id)).toMatchObject({ firstName: 'Renamed', birthDate: MINOR_DOB, birthYear: MINOR_YEAR });
  });
});

describe('POST /api/profile/complete', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(EVIDENCE)('refuses an adult first birth date when only %s is on file, then accepts a minor one', async (_label, evidence) => {
    const minor = await makeUser([[orgA, 'athlete']], { birthDate: null, ...evidence });
    const agent = await signedIn(minor);
    for (const birthDate of ['0090-01-01', '1899-01-01', '2012-02-30', '2999-01-01']) {
      const res = await agent.post('/api/profile/complete').send({ birthDate });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/invalid date/i);
    }
    for (const birthDate of [ADULT_DOB, exactlyAge(18)]) {
      const res = await agent.post('/api/profile/complete').send({ birthDate });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/set up as under 18/i);
    }
    expect(await reload(minor.id)).toEqual(expect.objectContaining({ birthDate: null, birthYear: null, ...evidence }));
    expect((await agent.post('/api/profile/complete').send({ birthDate: exactlyAge(17) })).status).toBe(200);
  });

  it('accepts an adult birth date when there is no evidence of a minor (OAuth-style account)', async () => {
    const adult = await makeUser([], { birthDate: null });
    expect((await (await signedIn(adult)).post('/api/profile/complete').send({ birthDate: ADULT_DOB })).status).toBe(200);
    expect(await reload(adult.id)).toMatchObject({ birthDate: ADULT_DOB, isMinor: false });
  });

  // Known limit: the lock proves "under 18", not the age. A date is self-declared, so a child under 13 can claim 13-17
  // and skip parental consent. Change this test if that is ever closed.
  it('known limit: a flagged account may still claim to be 13-17, which starts no consent', async () => {
    const child = await makeUser([[orgA, 'athlete']], { birthDate: null, isMinor: true });
    expect((await (await signedIn(child)).post('/api/profile/complete').send({ birthDate: exactlyAge(13) })).status).toBe(200);
    expect(await reload(child.id)).toMatchObject({ birthDate: exactlyAge(13), coppaStatus: 'not_applicable' });
  });

  it('keeps the minor flag when starting consent fails, so an adult date cannot follow', async () => {
    const child = await makeUser([[orgA, 'athlete']], { birthDate: null });
    const agent = await signedIn(child);
    vi.spyOn(coppaService, 'initiateConsent').mockResolvedValueOnce({ success: false, error: 'x' } as any);
    expect((await agent.post('/api/profile/complete').send({ birthDate: exactlyAge(10), parentEmail: PARENT_EMAIL })).status).toBe(500);
    expect(await reload(child.id)).toMatchObject({ birthDate: null, birthYear: null, coppaStatus: 'not_applicable', isMinor: true });
    expect((await agent.post('/api/profile/complete').send({ birthDate: ADULT_DOB })).status).toBe(403);
  });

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

  /** Sends the invitation through the API; the link is only emailed, so the stored token is replaced with a known one. */
  async function inviteThroughApi(inviter: Awaited<ReturnType<typeof signedIn>>, email: string) {
    const created = await inviter.post('/api/invitations')
      .send({ email, firstName: 'Minor', lastName: 'Dob', role: 'athlete', organizationId: orgB, birthDate: ADULT_DOB });
    expect(created.status).toBe(201);
    const raw = crypto.randomUUID();
    await db.update(invitations).set({ token: crypto.createHash('sha256').update(raw).digest('hex') }).where(eq(invitations.email, email));
    return raw;
  }

  it('refuses the birth date on an invitation the minor sent to themself before leaving the organization', async () => {
    await makeUser([[orgB, 'org_admin']], { birthDate: ADULT_DOB }); // so the minor is not the last admin
    const minor = await makeUser([[orgB, 'org_admin']], { birthDate: null, birthYear: MINOR_YEAR });
    const agent = await signedIn(minor);
    const token = await inviteThroughApi(agent, minor.emails[0]);
    expect((await agent.delete(`/api/organizations/${orgB}/users/${minor.id}`)).status).toBeLessThan(300);

    const res = await (await signedIn(minor)).post(`/api/invitations/${token}/accept`).send(body(ADULT_DOB));
    expect(res.status).toBe(403);
    expect(await reload(minor.id)).toMatchObject({ birthDate: null, birthYear: MINOR_YEAR });
  });

  it('still accepts a birth date entered by other staff that corrects the birth year on file', async () => {
    const admin = await makeUser([[orgB, 'org_admin']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'coach']], { birthDate: null, birthYear: MINOR_YEAR });
    const token = await inviteThroughApi(await signedIn(admin), minor.emails[0]);
    expect((await (await signedIn(minor)).post(`/api/invitations/${token}/accept`).send(body(MINOR_DOB))).status).toBeLessThan(300);
    expect((await reload(minor.id)).birthDate).toBe(ADULT_DOB);
  });
});

describe('POST /api/invitations/:token/accept with evidence of a minor but no birth date', () => {
  const accept = (agent: ReturnType<typeof request.agent>, token: string, birthDate: string, extra: object = {}) =>
    agent.post(`/api/invitations/${token}/accept`)
      .send({ firstName: 'Minor', lastName: 'Dob', legalAcceptedAt: new Date().toISOString(), birthDate, ...extra });
  const credentials = () => ({ username: `${PREFIX}${uid()}`, password: PASSWORD });
  const usersWith = (email: string) => db.select().from(users).where(arrayContains(users.emails, [email]));
  const makeAdmin = () => makeUser([[orgB, 'org_admin']], { birthDate: ADULT_DOB });

  it('new account: refuses an adult form date when the invitation has a parent email, and keeps the invitation usable', async () => {
    const email = `${PREFIX}${uid()}@example.com`;
    const token = await invite(email, (await makeAdmin()).id, 'athlete', undefined, PARENT_EMAIL);
    const agent = request.agent(app);
    const refused = await accept(agent, token, ADULT_DOB, credentials());
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(OWN_BIRTH_DATE_LOCKED_MESSAGE);
    for (const unusable of ['0090-01-01', '1899-01-01', '2999-01-01']) {
      const res = await accept(agent, token, unusable, credentials());
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/invalid date of birth/i);
    }
    expect(await usersWith(email)).toHaveLength(0);
    expect((await accept(agent, token, exactlyAge(15), credentials())).status).toBeLessThan(300);
    expect(await usersWith(email)).toMatchObject([{ birthDate: exactlyAge(15), isMinor: true }]);
  });

  it('new account: accepts an adult form date when nothing marks a minor', async () => {
    const email = `${PREFIX}${uid()}@example.com`;
    const token = await invite(email, (await makeAdmin()).id, 'athlete');
    expect((await accept(request.agent(app), token, ADULT_DOB, credentials())).status).toBeLessThan(300);
    expect(await usersWith(email)).toMatchObject([{ birthDate: ADULT_DOB, isMinor: false }]);
  });

  it('new account: accepts the adult date staff entered on an invitation with a parent email', async () => {
    const email = `${PREFIX}${uid()}@example.com`;
    const token = await invite(email, (await makeAdmin()).id, 'athlete', ADULT_DOB, PARENT_EMAIL);
    expect((await accept(request.agent(app), token, MINOR_DOB, credentials())).status).toBeLessThan(300);
    expect(await usersWith(email)).toMatchObject([{ birthDate: ADULT_DOB }]);
  });

  it.each<[string, Evidence, string | undefined]>([
    ...EVIDENCE.map(([label, evidence]): [string, Evidence, undefined] => [`${label} on the account`, evidence, undefined]),
    ['a parent email on the invitation', {}, PARENT_EMAIL],
    ['a parent email on the invitation and an empty one on the account', { parentEmail: '' }, PARENT_EMAIL],
  ])('existing account: refuses an adult form date with %s', async (_label, evidence, invitedParent) => {
    const user = await makeUser([[orgA, 'coach']], { birthDate: null, ...evidence });
    const token = await invite(user.emails[0], (await makeAdmin()).id, 'athlete', undefined, invitedParent);
    const agent = await signedIn(user);
    expect((await accept(agent, token, ADULT_DOB)).status).toBe(403);
    expect((await reload(user.id)).birthDate).toBeNull();
    expect((await accept(agent, token, MINOR_DOB)).status).toBeLessThan(300);
  });

  it('existing account: accepts the adult date other staff entered, and clears the flag', async () => {
    const user = await makeUser([[orgA, 'coach']], { birthDate: null, isMinor: true });
    const token = await invite(user.emails[0], (await makeAdmin()).id, 'athlete', ADULT_DOB);
    expect((await accept(await signedIn(user), token, MINOR_DOB)).status).toBeLessThan(300);
    expect(await reload(user.id)).toMatchObject({ birthDate: ADULT_DOB, isMinor: false });
  });

  it('tells an account whose consent was revoked about the consent, not about the birth date', async () => {
    // Unclaimed, so it is accepted without signing in (sign-in refuses this status)
    const user = await makeUser([[orgB, 'athlete']], { birthDate: null, coppaStatus: 'consent_revoked' });
    await db.update(users).set({ password: 'INVITATION_PENDING' }).where(eq(users.id, user.id));
    const token = await invite(user.emails[0], (await makeAdmin()).id, 'athlete');
    const res = await accept(request.agent(app), token, ADULT_DOB, credentials());
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/consent for this account was revoked/i);
  });
});

describe('POST /api/import/athletes', () => {
  const importRow = async (editor: { username: string }, target: { firstName: string; lastName: string }, birthDate: string) =>
    sendRow(await signedIn(editor), target, birthDate);
  const sendRow = (agent: Awaited<ReturnType<typeof signedIn>>, target: { firstName: string; lastName: string }, birthDate: string) =>
    agent.post('/api/import/athletes')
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

  it.each([['signed in as themself', false], ['impersonating a coach', true]])(
    'keeps the birth year of a minor site admin with no birth date, %s', async (_label, impersonate) => {
      const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
      const minor = await makeUser([[orgA, 'athlete']], { birthDate: null, birthYear: MINOR_YEAR, isSiteAdmin: true });
      const agent = await signedIn(minor);
      if (impersonate) expect((await agent.post(`/api/admin/impersonate/${coach.id}`)).status).toBe(200);
      const res = await sendRow(agent, minor, ADULT_DOB);
      expect(res.status).toBe(200);
      expect(await reload(minor.id)).toMatchObject({ birthDate: null, birthYear: MINOR_YEAR, school: 'Import High' });
    });

  it('keeps the birth date of a flagged importer with none on file empty, warns, and saves the rest of the row', async () => {
    const minor = await makeUser([[orgA, 'athlete']], { birthDate: null, isMinor: true, isSiteAdmin: true });
    const res = await importRow(minor, minor, ADULT_DOB);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body.warnings)).toMatch(/birth date/i);
    expect(await reload(minor.id)).toMatchObject({ birthDate: null, school: 'Import High' });
  });

  it.each([
    ['a minor date', MINOR_DOB, false, true],
    ['an adult date', ADULT_DOB, true, false],
    ['an adult date in another format', '1/2/1990', true, false],
  ])('sets the minor flag from %s in a staff import, on an existing athlete', async (_label, birthDate, before, after) => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const athlete = await makeUser([[orgA, 'athlete']], { birthDate: null, isMinor: before });
    const res = await importRow(coach, athlete, birthDate);
    expect(res.status).toBe(200);
    expect(res.body.errors).toEqual([]);
    expect((await reload(athlete.id)).isMinor).toBe(after);
  });

  it('sets the minor flag on athletes the import creates, and leaves it alone for a row with no date', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const lastName = `Created${uid()}`;
    expect((await importRow(coach, { firstName: PREFIX, lastName }, MINOR_DOB)).status).toBe(200);
    expect(await db.select().from(users).where(eq(users.lastName, lastName))).toMatchObject([{ birthDate: MINOR_DOB, isMinor: true }]);
    const flagged = await makeUser([[orgA, 'athlete']], { birthDate: null, isMinor: true });
    expect((await importRow(coach, flagged, '')).status).toBe(200);
    expect((await reload(flagged.id)).isMinor).toBe(true);
  });

  it("does not clear the flag from the importer's own row", async () => {
    const adult = await makeUser([[orgA, 'athlete']], { birthDate: ADULT_DOB, isMinor: true, isSiteAdmin: true });
    expect((await importRow(adult, adult, '1991-02-03')).status).toBe(200);
    expect(await reload(adult.id)).toMatchObject({ birthDate: '1991-02-03', isMinor: true });
  });

  it('still lets a coach correct an athlete by import', async () => {
    const coach = await makeUser([[orgA, 'coach']], { birthDate: ADULT_DOB });
    const minor = await makeUser([[orgA, 'athlete']]);
    expect((await importRow(coach, minor, '2009-02-03')).status).toBe(200);
    expect((await reload(minor.id)).birthDate).toBe('2009-02-03');
  });
});
