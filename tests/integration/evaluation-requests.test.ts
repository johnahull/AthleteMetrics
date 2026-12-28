/**
 * Integration tests: a family asks for an evaluation without an account (AM-FEAT-038, evaluation requests part A).
 *
 * No account is made and nothing is booked. The answers never tell whether an address is known, and never hold the
 * payment link, the injury answer or another request. No email is sent: the sender is a spy.
 *
 * Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/evaluation-requests.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'https://app.example.com'; // Vite sets BASE_URL to "/"
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { evaluationRequests, organizations, sessionBookings, sessionHistory, sessionLocations, sessionSettings, trainingSessions, users } from '@shared/schema';
import { registerEvaluationRequestRoutes } from '../../packages/api/routes/evaluation-request-routes';
import { EVALUATION_MAX_UNCONFIRMED } from '@shared/evaluation-requests';
import { emailService } from '../../packages/api/services/email-service';
import { cleanUpEvaluationRequests } from '../../packages/api/services/evaluation-request-service';
import { cancelSession, deleteSession, updateSession } from '../../packages/api/services/training-session-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PREFIX = 'evreq_';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const HOUR = 60 * 60 * 1000;
const uid = () => crypto.randomBytes(4).toString('hex');
const slug = `evreq-${uid()}`;

const orgIds: string[] = [];
const userIds: string[] = [];
let app: Express;
let org: string;
let otherOrg: string;
let location: string;
let coach: string;
let member: any;
const sender = vi.spyOn(emailService, 'sendSessionEmail');

const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${uid()}`, isActive: true } as any).returning();
  orgIds.push(row.id);
  return row.id;
};
const mkUser = async (tag: string, extra: object = {}) => {
  const [row] = await db.insert(users).values({
    username: `${PREFIX}${tag}_${uid()}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`, emails: [`${PREFIX}${tag}_${uid()}@example.com`], password: 'x', birthDate: '2011-05-01', ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
/** Default: tomorrow, 17:00 to 18:05 in Chicago */
const mkSlot = async (over: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({
    organizationId: org, name: 'Evaluation', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:05',
    timeZone: 'America/Chicago', spots: 1, bookingMode: 'request', status: 'published', ...over,
  } as any).returning())[0];
const seat = (session: any) => db.insert(sessionBookings).values({ organizationId: org, sessionId: session.id, athleteId: member.id } as any);
const form = (session: any, over: Record<string, unknown> = {}) => ({
  sessionId: session.id, relation: 'parent', parentFirstName: 'Pat', parentLastName: 'Lee', contactEmail: 'pat@example.com', contactPhone: '512-555-0100',
  athleteFirstName: 'Sam', athleteLastName: 'Secretname', birthDate: '2012-03-01', sport: 'Soccer', injuryAnswer: 'yes', ...over,
});
const submit = (session: any, over?: Record<string, unknown>) => request(app).post('/api/public/evaluation-requests').send(form(session, over));
const lookup = (token: string) => request(app).post('/api/public/evaluation-requests/lookup').send({ token });
const confirm = (token: string) => request(app).post('/api/public/evaluation-requests/confirm').send({ token });
const rows = () => db.select().from(evaluationRequests).where(inArray(evaluationRequests.organizationId, orgIds)).orderBy(asc(evaluationRequests.createdAt), asc(evaluationRequests.id));
const settings = (values: object) => db.update(sessionSettings).set(values).where(eq(sessionSettings.organizationId, org));
const mails = () => sender.mock.calls.map(([to, { subject, lines }, key]) => ({
  to, subject, key, text: lines.map((l) => (typeof l === 'string' ? l : `[${l.label}]`)).join('\n'),
  links: Object.fromEntries(lines.flatMap((l) => (typeof l === 'string' ? [] : [[l.label, l.url]]))),
}));
const tokenIn = (mail: { links: Record<string, string> }) => new URL(mail.links['Confirm the request']).searchParams.get('token')!;
/** Submits and returns the token of the email */
const asked = async (session: any, over?: Record<string, unknown>) => {
  sender.mockClear();
  const res = await submit(session, over);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  await vi.waitFor(() => expect(sender).toHaveBeenCalledTimes(1));
  return tokenIn(mails()[0]);
};
/** A request that waits for the coach */
const confirmed = async (session: any, over?: Record<string, unknown>) => {
  const token = await asked(session, over);
  expect((await confirm(token)).status).toBe(200);
  sender.mockClear();
  return token;
};
const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  registerEvaluationRequestRoutes(app);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  org = await mkOrg('org');
  otherOrg = await mkOrg('other');
  coach = (await mkUser('coach', { birthDate: '1985-01-01' })).id;
  member = await mkUser('member');
});

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  sender.mockReset().mockResolvedValue(true);
  for (const table of [evaluationRequests, sessionBookings, sessionHistory, trainingSessions, sessionLocations, sessionSettings]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
  await db.update(organizations).set({ isActive: true }).where(eq(organizations.id, org));
  await db.insert(sessionSettings).values({
    organizationId: org, sessionsEnabled: true, publicPageEnabled: true, publicSlug: slug, timeZone: 'America/Chicago',
    messageAfterRequest: 'Next: the application.\nIt takes 5 minutes.', afterRequestUrl: 'https://form.example.com/1',
    messageAfterApproval: 'SECRET-APPROVAL', paymentUrl: 'https://pay.example.com/secret',
  });
  location = (await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Austin', address: '1 Secret Track Rd' }).returning())[0].id;
});

afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  vi.useRealTimers();
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('submit', () => {
  it('stores an unconfirmed request, emails a link, and makes no account and no booking', async () => {
    const usersBefore = (await db.select({ id: users.id }).from(users)).length;
    const slot = await mkSlot();
    const res = await submit(slot, { contactEmail: ' Pat@Example.com ' });
    expect([res.status, res.body]).toEqual([202, {}]);
    expect(res.headers['cache-control']).toContain('no-store');
    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      organizationId: org, sessionId: slot.id, athleteId: null, status: 'unconfirmed', confirmedAt: null, closedAt: null, parentFirstName: 'Pat', parentLastName: 'Lee',
      contactEmail: 'pat@example.com', contactPhone: '512-555-0100', athleteFirstName: 'Sam', athleteLastName: 'Secretname', birthDate: '2012-03-01', sport: 'Soccer', injuryAnswer: 'yes',
    });
    await vi.waitFor(() => expect(sender).toHaveBeenCalledTimes(1));
    const [mail] = mails();
    expect(mail.to).toBe('pat@example.com');
    expect(mail.text).toContain('Tuesday, January 5, 5:00 PM to 6:05 PM (Central Time)');
    expect(mail.text).toContain(sender.mock.calls[0][1].organizationName); // the sender's name
    // The address may be someone else's: nothing about the child or the place
    expect(JSON.stringify(mail)).not.toMatch(/Sam|Secret|Pat Lee|2012-03|injury/i);
    const token = tokenIn(mail);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(token); // only its hash
    expect((await db.select({ id: users.id }).from(users)).length).toBe(usersBefore);
    expect(await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, slot.id))).toEqual([]);
  });

  it('answers alike for an address with an account, an unknown one, one over the limit, and when the email fails', async () => {
    const known = await submit(await mkSlot(), { contactEmail: member.emails[0] });
    const unknown = await submit(await mkSlot());
    for (let i = 0; i < 2; i += 1) await submit(await mkSlot());
    const over = await submit(await mkSlot());
    expect(await rows()).toHaveLength(4);
    sender.mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await submit(await mkSlot(), { contactEmail: 'down@example.com' });
    for (const res of [unknown, failed, over]) expect([res.status, res.body]).toEqual([known.status, known.body]);
  });

  it('at most 3 live requests per address, also when sent at once; no more emails after that', async () => {
    const slots = await Promise.all(Array.from({ length: 6 }, () => mkSlot()));
    for (const res of await Promise.all(slots.map((s) => submit(s)))) expect(res.status).toBe(202);
    expect(await rows()).toHaveLength(3);
    await vi.waitFor(() => expect(sender).toHaveBeenCalledTimes(3));
    expect((await submit(slots[0], { contactEmail: 'other@example.com' })).status).toBe(202);
    expect(await rows()).toHaveLength(4);
  });

  it('a request whose email was not sent is deleted, so it does not use up the limit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const slot = await mkSlot();
    sender.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(false);
    for (let i = 0; i < 3; i += 1) await submit(slot);
    await vi.waitFor(async () => { expect(sender).toHaveBeenCalledTimes(3); expect(await rows()).toEqual([]); });
    await asked(slot);
    expect(await rows()).toHaveLength(1);
  });

  it('plus-addresses of one mailbox share the limit', async () => {
    const slot = await mkSlot();
    for (const contactEmail of ['pat+1@example.com', 'pat@example.com', 'pat+a+b@example.com', 'pat+4@example.com', 'pat@example.com']) {
      expect((await submit(slot, { contactEmail })).status).toBe(202);
    }
    expect((await rows()).map((r) => r.contactEmail).sort()).toEqual(['pat+1@example.com', 'pat+a+b@example.com', 'pat@example.com']);
  });

  it('an organization has a limit of unconfirmed requests; the answer is the same for every address, and confirmed ones do not count', async () => {
    const slot = await mkSlot();
    const token = await asked(slot);
    const [{ id, ...row }] = await rows();
    await db.insert(evaluationRequests).values(Array.from({ length: EVALUATION_MAX_UNCONFIRMED - 1 }, (_, i) => ({ ...row, contactEmail: i < 2 ? row.contactEmail : `f${i}@example.com`, confirmTokenHash: uid() + i })));
    for (const contactEmail of ['pat@example.com', 'new@example.com']) {
      const res = await submit(slot, { contactEmail });
      expect([res.status, res.body.code]).toEqual([409, 'too_many_requests']);
    }
    expect(await rows()).toHaveLength(EVALUATION_MAX_UNCONFIRMED);
    expect((await confirm(token)).status).toBe(200);
    expect((await submit(slot, { contactEmail: 'new@example.com' })).status).toBe(202);
  });

  it('requests that are over do not count: an old link, a closed one, a slot that started', async () => {
    await asked(await mkSlot({ sessionDate: '2027-02-01' }));
    later(48 * HOUR);
    await confirmed(await mkSlot({ sessionDate: '2027-01-07' }));
    await db.insert(evaluationRequests).values({ ...(await rows())[1], id: undefined, confirmTokenHash: uid(), status: 'declined', closedAt: new Date() } as any);
    later(48 * HOUR);
    const slot = await mkSlot({ sessionDate: '2027-02-02' });
    for (let i = 0; i < 3; i += 1) await asked(slot, { athleteFirstName: `Kid${i}` });
  });

  it('needs the injury answer while the organization asks for it', async () => {
    const slot = await mkSlot();
    for (const injuryAnswer of [undefined, null]) {
      const res = await submit(slot, { injuryAnswer });
      expect([res.status, res.body.code]).toEqual([400, 'needs_injury_answer']);
    }
    expect(await rows()).toEqual([]);
  });

  it('with the injury question off, needs no answer and never stores one', async () => {
    await settings({ evaluationAsksInjury: false });
    for (const injuryAnswer of [undefined, null, 'yes']) await confirmed(await mkSlot(), { injuryAnswer });
    expect((await rows()).map((r) => [r.status, r.injuryAnswer, r.sport])).toEqual(Array(3).fill(['requested', null, 'Soccer']));
  });

  it('400 for bad input, without repeating what was typed', async () => {
    const res = await submit(await mkSlot(), { injuryAnswer: 'a torn knee', contactPhone: 'SECRET' });
    expect(res.status).toBe(400);
    expect(res.text).not.toMatch(/torn|SECRET/);
    expect(await rows()).toEqual([]);
  });

  it('the age is checked on the day of the session: under 18 needs a parent, 18 or over asks for themself', async () => {
    const adults = await mkSlot({ levels: ['adult'] });
    const minor = await submit(adults, { relation: 'self', birthDate: '2009-01-06' }); // 18 the day after
    expect([minor.status, minor.body.code]).toEqual([400, 'needs_parent']);
    expect((await submit(adults, { relation: 'self', birthDate: '2009-01-05' })).status).toBe(202);
    expect((await submit(adults, { birthDate: '2009-01-05' })).body.code).toBe('not_a_minor');
    expect((await submit(adults)).body.code).toBe('wrong_level');
    expect((await submit(await mkSlot(), { relation: 'self', birthDate: '1990-01-01' })).body.code).toBe('wrong_level');
    expect(await rows()).toMatchObject([{ parentFirstName: null, parentLastName: null }]);
    const middle = await mkSlot({ levels: ['middle_school'] });
    expect((await submit(middle, { birthDate: '2012-01-05' })).body.code).toBe('wrong_level'); // 15 that day
    expect((await submit(middle, { birthDate: '2012-01-06' })).status).toBe(202);
    expect((await submit(await mkSlot(), { relation: 'self', birthDate: '2008-01-06' })).status).toBe(202); // 18, in high school
  });

  it('the same 409 for every slot that cannot be requested', async () => {
    const taken = await mkSlot();
    await seat(taken);
    const gone = [
      taken, { id: crypto.randomUUID() }, await mkSlot({ status: 'draft' }), await mkSlot({ status: 'cancelled', cancelledAt: new Date() }), await mkSlot({ bookingMode: 'open' }),
      await mkSlot({ bookingMode: 'coach_assigned', hidden: true }), await mkSlot({ sessionDate: '2027-01-04', startTime: '08:30', endTime: '09:35' }),
    ];
    const answers = await Promise.all(gone.map((s) => submit(s)));
    for (const res of answers) expect([res.status, res.body]).toEqual([409, { message: 'This time is no longer available. Choose another one.', code: 'unavailable' }]);
    const slot = await mkSlot();
    for (const off of [{ publicPageEnabled: false }, { publicPageEnabled: true, sessionsEnabled: false }]) {
      await settings(off);
      expect((await submit(slot)).body).toEqual(answers[0].body);
    }
    await settings({ sessionsEnabled: true });
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, org));
    expect((await submit(slot)).body).toEqual(answers[0].body);
    expect(await rows()).toEqual([]);
  });

  it.each([
    ['cancelled', (tx: any, id: string) => tx.update(trainingSessions).set({ status: 'cancelled', cancelledAt: new Date() }).where(eq(trainingSessions.id, id))],
    ['switched to open booking', (tx: any, id: string) => tx.update(trainingSessions).set({ bookingMode: 'open' }).where(eq(trainingSessions.id, id))],
    ['deleted', (tx: any, id: string) => tx.delete(trainingSessions).where(eq(trainingSessions.id, id))],
  ])('the same 409, no request and no email for a slot that is %s at the same moment', async (_, change) => {
    const slot = await mkSlot();
    let answer: request.Response | undefined;
    let submitting!: Promise<unknown>;
    // Not committed until the request waits for the slot, or was answered without waiting
    await db.transaction(async (tx) => {
      await change(tx, slot.id);
      submitting = submit(slot).then((res) => { answer = res; });
      await vi.waitFor(async () => {
        const waiting = await db.execute(sql`select 1 from pg_locks where not granted and locktype = 'transactionid'
          and pid in (select pid from pg_stat_activity where datname = current_database())`);
        expect(answer !== undefined || waiting.length > 0).toBe(true);
      }, { timeout: 8000, interval: 50 });
    });
    await submitting;
    expect([answer!.status, answer!.body.code]).toEqual([409, 'unavailable']);
    expect(await rows()).toEqual([]);
    expect(sender).not.toHaveBeenCalled();
  });

  it('is limited per network address', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const limited = express();
    limited.set('trust proxy', 1);
    limited.use(express.json());
    registerEvaluationRequestRoutes(limited);
    const from = (ip: string) => request(limited).post('/api/public/evaluation-requests').set('X-Forwarded-For', ip).send({});
    for (let i = 0; i < 10; i += 1) expect((await from('203.0.113.9')).status).toBe(400);
    expect((await from('203.0.113.9')).status).toBe(429);
    expect((await from('203.0.113.10')).status).toBe(400);
  });
});

describe('confirm', () => {
  const NEXT = { message: 'Next: the application.\nIt takes 5 minutes.', url: 'https://form.example.com/1' };

  it('looking the link up changes nothing; the button confirms, shows and emails the after-request message', async () => {
    const token = await asked(await mkSlot());
    const seen = await lookup(token);
    expect(seen.body).toEqual({ confirmed: false, organization: expect.stringContaining(PREFIX), session: 'Evaluation', when: 'Tuesday, January 5, 5:00 PM to 6:05 PM (Central Time)', next: null });
    expect((await rows())[0]).toMatchObject({ status: 'unconfirmed', confirmedAt: null });
    sender.mockClear();

    const res = await confirm(token);
    expect([res.status, res.body]).toEqual([200, { ...seen.body, confirmed: true, next: NEXT }]);
    expect(res.text).not.toMatch(/Sam|Secret|SECRET|pay\.example|injury|Track/);
    expect((await rows())[0]).toMatchObject({ status: 'requested', confirmedAt: expect.any(Date), athleteId: null });
    const [mail] = mails();
    expect(mail).toMatchObject({ to: 'pat@example.com', links: { 'Next step': 'https://form.example.com/1' } });
    expect(mail.text).toContain('Next: the application.\nIt takes 5 minutes.');
    expect(JSON.stringify(mail)).not.toMatch(/Sam|SECRET|pay\.example/);
  });

  it('again, also at the same moment: the same answer and one email', async () => {
    const token = await asked(await mkSlot());
    sender.mockClear();
    const answers = await Promise.all([confirm(token), confirm(token)]);
    for (const res of [...answers, await confirm(token), await lookup(token)]) expect([res.status, res.body.confirmed, res.body.next]).toEqual([200, true, NEXT]);
    expect(sender).toHaveBeenCalledTimes(1);
  });

  it('works without a message or link in the settings, and when the email fails', async () => {
    await settings({ messageAfterRequest: null, afterRequestUrl: null });
    const token = await asked(await mkSlot());
    sender.mockResolvedValue(false);
    expect((await confirm(token)).body).toMatchObject({ confirmed: true, next: { message: null, url: null } });
  });

  it('404 for a link that is unknown, malformed or older than 48 hours, checked by time and not by the job', async () => {
    const token = await asked(await mkSlot({ sessionDate: '2027-02-01' }));
    later(48 * HOUR - 1000);
    expect((await lookup(token)).status).toBe(200);
    later(1000);
    for (const t of [token, 'a'.repeat(64), 'nope', { $ne: 1 } as any]) {
      for (const res of [await lookup(t), await confirm(t)]) expect([res.status, res.body]).toEqual([404, { message: 'Not found' }]);
    }
    expect((await rows())[0].status).toBe('unconfirmed');
  });

  it('409 when the slot was taken, moved to another booking mode or level, or started since', async () => {
    const taken = await mkSlot();
    const [a, b, c] = [await asked(taken), await asked(await mkSlot({ name: 'mode' })), await asked(await mkSlot({ name: 'age' }))];
    await seat(taken);
    await db.update(trainingSessions).set({ bookingMode: 'open' }).where(eq(trainingSessions.name, 'mode'));
    await db.update(trainingSessions).set({ levels: ['adult'] }).where(eq(trainingSessions.name, 'age'));
    const refused = async (token: string) => {
      for (const res of [await lookup(token), await confirm(token)]) expect([res.status, res.body.code]).toEqual([409, 'unavailable']);
    };
    for (const token of [a, b, c]) await refused(token);
    await db.delete(evaluationRequests).where(inArray(evaluationRequests.organizationId, orgIds));
    const started = await asked(await mkSlot());
    later(33 * HOUR);
    await refused(started);
    expect((await rows())[0].status).toBe('unconfirmed');
  });

  it('404 while Sessions is off', async () => {
    const token = await asked(await mkSlot());
    await settings({ sessionsEnabled: false });
    expect((await confirm(token)).status).toBe(404);
  });

  it('a request does not hold the slot: several families can confirm', async () => {
    const slot = await mkSlot();
    await confirmed(slot);
    await confirmed(slot, { contactEmail: 'other@example.com' });
    expect((await rows()).map((r) => r.status)).toEqual(['requested', 'requested']);
  });

  it('the newest request for the same athlete and slot replaces the earlier one; a sibling keeps theirs', async () => {
    const slot = await mkSlot();
    await confirmed(slot);
    await confirmed(slot, { athleteFirstName: 'Kim' });
    await confirmed(slot, { athleteFirstName: 'SAM', injuryAnswer: 'no' });
    expect((await rows()).map((r) => [r.athleteFirstName, r.injuryAnswer])).toEqual([['Kim', 'yes'], ['SAM', 'no']]);
  });

  it('the link of an earlier request stops working once there is a newer one, so older answers never replace newer ones', async () => {
    const slot = await mkSlot();
    const older = await asked(slot, { injuryAnswer: 'no' });
    later(1000);
    const newer = await asked(slot, { injuryAnswer: 'yes' });
    for (const res of [await lookup(older), await confirm(older)]) expect(res.status).toBe(404);
    expect((await confirm(newer)).status).toBe(200);
    expect((await confirm(older)).status).toBe(404);
    expect((await rows()).map((r) => [r.injuryAnswer, r.status])).toEqual([['yes', 'requested']]);
  });
});

describe('the coach changes a session that families requested', () => {
  const edit = async (session: any, over: object = {}) => {
    const { name, focus, levels, locationId, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt } = session;
    return updateSession(session.id, coach, {
      name, focus, levels, locationId, sessionDate, startTime: startTime.slice(0, 5), endTime: endTime.slice(0, 5), spots, bookingMode, hidden, updatedAt: updatedAt.toISOString(), publish: false, ...over,
    });
  };

  it('no move, other booking mode, no level less and no deletion while a request waits; other edits are fine', async () => {
    const slot = await mkSlot();
    await confirmed(slot);
    const [elsewhere] = await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Dallas', address: 'x' }).returning();
    for (const over of [{ sessionDate: '2027-01-06' }, { startTime: '16:00' }, { endTime: '18:30' }, { locationId: elsewhere.id }, { bookingMode: 'open' as const }, { levels: ['middle_school' as const] }]) {
      await expect(edit(slot, over), JSON.stringify(over)).rejects.toMatchObject({ status: 409, code: 'has_requests' });
    }
    await expect(deleteSession(slot.id, coach)).rejects.toMatchObject({ status: 409, code: 'has_requests' });
    expect(await edit(slot, { name: 'Speed evaluation', levels: ['adult', 'high_school', 'middle_school'] })).toMatchObject({ name: 'Speed evaluation' });
  });

  it('a request nobody confirmed stops nothing, and goes with the session', async () => {
    const slot = await mkSlot();
    const token = await asked(slot);
    const moved = await edit(slot, { sessionDate: '2027-01-06' });
    expect((await lookup(token)).body.when).toContain('January 6');
    await deleteSession(moved.id, coach);
    expect(await rows()).toEqual([]);
  });

  it('cancelling declines the waiting requests and tells those families, with the note', async () => {
    const slot = await mkSlot();
    const other = await mkSlot({ startTime: '19:00', endTime: '20:05' });
    const token = await confirmed(slot);
    await confirmed(slot, { contactEmail: 'two@example.com' });
    await asked(slot, { contactEmail: 'unconfirmed@example.com' });
    await confirmed(other);
    await cancelSession(slot.id, coach, 'Rain');
    await vi.waitFor(() => expect(sender).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect(mails().map((m) => m.to).sort()).toEqual(['pat@example.com', 'two@example.com']);
    const [mail] = mails();
    expect(mail.text).toContain('From the coach: Rain');
    expect(mail.links['See other times']).toMatch(new RegExp(`/schedule/${slug}$`));
    expect(JSON.stringify(mails())).not.toMatch(/Sam|Secret/i);
    expect((await rows()).map((r) => [r.sessionId === slot.id, r.status, r.closedAt !== null])).toEqual([[true, 'declined', true], [true, 'declined', true], [false, 'requested', false]]);
    expect((await lookup(token)).status).toBe(404);
  });
});

describe('the cleanup job', () => {
  it('deletes unconfirmed requests after 48 hours, expires requests whose session started, and deletes closed ones after 30 days', async () => {
    const slot = await mkSlot({ sessionDate: '2027-01-06' }); // starts 56 hours from now
    await confirmed(slot);
    await asked(slot, { contactEmail: 'never@example.com' });
    const states = async () => { await cleanUpEvaluationRequests(); return (await rows()).map((r) => r.status); };
    later(48 * HOUR - 1000);
    expect(await states()).toEqual(['requested', 'unconfirmed']);
    later(1000);
    expect(await states()).toEqual(['requested']);
    later(8 * HOUR);
    expect(await states()).toEqual(['expired']);
    expect((await rows())[0].closedAt).not.toBeNull();
    later(30 * 24 * HOUR - 1000);
    expect(await states()).toEqual(['expired']);
    later(1000);
    expect(await states()).toEqual([]);
  });
});
